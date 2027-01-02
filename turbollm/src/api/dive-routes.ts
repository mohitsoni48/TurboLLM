// Turbo Dive: read its state and its history, change its settings, show its bar, and tell its program which model is
// loaded. Every one of these is for this computer alone. There is no route that gives it a task, so nobody who reaches
// the API, an agent included, can have it click or type.
import type { Context, Hono, MiddlewareHandler } from 'hono'
import type { Deps } from '../deps'
import { isLocalRequest } from '../auth'
import type { DiveAsk } from '../dive/companion'
import { isDiveEnabled } from '../dive/gate'
import { err } from './http'

/** What the page may ask of the program; anything else is refused. */
export function readAsk(b: unknown): DiveAsk | null {
  const v = (b ?? {}) as Record<string, unknown>
  if (v.do === 'open' || v.do === 'stop') return { do: v.do }
  if (v.do === 'mode' && (v.mode === 'show_me' || v.mode === 'do_it')) return { do: 'mode', mode: v.mode }
  if (v.do === 'pace' && (v.pace === 'deliberate' || v.pace === 'balanced' || v.pace === 'fast')) return { do: 'pace', pace: v.pace }
  if (v.do === 'shortcut' && typeof v.keys === 'string' && v.keys.length <= 60) return { do: 'shortcut', keys: v.keys }
  return null
}

export function registerDiveRoutes(app: Hono, d: Deps): void {
  const isFromApp = (c: Context) => ['same-origin', 'none', undefined].includes(c.req.header('sec-fetch-site'))
  const guard: MiddlewareHandler = async (c, next) => {
    if (!d.dive) return err(c, 501, 'dive_unsupported', 'Turbo Dive needs Windows.')
    if (!isLocalRequest(c, d)) return err(c, 403, 'forbidden', 'Turbo Dive can only be used on the computer it controls.')
    // Reads too: the history holds the titles of windows.
    if (!isFromApp(c)) return err(c, 403, 'forbidden', 'This must come from the TurboLLM app itself.')
    await next()
  }
  const view = () => ({ enabled: isDiveEnabled(d, true), ...d.dive!.view() })

  app.get('/api/v1/dive', guard, (c) => c.json(view()))

  // Whether to offer it at all. Never an error, because every settings page asks. Anyone but the app on this computer
  // hears "no": what is installed here is not theirs to know.
  app.get('/api/v1/dive/installed', (c) => c.json({ installed: isLocalRequest(c, d) && isFromApp(c) && (d.dive?.isInstalled() ?? false) }))

  // Asked by the program with every request (TurboLlm in dive/crates/runtime/src/gateway.rs).
  app.get('/api/v1/dive/model', guard, (c) => {
    const { state, model } = d.manager.status()
    if (state !== 'running' || !model) return c.json({ model: null })
    const file = d.scanner.get(model.key)
    return c.json({ model: { id: model.key, name: model.name, sees: model.vision, family: file?.arch ?? '', size_bytes: file?.sizeBytes ?? 0 } })
  })

  app.get('/api/v1/dive/history', guard, (c) => c.json({ steps: d.dive!.history() }))

  app.delete('/api/v1/dive/history', guard, (c) => {
    d.dive!.clearHistory()
    return c.json({ ok: true })
  })

  app.post('/api/v1/dive/do', guard, async (c) => {
    const ask = readAsk(await c.req.json().catch(() => null))
    if (!ask) return err(c, 400, 'invalid_request', 'Turbo Dive does not know that.')
    if (!isDiveEnabled(d, true)) return err(c, 409, 'dive_off', 'Turbo Dive is turned off.')
    if (!d.dive!.ask(ask)) return err(c, 409, 'dive_not_running', d.dive!.view().problem ?? 'Turbo Dive is still starting. Try again in a moment.')
    return c.json({ ok: true }, 202)
  })

  /** After it ended by itself. */
  app.post('/api/v1/dive/start', guard, async (c) => {
    if (!isDiveEnabled(d, true)) return err(c, 409, 'dive_off', 'Turbo Dive is turned off.')
    await d.dive!.turn(true)
    return c.json(view())
  })
}
