// Requests that need the local chat model while the GPU is held for media generation (MGEN-C-031): a queue swap or a
// gate-only hold. They wait the hold out, with no time limit, and decide what the model can do (hear audio, see images,
// answer aloud) only once the model the hold's end brought back is up and the engine has said what it takes: a request
// released at the reload must not read "no" from a probe that has not answered yet.
import type { Deps } from '../deps'
import { type ChatHold, chatHold, reloadFailedMessage, whenChatModelMayLoad } from '../media/chat-hold'
import { type ChatUpstreamResult, resolveChatUpstream } from './chat-upstream'

/** The hold a request waits on when its chat model is swapped out for media generation or the ComfyUI gate node holds
 *  the GPU, or null when the model is there or missing for another reason (the refusal stands). */
export function modelHold(d: Deps, resolved: ChatUpstreamResult): ChatHold | null {
  if (resolved.ok || resolved.code !== 'model_not_loaded') return null
  return chatHold(d.comfy, (key) => d.scanner.get(key)?.name)
}

/** Waits until nothing holds the GPU and the engine has answered what its model takes. `signal` ends the wait early;
 *  the caller checks it. */
export async function afterChatHold(d: Deps, signal?: AbortSignal): Promise<void> {
  if (d.comfy) await whenChatModelMayLoad(d.comfy, signal)
  if (signal?.aborted) return
  await d.manager.whenModalitiesKnown()
}

/** Where `model` is generated, after waiting out a hold that keeps it out (`hold` is the one waited on, null when there
 *  was none). The result after a wait is the model's state at the hold's end: refused when it did not come back. */
export async function resolveChatUpstreamAfterHold(d: Deps, model?: string, signal?: AbortSignal): Promise<{ resolved: ChatUpstreamResult; hold: ChatHold | null }> {
  const first = resolveChatUpstream(d, model)
  const hold = modelHold(d, first)
  if (!hold) return { resolved: first, hold: null }
  await afterChatHold(d, signal)
  return { resolved: resolveChatUpstream(d, model), hold }
}

/** Waits out a hold that keeps the local chat model out before a request that checks the engine itself (a Code
 *  session, the External Chat API). No wait when the model is up or nothing holds the GPU. Answers the hold waited on,
 *  for the request's `mgen.error.reload_failed` when the model did not come back, or null. */
export async function waitOutChatHold(d: Deps, signal?: AbortSignal): Promise<ChatHold | null> {
  const engine = d.manager.status()
  if (engine.state === 'running' && engine.model) return null
  const hold = chatHold(d.comfy, (key) => d.scanner.get(key)?.name)
  if (hold) await afterChatHold(d, signal)
  return hold
}

/** The refusal of a request whose held wait ended without the model: `mgen.error.reload_failed` naming it (MGEN-C-033). */
export function reloadFailedRefusal(hold: ChatHold): { status: 503; code: 'reload_failed'; message: string } {
  return { status: 503, code: 'reload_failed', message: reloadFailedMessage(hold) }
}
