// What a chat turn held for media generation says while it waits (MGCH-C-050, MGCH-C-053, MGCH-C-056, MGCH-C-106): a
// `waiting` frame with how many jobs are left (running and queued) when it is held and each time that number changes,
// then `waiting {reloading, model}` while the chat model is loaded again. Driven by the media events, never a timer:
// the wait has no time limit (MGCH-C-050.2).
import type { Deps } from '../../deps'
import { type ChatHold, reloadFailedMessage } from '../../media/chat-hold'
import { type ChatUpstream, resolveChatUpstream } from '../chat-upstream'
import type { EmitSink } from '../emit-sink'
import { afterChatHold, modelHold } from '../held-chat-model'
import { ChatMediaPort } from './chat-media-port'

const WAIT_EVENTS = new Set(['mgen.job', 'mgen.queue', 'mgen.model_wait'])

/** Sends the held turn's `waiting` frames on `sink` until the returned stop is called. */
export function watchWaiting(port: ChatMediaPort, sink: EmitSink, hold: ChatHold | null): () => void {
  let last = ''
  const send = () => {
    const frame = waitingFrame(port, hold)
    const key = JSON.stringify(frame)
    if (!frame || key === last) return
    last = key
    void sink({ event: 'waiting', data: frame })
  }
  send()
  return port.subscribe((event) => {
    if (WAIT_EVENTS.has(event.name)) send()
  })
}

function waitingFrame(port: ChatMediaPort, hold: ChatHold | null): Record<string, unknown> | null {
  const reloading = port.reloadingModel()
  if (reloading !== null) return { reloading: true, model: hold?.modelName ?? (reloading || null) }
  const count = port.liveJobCount()
  return count > 0 ? { count } : null
}

/** Waits out `hold` (afterChatHold), saying so on `sink` when media generation is wired. */
export async function waitOutHold(d: Deps, sink: EmitSink, hold: ChatHold | null, signal: AbortSignal): Promise<void> {
  const port = ChatMediaPort.of(d)
  const stop = port ? watchWaiting(port, sink, hold) : () => {}
  try {
    await afterChatHold(d, signal)
  } finally {
    stop()
  }
}

/** After a round parked on its generate jobs (R1): the upstream the turn's next request goes to. A local chat model
 *  swapped out meanwhile is waited for, saying so on `sink` (MGCH-C-056); when it did not come back the turn ends with
 *  `mgen.error.reload_failed`. A Turbo Link turn goes on where it was. */
export async function resumeParkedTurn(d: Deps, sink: EmitSink, current: ChatUpstream, requestedModel: string | undefined, signal: AbortSignal): Promise<ChatUpstream> {
  if (current.remote) return current
  const first = resolveChatUpstream(d, requestedModel)
  const hold = modelHold(d, first)
  if (!hold) return first.ok ? first.upstream : current
  await waitOutHold(d, sink, hold, signal)
  signal.throwIfAborted()
  const again = resolveChatUpstream(d, requestedModel)
  if (!again.ok) throw new Error(reloadFailedMessage(hold))
  return again.upstream
}
