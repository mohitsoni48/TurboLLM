// turbollm/src/ext/run-stream.ts
//
// The one writer of both External Chat API run streams: generate's event stream (which starts with the un-numbered
// `run` frame) and GET /runs/:id/stream. Each frame's `id` is its event_seq, so a client resumes with ?after=<id>.
// Closing a stream closes only its subscription, never the run. The stream is held on the credential that opened it
// (RTMD-C-012): holdOpen for how lanAuth let the request in, and the External Chat API key itself, whatever lanAuth
// decided (a key used from this machine is let in as the host's own caller, which holdOpen keeps no hold on).
import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { holdOpen } from '../auth.js'
import type { PublicRunManager } from './run-manager.js'

/** Tells a held stream when the key that opened it is no longer accepted (removed, or re-minted by Connect). */
export interface ExtKeyWatch {
  /** Calls `listener` after every change to the stored settings, keys included; answers the function that stops it. */
  onKeysChanged(listener: () => void): () => void
  isAccepted(keyHash: string): boolean
}

/** Where a stream starts: frames after `fromSeq`, and generate's `run` frame first when given. */
export interface RunStreamStart {
  runId: string
  fromSeq: number
  head?: { run_id: string; user_message_id: string; message_id: string; event_seq: 0 }
}

export function writeRunStream(c: Context, runs: PublicRunManager, keys: ExtKeyWatch | undefined, start: RunStreamStart): Response {
  return streamSSE(c, holdOpen(c, async (stream) => {
    const sub = runs.subscribe(start.runId, start.fromSeq)
    stream.onAbort(() => { sub.close() })
    const stopWatching = endWhenKeyRevoked(c.get('extKeyHash'), keys, () => stream.abort())
    try {
      if (start.head) await stream.writeSSE({ event: 'run', data: JSON.stringify(start.head) })
      for await (const ev of sub) await stream.writeSSE({ id: String(ev.seq), event: ev.event, data: JSON.stringify(ev.data) })
    } finally {
      stopWatching()
    }
  }))
}

/** Ends the stream once its key is no longer accepted; answers the function that stops watching. */
function endWhenKeyRevoked(keyHash: string | undefined, keys: ExtKeyWatch | undefined, end: () => void): () => void {
  if (!(keyHash && keys)) return () => {}
  const stop = keys.onKeysChanged(() => {
    if (keys.isAccepted(keyHash)) return
    stop()
    end()
  })
  return stop
}
