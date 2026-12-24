// The reload-failed notice's load again (MGEN-C-036.8): the failed model with its recorded load options, through the
// guard's model start path, at once or once no holder of the GPU remains. Registered beside the event channel that
// carries the failure, not in registerApi's route table, which keeps the engine routes it lists. lanAuth holds a
// remote credential to `models:load` here (auth.ts requiredCapability, SF-7).
import type { Hono } from 'hono'
import type { Deps } from '../deps'
import { emitInvalidation } from '../events/bus'
import { err } from './http'

export function registerReloadRoutes(app: Hono, d: Deps): void {
  const guard = d.comfy
  // The status read shows the failure and the pending reload: a page refetches it when either changes.
  guard?.onReloadFailure(() => emitInvalidation('status'))
  guard?.onReloadFailureCleared(() => emitInvalidation('status'))

  app.post('/api/v1/engine/reload-again', (c) => {
    if (!guard?.loadAgain()) return err(c, 409, 'nothing_to_reload', 'No failed reload is waiting to be loaded again.')
    emitInvalidation('status')
    return c.json({ ok: true }, 202)
  })
}
