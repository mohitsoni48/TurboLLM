// A chat turn that needs the local chat model while the GPU is held for generation (MGEN-C-031, MGEN-C-033): it is
// held, not refused, and goes on once no holder remains and the model is back; when the reload fails it ends with
// `mgen.error.reload_failed` naming the model.
import type { ComfyGuard } from '../engines/comfy-guard'
import { fillString } from './strings'

type HoldView = Pick<ComfyGuard, 'waitsForGpu' | 'whenFree' | 'modelKeyLoadedOnRelease' | 'modelKeyReloading'>

/** The model a held turn waits for, read when it is held: the one the hold's release loads. Null when none is held. */
export interface ChatHold {
  modelName: string | null
}

/** A hold to wait on, or null when nothing holds the GPU (the turn is answered as before). */
export function chatHold(guard: HoldView | undefined, nameOf: (key: string) => string | undefined): ChatHold | null {
  if (!guard?.waitsForGpu()) return null
  const key = guard.modelKeyLoadedOnRelease() ?? guard.modelKeyReloading()
  return { modelName: key ? (nameOf(key) ?? key) : null }
}

/** Waits until the hold ends (no time limit; `signal`, when given, ends the wait early: a turn's Stop, a request's
 *  client going away). */
export function whenChatModelMayLoad(guard: HoldView, signal?: AbortSignal): Promise<void> {
  return guard.whenFree(signal)
}

/** The held turn's end when the model did not come back (`hold` null: the model it waited for is not known). */
export function reloadFailedMessage(hold: ChatHold | null): string {
  return fillString('mgen.error.reload_failed', { model: hold?.modelName ?? '' })
}
