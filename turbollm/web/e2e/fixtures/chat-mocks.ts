import type { Page } from '@playwright/test'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Status } from '@contract/status'
import type { Conversation, Message } from '../../src/lib/chat-types'

// Network mocks for sending a chat message. Like code-mocks.ts, only what the specs exercise is
// mocked: the status poll (so a model reads as loaded and the composer is enabled) and the
// conversation routes of one new chat. Every other call goes through to the daemon the e2e job
// runs on :6996.
//
// The reply's SSE stream is served by a small local HTTP server instead of `route.fulfill`, which can
// only deliver a whole body at once (code-mocks.ts ran into the same limit for the Code stream). The
// server keeps the stream open after the reply's text, so a spec can check what the page shows while
// the reply is still live: text that can only have come from the SSE frames, since no conversation
// read is answered until the turn ends. `finish()` then ends the turn as the daemon would.

const CONV_ID = 'conv-e2e'
const USER_MSG_ID = 'msg-user'
const REPLY_MSG_ID = 'msg-reply'
const CREATED_AT = '2026-07-24T10:00:00.000Z'

/** A model loaded and the engine running: what makes ChatScreen's `ready` true. */
const STATUS: Status = {
  version: '0.0.0-test',
  engine: { id: 'llama-e2e', name: 'llama.cpp', state: 'running' },
  model: { key: 'qwen3-8b-q4', name: 'Qwen3 8B', quant: 'Q4_K_M', ctx: 8192, vision: false },
  bench: { running: false },
  downloads: { active: 0 },
  telemetryLevel: 'off',
  uptimeSec: 60,
}

const CONVERSATION: Conversation = {
  id: CONV_ID,
  title: 'New chat',
  systemPrompt: '',
  modelKey: '',
  sampling: {},
  expertMode: false,
  preserveThinking: true,
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
}

function message(id: string, seq: number, role: Message['role'], content: string): Message {
  return {
    id,
    convId: CONV_ID,
    seq,
    role,
    content,
    reasoning: '',
    attachments: [],
    textAttachments: [],
    toolCalls: [],
    stats: {},
    createdAt: CREATED_AT,
    variantGroup: null,
    isActive: true,
    edited: false,
  }
}

/** One SSE frame exactly as the daemon writes it: Hono's `stream.writeSSE` from
 *  respondWithChatRun (chat-routes.ts) puts `event:`, then `data:`, then the run's seq as `id:`. */
function sseFrame(seq: number, event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\nid: ${seq}\n\n`
}

/** How the reply's stream goes after its `meta` frame: text in pieces, then, at `finish()`, `done`
 *  with the saved reply, or an `error` frame (generation-core.ts sends `engine_error` or
 *  `engine_stopped` when the engine fails mid-reply). */
export type ReplyScript =
  | { kind: 'done'; deltas: string[] }
  | { kind: 'error'; deltas: string[]; code: string; message: string }

export interface ChatTurn {
  /** Ends the held-open reply stream with the script's last frame, and from then on the
   *  conversation holds what the daemon saves. */
  finish(): void
  /** Available when the test opts into holding a stale first conversation read. */
  firstReadStarted: Promise<void>
  releaseFirstRead(): void
}

/** Mocks one new chat whose first message gets the scripted reply. Call before `page.goto(...)`. */
export async function mockChatTurn(page: Page, script: ReplyScript, { holdStaleFirstRead = false } = {}): Promise<ChatTurn> {
  await page.route('**/api/v1/status', (route) => route.fulfill({ json: STATUS }))

  let created = false
  // What GET /conversations/:id answers: no messages before the send, and after `finish()` the turn as
  // the daemon saves it. A read made while the reply runs is answered once the turn has ended: given
  // the mid-turn state instead, the page could apply that read after the end frame and show a reply
  // that is still running until its next poll, which made the specs depend on timing.
  let messages: Message[] = []
  let endTurn = () => {}
  let turnEnded: Promise<void> | undefined
  let userText = ''
  let stream: ServerResponse | undefined
  let seq = 0
  let firstReadSeen = false
  let gotFirstRead!: () => void
  const firstReadStarted = new Promise<void>((resolve) => { gotFirstRead = resolve })
  let releaseFirstRead!: () => void
  const firstReadReleased = new Promise<void>((resolve) => { releaseFirstRead = resolve })

  const sse = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      stream = res
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      res.write(sseFrame(seq++, 'meta', { userMessageId: USER_MSG_ID, assistantMessageId: REPLY_MSG_ID }))
      for (const delta of script.deltas) res.write(sseFrame(seq++, 'delta', { delta }))
    })
  })
  await new Promise<void>((resolve) => sse.listen(0, '127.0.0.1', resolve))
  const ssePort = (sse.address() as AddressInfo).port
  // If a spec fails before `finish()`, the held conversation reads wait on `turnEnded`: the page close at
  // the end of the test is what ends that turn, and it closes this server.
  page.once('close', () => { releaseFirstRead(); endTurn(); sse.closeAllConnections(); sse.close() })

  await page.route(
    (url) => url.pathname === '/api/v1/conversations' || url.pathname.startsWith('/api/v1/conversations/'),
    async (route) => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      const method = req.method()

      if (path === '/api/v1/conversations' && method === 'GET') {
        return route.fulfill({ json: { conversations: created ? [CONVERSATION] : [], nextCursor: null } })
      }
      if (path === '/api/v1/conversations' && method === 'POST') {
        created = true
        return route.fulfill({ status: 201, json: CONVERSATION })
      }
      if (path === `/api/v1/conversations/${CONV_ID}` && method === 'GET') {
        if (holdStaleFirstRead && !firstReadSeen) {
          firstReadSeen = true
          gotFirstRead()
          await firstReadReleased
          const stale = [message(USER_MSG_ID, 1, 'user', userText), message(REPLY_MSG_ID, 2, 'assistant', '')]
          return route.fulfill({ json: { ...CONVERSATION, messages: stale, runningReplyId: REPLY_MSG_ID, compacting: false } })
        }
        if (turnEnded) await turnEnded
        return route.fulfill({ json: { ...CONVERSATION, messages, runningReplyId: null, compacting: false } })
      }
      if (path === `/api/v1/conversations/${CONV_ID}/messages` && method === 'POST') {
        userText = (req.postDataJSON() as { content: string }).content
        turnEnded = new Promise((resolve) => { endTurn = resolve })
        return route.continue({ url: `http://127.0.0.1:${ssePort}/` })
      }
      return route.fallback()
    },
  )

  return {
    firstReadStarted,
    releaseFirstRead,
    finish() {
      if (!stream) throw new Error('finish() before the message was sent')
      // Saved either way: after an engine failure the daemon still stores what was generated so
      // far (generation-core.ts), so the conversation read after the turn holds the partial reply.
      const reply = message(REPLY_MSG_ID, 2, 'assistant', script.deltas.join(''))
      messages = [message(USER_MSG_ID, 1, 'user', userText), reply]
      stream.end(script.kind === 'done'
        ? sseFrame(seq++, 'done', { message: reply })
        : sseFrame(seq++, 'error', { code: script.code, message: script.message }))
      turnEnded = undefined
      endTurn()
    },
  }
}
