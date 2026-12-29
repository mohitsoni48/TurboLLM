import type { Page } from '@playwright/test'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Status } from '@contract/status'
import type { Conversation, Message } from '../../src/lib/chat-types'
import type { AppUpdate } from '../../src/lib/types'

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

const NEW_REPLY_STATS = { aborted: false }

const NO_UPDATE: AppUpdate = {
  installed: '0.0.0-test',
  latest: '0.0.0-test',
  hasUpdate: false,
  checkedAt: CREATED_AT,
  comparable: true,
  policy: 'off',
}

/** A chat whose replies the spec writes itself, to act while one is running. */
export interface LiveChat {
  /** The chat's address, for `page.goto(...)`. */
  path: string
  /** The bodies of the page's POST .../messages, .../continue and /chat/stop, in order. */
  sent: unknown[]
  continues: unknown[]
  stops: unknown[]
  /** The query of each GET .../stream the page made: '' when it attaches to the reply that runs. */
  attaches: string[]
  /** Streams more of the running reply. While no page is connected, one that attaches later gets it. */
  write(text: string): void
  /** Ends the running reply as the daemon does: it is saved, then `done`, and the stream closes. */
  finish(): void
  /** Breaks the page's connection to the reply, which runs on in the daemon. */
  drop(): void
}

/** Mocks one saved, empty chat. What it answers, and in which order, was recorded from a real daemon with a real
 *  model: a read made while a reply runs names it in `runningReplyId`, with no text yet; an attach gets the reply's
 *  `meta`, then its numbered frames from the one it asked for; and Stop saves the text so far, sends `done` and
 *  closes the stream before its own request is answered (the recorded order: the daemon does not wait for the stream to
 *  end, so its answer can also come before `done`). Regenerate is one POST .../continue: the old reply leaves the
 *  chat and the new one joins its version group. Switching versions takes the messages after the version it leaves out
 *  of the chat, and brings back the ones it had put aside for the other. Call before `page.goto(...)`. */
