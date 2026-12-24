// The chat model a render unloaded and the daemon will load again when the render ends (MGEN-C-036.9, owner clarify
// of revision 48): while nothing is loaded the chat screen names it in the picker and says why the composer waits.
import type { Status } from '../../lib/types'

/** The unloaded model's name while its reload is pending and no other model runs; null otherwise. */
export function modelUnloadedForRender(status: Pick<Status, 'engine' | 'model'> | undefined): string | null {
  if (!status || status.model || status.engine.state !== 'reload_pending') return null
  return status.engine.pendingReload?.modelName ?? null
}
