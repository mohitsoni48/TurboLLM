// A chat run's viewers and its start (route-modules RTMD-C-103): the one function every route that shows a run's
// frames answers with (send, continue, a forced generation and the viewer route), and the detached start of a turn.
import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { holdOpen, holdTurn } from '../../auth'
import type { Deps } from '../../deps'
import type { ChatRun, ChatRunMeta } from '../chat-runs'
import { writeReattachHead } from '../media/chat-media-hooks'
import type { ForcedAnswer } from '../media/forced-send'
import type { TurnBody } from '../send-turn/run-turn'
import type { ChatStatus } from './chat-route-support'

/** How often a viewer's stream gets an SSE comment while no frame is due (a turn waiting on an approval or a long
 *  tool call): a tunnel or proxy that cuts idle streams (Cloudflare's is about 100 s) then leaves it open. */
const KEEPALIVE_MS = 20_000

interface ViewOptions {
  /** A viewer attaching to a run already under way gets the run's meta first, un-id'd, so it can tell which reply the
   *  frames belong to even when frame 0 has left the window. */
  synthMeta: boolean
  /** The viewer also gets the run's transient frames (a spoken reply's `audio_chunk`), live only and without an
   *  `id:`, so they never move its resume cursor (arch A1). */
  audio?: boolean
}

type FrameWrite = (msg: { id?: string; event: string; data: string }) => Promise<void>

/** A run's frames as this response's SSE: from `fromSeq` (ChatRuns.subscribe's rules), then live until the run ends.
 *  Each frame carries its seq as `id:`, the page's resume cursor. Closing the response stops only this viewer.
 *  holdOpen ends the viewer once its own way in goes (a revoked key); the turn is held to its own caller's
 *  (startDetachedTurn). A viewer that falls too far behind gets a `lagged` frame and is ended: it resumes from its
 *  cursor. `run` null: nothing to attach to, an empty stream. */
export function respondWithChatRun(c: Context, d: Deps, run: ChatRun | null, fromSeq: number, opts: ViewOptions): Response {
  return streamSSE(
    c,
    holdOpen(c, async (stream) => {
      if (!run) return
      const sub = d.chatRuns.subscribe(run, fromSeq, { audio: opts.audio })
      stream.onAbort(() => {
        sub.close()
      })
      let writing = false
      const write: FrameWrite = async (msg) => {
        writing = true
        try {
          await stream.writeSSE(msg)
        } finally {
          writing = false
        }
      }
      // Only between frames: a write still waiting (a stalled socket) needs no keepalive, and none queues behind it.
      const keepalive = setInterval(() => {
        if (!writing) void stream.write(': keepalive\n\n')
      }, KEEPALIVE_MS)
      keepalive.unref()
      try {
        if (opts.synthMeta && !run.ended) await writeReattachHead(d, run.meta, write)
        for await (const ev of sub) await write(frameOf(ev))
        if (sub.lagged()) await write({ event: 'lagged', data: '{}' })
      } finally {
        clearInterval(keepalive)
      }
    }),
  )
}

function frameOf(ev: { seq: number; event: string; data: unknown }): { id?: string; event: string; data: string } {
  const data = JSON.stringify(ev.data)
  return ev.seq < 0 ? { event: ev.event, data } : { id: String(ev.seq), event: ev.event, data }
}

/** A forced generation's answer (media/forced-send.ts): its reply's run, or its refusal before anything was stored. */
export function forcedResponse(c: Context, d: Deps, answer: ForcedAnswer): Response {
  if ('run' in answer) return respondWithChatRun(c, d, answer.run, 0, { synthMeta: false })
  return c.json(answer.refused.body as object, answer.refused.status as ChatStatus)
}

/** Runs a turn in the daemon (the owner's rule: closing, reloading or leaving the page, Android's Back or a dropped
 *  connection never stops a reply). Its in-flight entry and its run own it, not the request: the request that started
 *  it is only a viewer. What stops it: Stop, deleting the chat, the engine kill switches, and its caller's way in
 *  going away (holdTurn). `c` is read here, before the response: the body must not read it. A throw before the turn
 *  reached runGeneration (which saves on every path) is told to the viewers as an `error` frame. */
export function startDetachedTurn(c: Context, d: Deps, convId: string, ac: AbortController, meta: ChatRunMeta, body: TurnBody): ChatRun {
  const { run, sink, transient } = d.chatRuns.start(convId, ac, meta)
  const release = holdTurn(c, d, () => d.chatTurns.stop(convId, ac))
  const turn: Promise<void> = body({ write: (event, data) => sink({ event, data }) }, transient)
    .finally(() => d.chatTurns.release(convId, ac))
    .catch(async (e) => {
      console.error(`[chat] turn for ${convId} failed`, e)
      await sink({ event: 'error', data: { code: 'turn_failed', message: 'The reply could not be generated.' } })
    })
    .finally(() => {
      release()
      // After the reply's save on every path (a throw before it included): onSettled runs before that save, too early.
      d.chatTurns.dropReply(meta.assistantMessageId)
      d.chatRuns.end(run)
      d.chatTurns.untrackTurn(turn)
    })
  d.chatTurns.trackTurn(turn)
  return run
}