export async function mockLiveChat(page: Page): Promise<LiveChat> {
  // Every version of every message, as the daemon stores them; the chat shows the active ones.
  const messages: Message[] = []
  const shown = () => messages.filter((m) => m.isActive)
  /** The messages put aside with a version that is not shown, by that version's id. */
  const aside = new Map<string, Message[]>()
  const chat = { sent: [] as unknown[], continues: [] as unknown[], stops: [] as unknown[], attaches: [] as string[] }
  let running: { reply: Message; text: string; meta: string; frames: string[] } | undefined
  const viewers = new Set<ServerResponse>()

  const add = (frame: (seq: number) => string) => {
    if (!running) throw new Error('no reply is running')
    running.frames.push(frame(running.frames.length))
    for (const viewer of viewers) viewer.write(running.frames.at(-1)!)
  }
  /** Resolves once every page's stream is closed. */
  const end = async (stats: Message['stats']) => {
    if (!running) return
    Object.assign(running.reply, { content: running.text, stats })
    const { reply } = running
    add((seq) => sseFrame(seq, 'done', { message: reply }))
    running = undefined
    await Promise.all([...viewers].map((viewer) => new Promise<void>((resolve) => { viewer.end(resolve) })))
  }

  /** Adds an empty reply to `question` and makes it the running one. */
  const start = (question: Message, variantGroup: string | null = null) => {
    const seq = messages.length + 1
    const reply = { ...message(`${REPLY_MSG_ID}-${seq}`, seq, 'assistant', ''), stats: NEW_REPLY_STATS, variantGroup }
    messages.push(reply)
    const ids = { userMessageId: question.id, assistantMessageId: reply.id }
    running = { reply, text: '', meta: `event: meta\ndata: ${JSON.stringify(ids)}\n\n`, frames: [sseFrame(0, 'meta', ids)] }
  }
  const activate = (target: Message) => {
    const left = messages.find((m) => m.variantGroup === target.variantGroup && m.isActive)!
    const after = shown().filter((m) => m.seq > left.seq)
    aside.set(left.id, after)
    for (const m of [left, ...after]) m.isActive = false
    for (const m of [target, ...(aside.get(target.id) ?? [])]) m.isActive = true
  }

  // POST .../messages and .../continue start a reply and stream it; GET .../stream follows the one that runs.
  const sse = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      if (!running) return res.end()
      viewers.add(res)
      res.on('close', () => viewers.delete(res))
      const from = Number(new URL(req.url!, 'http://sse').searchParams.get('fromSeq') ?? 0)
      res.write((req.method === 'GET' ? running.meta : '') + running.frames.slice(from).join(''))
    })
  })
  await new Promise<void>((resolve) => sse.listen(0, '127.0.0.1', resolve))
  const sseUrl = `http://127.0.0.1:${(sse.address() as AddressInfo).port}/`
  page.once('close', () => { sse.closeAllConnections(); sse.close() })

  await page.route('**/api/v1/status', (route) => route.fulfill({ json: STATUS }))
  // No update to offer: the "new version" message can cover Send and Stop for several seconds after a page load (#484).
  await page.route('**/api/v1/app/update', (route) => route.fulfill({ json: NO_UPDATE }))
  await page.route('**/api/v1/chat/stop', async (route) => {
    chat.stops.push(route.request().postDataJSON())
    const stopped = !!running
    await end({ aborted: true, totalMs: 900 })
    return route.fulfill({ json: { ok: true, stopped } })
  })
  await page.route(
    (url) => url.pathname === '/api/v1/conversations' || url.pathname.startsWith(`/api/v1/conversations/${CONV_ID}`),
    (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const call = `${req.method()} ${url.pathname.replace('/api/v1/conversations', '')}`

      if (call === 'GET ') return route.fulfill({ json: { conversations: [CONVERSATION], nextCursor: null } })
      if (call === `GET /${CONV_ID}`) {
        return route.fulfill({ json: { ...CONVERSATION, messages: shown(), runningReplyId: running?.reply.id ?? null, compacting: false } })
      }
      if (call === `POST /${CONV_ID}/messages`) {
        const body = req.postDataJSON() as { content: string }
        chat.sent.push(body)
        const seq = messages.length + 1
        const question = message(`${USER_MSG_ID}-${seq}`, seq, 'user', body.content)
        messages.push(question)
        start(question)
        return route.continue({ url: sseUrl })
      }
      if (call === `POST /${CONV_ID}/continue`) {
        chat.continues.push(req.postDataJSON())
        const replaced = shown().at(-1)!
        Object.assign(replaced, { isActive: false, variantGroup: replaced.variantGroup ?? replaced.id })
        start(shown().at(-1)!, replaced.variantGroup)
        return route.continue({ url: sseUrl })
      }
      const [, id, action] = /\/messages\/([^/]+)\/(variants|activate)$/.exec(url.pathname) ?? []
      const target = messages.find((m) => m.id === id)
      if (target && action === 'variants') {
        return route.fulfill({ json: { variants: messages.filter((m) => m.variantGroup === target.variantGroup) } })
      }
      if (target && action === 'activate') {
        activate(target)
        return route.fulfill({ json: { messages: shown() } })
      }
      if (call === `GET /${CONV_ID}/stream`) {
        chat.attaches.push(url.search)
        return route.continue({ url: sseUrl + url.search })
      }
      return route.fallback()
    },
  )

  return {
    ...chat,
    path: `/workspace/chat/${CONV_ID}`,
    write(text) {
      add((seq) => sseFrame(seq, 'delta', { delta: text }))
      running!.text += text
    },
    finish: () => void end({ aborted: false, totalMs: 900 }),
    drop() {
      for (const viewer of viewers) viewer.destroy()
      viewers.clear()
    },
  }
}
