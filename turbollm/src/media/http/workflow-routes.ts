// The workflow routes (MGWF-C-040-050, MGWF-C-060, MGWF-C-070; plan section 6): the capabilities read on the daemon's
// API and on the Turbo Link façade, and every write, the recheck and the edit read on the daemon's API only, where
// lanAuth holds a remote-access credential to `config:write` (auth.ts requiredCapability).
import type { Context, Hono } from 'hono'
import { isMode, type Mode } from '../domain/values'
import type { MediaModule } from '../media-module'
import type { SetAction } from '../workflows/model-downloads'
import type { Answered } from '../workflows/workflow-editing'
import type { WorkflowsModule } from '../workflows/workflows-module'
import { denied, type MediaMount, notFound } from './route-access'
import { readWorkflowFile } from './workflow-file-body'

const PATH = '/media-generation/workflows'

/** Whether the caller may change workflows and model files: this machine, or one that presented a key. A credential
 *  that names no grant reads as the owner (credential.ts), so the access table alone admits an open LAN's stranger. */
export type MayWrite = (c: Context) => boolean

function keyRequired(c: Context): Response {
  return c.json({ error: { code: 'api_key_required', category: 'permission_denied', message: 'Changing media workflows or models from another device requires an API key.' } }, 403)
}

/** The capabilities read, on both mounts. */
export function registerCapabilitiesRoute(app: Hono, media: MediaModule, mount: MediaMount): void {
  app.get(`${mount.prefix}${PATH}/capabilities`, async (c) => {
    const refusal = denied(c, mount.credentialOf(c), 'availability')
    if (refusal) return refusal
    const read = await media.capabilities.read()
    return read.ok ? c.json(read.capabilities) : c.json(read.body, read.status as 403 | 503)
  })
}

/** Every workflow write on the daemon's API. A forwarding device has no workflows of its own to change. */
export function registerWorkflowWrites(app: Hono, media: MediaModule, mount: MediaMount, mayWrite: MayWrite): void {
  const base = `${mount.prefix}${PATH}`
  const withWorkflows = (handle: (c: Context, workflows: WorkflowsModule) => Promise<Response> | Response) => async (c: Context) => {
    const refusal = denied(c, mount.credentialOf(c), 'availability')
    if (refusal) return refusal
    if (!mayWrite(c)) return keyRequired(c)
    return media.workflows ? handle(c, media.workflows) : notFound(c)
  }
  app.post(
    `${base}/recheck`,
    withWorkflows(async (c, w) => {
      await w.catalog.recheck()
      return c.json({}, 202)
    }),
  )
  app.post(`${base}/imports`, withWorkflows(async (c, w) => withFile(c, (bytes, name) => w.editing.importFile(bytes, name))))
  app.post(`${base}/imports/:importId/save`, withWorkflows(async (c, w) => answer(c, w.editing.saveImport(param(c, 'importId'), await jsonOf(c)))))
  app.patch(`${base}/workflows/:id`, withWorkflows(async (c, w) => answer(c, w.editing.edit(param(c, 'id'), await jsonOf(c)))))
  app.get(`${base}/workflows/:id/editable`, withWorkflows((c, w) => answer(c, w.editing.editable(param(c, 'id')))))
  app.post(`${base}/workflows/:id/replacement`, withWorkflows(async (c, w) => withFile(c, (bytes, name) => w.editing.replaceFile(param(c, 'id'), bytes, name))))
  app.delete(`${base}/workflows/:id`, withWorkflows((c, w) => answer(c, w.editing.delete(param(c, 'id')))))
  app.put(
    `${base}/active/:mode`,
    withWorkflows(async (c, w) => {
      const mode = param(c, 'mode')
      const workflowId = (await jsonOf(c)).workflowId
      if (!isMode(mode) || typeof workflowId !== 'string' || !w.catalog.chooseActive(mode, workflowId)) return refusal(c, 400, 'mgwf.rule.workflow_unknown', { mode })
      return c.json({ active: workflowId })
    }),
  )
}

/** A mode's default model downloads and their removal (MGWF-C-020-031), on the daemon's API. */
export function registerModelRoutes(app: Hono, media: MediaModule, mount: MediaMount, mayWrite: MayWrite): void {
  const base = `${mount.prefix}${PATH}/models/:mode`
  const forMode = (handle: (c: Context, workflows: WorkflowsModule, mode: Mode) => Promise<Response> | Response) => async (c: Context) => {
    const refusal = denied(c, mount.credentialOf(c), 'availability')
    if (refusal) return refusal
    if (c.req.method !== 'GET' && !mayWrite(c)) return keyRequired(c)
    const mode = param(c, 'mode')
    return media.workflows && isMode(mode) ? handle(c, media.workflows, mode) : notFound(c)
  }
  app.get(`${base}/offer`, forMode(async (c, w, mode) => answer(c, await w.downloads.offer(mode))))
  app.post(
    `${base}/downloads`,
    forMode(async (c, w, mode) => {
      const key = (await jsonOf(c)).key
      return answer(c, await w.downloads.accept(mode, typeof key === 'string' && key !== '' ? key : crypto.randomUUID()))
    }),
  )
  app.post(
    `${base}/downloads/:action`,
    forMode((c, w, mode) => {
      const action = param(c, 'action')
      return isSetAction(action) ? answer(c, w.downloads.action(mode, action)) : notFound(c)
    }),
  )
  app.get(`${base}/removal`, forMode((c, w, mode) => answer(c, w.removal.offer(mode))))
  app.post(`${base}/removal`, forMode(async (c, w, mode) => answer(c, await w.removal.accept(mode))))
}

function isSetAction(action: string): action is SetAction {
  return action === 'pause' || action === 'resume' || action === 'cancel' || action === 'retry'
}

async function withFile(c: Context, use: (bytes: Uint8Array, fileName: string) => Promise<Answered<Record<string, unknown>>>): Promise<Response> {
  const file = await readWorkflowFile(c.req.raw)
  if (!file.ok) return refusal(c, 400, 'mgwf.import.error.not_json', {})
  return answer(c, await use(file.bytes, file.fileName))
}

function answer(c: Context, answered: Answered<Record<string, unknown>>): Response {
  if (answered.ok) return c.json(answered.body)
  const extra = answered.problems ? { problems: answered.problems } : {}
  return refusal(c, answered.status, answered.code, answered.params ?? {}, extra)
}

function refusal(c: Context, status: 400 | 403 | 404 | 409 | 507, code: string, params: Record<string, unknown>, extra: Record<string, unknown> = {}): Response {
  return c.json({ error: { code, category: status === 404 ? 'not_found' : 'invalid_input', reason: code, params, ...extra } }, status)
}

function param(c: Context, name: string): string {
  return c.req.param(name) ?? ''
}

async function jsonOf(c: Context): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await c.req.json()
    return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  } catch (error) {
    if (error instanceof SyntaxError) return {}
    throw error
  }
}
