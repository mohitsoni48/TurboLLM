// HTTP under /api/v1/computer. codeAuth is applied in server.ts, so another device needs a key for every one of these.
import { ignore } from './ignore'
import type { Context, Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { holdOpen } from '../auth'
import type { Deps } from '../deps'
import { daemonTick } from '../util/daemon-ticks'
import { type ComputerRefusal, type ComputerService, NO_VISION_NOTE, Refused } from './computer-service'

const REFUSALS: Record<ComputerRefusal, { status: 404 | 409; message: string }> = {
  busy: { status: 409, message: 'A task is already running.' },
  no_model: { status: 409, message: 'Load a model on this computer first.' },
  no_browser: { status: 409, message: 'Install Google Chrome, Microsoft Edge or Chromium to use Computer.' },
  no_desktop: { status: 409, message: 'A desktop session is needed to use Computer.' },
  no_screen_control: { status: 409, message: 'This machine\'s screen cannot be controlled yet.' },
  no_vision: { status: 409, message: NO_VISION_NOTE },
  browser_removed: { status: 409, message: 'The browser that holds your Computer sign-ins is not installed.' },
  request_gone: { status: 409, message: 'That request is no longer waiting.' },
  run_active: { status: 409, message: 'A task is running. Stop it first.' },
  not_found: { status: 404, message: 'No such run.' },
}

/** Under the ~100 s a tunnel lets a response sit silent. */
const HEARTBEAT_MS = 25_000
const BASE = '/api/v1/computer'

const fail = (c: Context, status: 400 | 403 | 404 | 409, code: string, message: string) =>
  c.json({ error: { code, message } }, status)

type Handler = (c: Context, service: ComputerService) => Response | Promise<Response>

/** Refused while the setting is off or this device cannot run Computer; a service refusal answers with its code. */
function route(d: Deps, handler: Handler) {
  return async (c: Context): Promise<Response> => {
    const service = d.computer
    if (!service?.enabled) return fail(c, 403, 'computer_disabled', 'Computer is turned off.')
    try {
      return await handler(c, service)
    } catch (e) {
      if (!(e instanceof Refused)) throw e
      const { status, message } = REFUSALS[e.code]
      return fail(c, status, e.code, message)
    }
  }
}

async function jsonObject(c: Context): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => null)
  return body && typeof body === 'object' ? body as Record<string, unknown> : {}
}

const startRun: Handler = async (c, service) => {
  const { task, target } = await jsonObject(c)
  if (typeof task !== 'string' || !task.trim()) return fail(c, 400, 'invalid_task', 'Type a task first.')
  if (target !== undefined && target !== 'browser' && target !== 'screen') {
    return fail(c, 400, 'invalid_target', 'A task runs in the browser or on the screen.')
  }
  return c.json({ id: await service.start(task.trim(), target ?? 'browser') }, 201)
}

const answerRequest: Handler = async (c, service) => {
  const { action, text } = await jsonObject(c)
  if (action !== 'allow' && action !== 'deny' && action !== 'continue' && action !== 'answer') {
    return fail(c, 400, 'invalid_action', 'Answer with allow, deny, continue or answer.')
  }
  service.answer(c.req.param('id') ?? '', c.req.param('requestId') ?? '', { action, text: typeof text === 'string' ? text : '' })
  return c.json({ ok: true })
}

/** Any event means "read again"; it carries no run content. */
const events: Handler = (c, service) =>
  streamSSE(c, holdOpen(c, async (stream) => {
    const tell = (runId: string) => { void stream.writeSSE({ event: 'computer', data: JSON.stringify({ runId }) }).catch(ignore) }
    const unsubscribe = service.subscribe(tell)
    const heartbeat = daemonTick(() => { void stream.write(': keep-alive\n\n').catch(ignore) }, HEARTBEAT_MS)
    try {
      await stream.write(': connected\n\n')
      await new Promise<void>((resolve) => stream.onAbort(resolve))
    } finally {
      clearInterval(heartbeat)
      unsubscribe()
    }
  }))

export function registerComputerRoutes(app: Hono, d: Deps): void {
  app.get(BASE, route(d, async (c, service) => c.json(await service.overview())))
  app.get(`${BASE}/events`, route(d, events))
  app.get(`${BASE}/runs`, route(d, (c, service) => c.json({ runs: service.runs() })))
  app.post(`${BASE}/runs`, route(d, startRun))
  app.get(`${BASE}/runs/:id`, route(d, (c, service) => c.json(service.run(c.req.param('id') ?? ''))))
  app.post(`${BASE}/runs/:id/stop`, route(d, (c, service) => {
    service.stop(c.req.param('id') ?? '')
    return c.json({ ok: true })
  }))
  app.post(`${BASE}/runs/:id/requests/:requestId`, route(d, answerRequest))
  app.delete(`${BASE}/runs/:id`, route(d, (c, service) => {
    service.delete(c.req.param('id') ?? '')
    return c.json({ ok: true })
  }))
  app.delete(`${BASE}/runs`, route(d, (c, service) => {
    service.deleteAll()
    return c.json({ ok: true })
  }))
  app.get(`${BASE}/runs/:id/pictures/:name`, route(d, (c, service) =>
    c.body(service.picture(c.req.param('id') ?? '', c.req.param('name') ?? ''), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' })))
  app.delete(`${BASE}/browser-data`, route(d, async (c, service) => {
    await service.clearBrowserData()
    return c.json({ ok: true })
  }))
}
