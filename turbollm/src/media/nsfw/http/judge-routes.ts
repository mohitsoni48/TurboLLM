// The judge lease on a media host's Turbo Link façade (MGNB-C-106; SF-5): `POST /api/link/v1/media-generation/nsfw/judge
// { items?, wanted }`. A forwarding device whose "Blur NSFW results" is on asks its host to judge its own items; the
// lease covers every pending item of its link identity and is withdrawn with `wanted: false`. `items` only wakes the
// worker for new items. Answers `202 { accepted }`. Needs `media:generate`, like every media route of the façade.
import type { Hono } from 'hono'
import type { MediaMount } from '../../http/route-access'
import { denied } from '../../http/route-access'
import { refuse } from '../../http/refusal'
import type { JudgingWants } from '../judging-wants'

export function registerJudgeRoute(app: Hono, wants: JudgingWants, mount: MediaMount): void {
  app.post(`${mount.prefix}/media-generation/nsfw/judge`, async (c) => {
    const credential = mount.credentialOf(c)
    const refusal = denied(c, credential, 'nsfw_judge')
    if (refusal) return refusal
    const body = (await c.req.json().catch(() => null)) as { wanted?: unknown; items?: unknown } | null
    const items = body?.items
    const validItems = items === undefined || (Array.isArray(items) && items.every((id) => typeof id === 'string'))
    if (!body || typeof body.wanted !== 'boolean') return refuse(c, 'invalid_input', { fields: [{ field: 'wanted', rule: 'must be true or false' }] })
    if (!validItems) return refuse(c, 'invalid_input', { fields: [{ field: 'items', rule: 'must be a list of media IDs' }] })
    wants.lease(credential.identity, body.wanted)
    if (body.wanted && Array.isArray(items) && items.length > 0) wants.changed()
    return c.json({ accepted: true }, 202)
  })
}
