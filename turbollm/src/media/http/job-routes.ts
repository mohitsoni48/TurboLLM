// The job routes (MGEN-C-002, MGEN-C-010-012, MGEN-C-020, MGEN-C-031, MGEN-C-041, MGEN-C-043, MGEN-C-080), mounted on
// the daemon's API and on the Turbo Link façade with the same handlers.
import type { Hono } from 'hono'
import { drawSeed, takeSubmission } from '../queue/submission-intake'
import type { MediaModule } from '../media-module'
import { refuse } from './refusal'
import { denied, type MediaMount, notFound } from './route-access'
import { readSubmission } from './submission-body'

export function registerJobRoutes(app: Hono, media: MediaModule, mount: MediaMount, random: () => number = Math.random): void {
  const base = `${mount.prefix}/media-generation`

  app.get(`${base}/availability`, async (c) => {
    const refusal = denied(c, mount.credentialOf(c), 'availability')
    return refusal ?? c.json(await media.jobs.availability())
  })

  app.post(`${base}/jobs`, async (c) => {
    const credential = mount.credentialOf(c)
    const refusal = denied(c, credential, 'submit')
    if (refusal) return refusal
    const received = await readSubmission(c.req.raw)
    if (!received.ok) return refuse(c, 'invalid_input', { fields: received.fields })
    const intake = await takeSubmission(received.body, received.image, { randomSeed: () => drawSeed(random), workflowFor: media.workflowFor })
    if (!intake.ok) return refuse(c, 'invalid_input', { fields: intake.fields })
    const request = { ...intake.request, origin: mount.originOf(c, intake.request.origin) }
    const outcome = await media.jobs.submit(request, credential.identity)
    if (!outcome.ok) return refuse(c, outcome.category, { machine: outcome.machine, fields: outcome.fields })
    return c.json({ id: outcome.id, state: outcome.state, jobs_ahead: outcome.jobs_ahead }, 202)
  })

  app.get(`${base}/jobs/:id`, (c) => {
    const credential = mount.credentialOf(c)
    const refusal = denied(c, credential, 'status')
    if (refusal) return refusal
    const snapshot = media.jobs.status(c.req.param('id'), credential)
    return snapshot ? c.json(snapshot) : notFound(c)
  })

  app.get(`${base}/jobs/:id/preview`, (c) => {
    const credential = mount.credentialOf(c)
    const refusal = denied(c, credential, 'status')
    if (refusal) return refusal
    const frame = media.jobs.preview(c.req.param('id'), credential)
    if (!frame) return notFound(c)
    return c.body(Buffer.from(frame.bytes), 200, { 'content-type': frame.mime, 'cache-control': 'no-store' })
  })

  app.post(`${base}/jobs/:id/cancel`, async (c) => {
    const credential = mount.credentialOf(c)
    const refusal = denied(c, credential, 'cancel')
    if (refusal) return refusal
    const state = await media.jobs.cancel(c.req.param('id'), credential)
    return state === null ? notFound(c) : c.json({ state })
  })

  app.get(`${base}/queue`, (c) => {
    const credential = mount.credentialOf(c)
    return denied(c, credential, 'status') ?? c.json(media.jobs.queueSnapshot(credential))
  })

  app.get(`${base}/model-wait`, (c) => denied(c, mount.credentialOf(c), 'status') ?? c.json(media.status.modelWait()))

  app.get(`${base}/status`, async (c) => {
    const credential = mount.credentialOf(c)
    return denied(c, credential, 'status') ?? c.json(await media.statusBoard.read(credential))
  })
}
