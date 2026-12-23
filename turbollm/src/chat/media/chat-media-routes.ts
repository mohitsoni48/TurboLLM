// The chat's own media routes (plan section 5): a card's Retry and a result's Details. Retry submits the part's
// requested fields again with the same origin and a new request key, and the same part names the new job; it never
// asks the model (MGCH-C-034, MGCH-C-040.4). A part copied by a fork is read-only (MGCH-C-082.7). Details reads the
// part's job record (MGCH-C-038). Registered beside the chat routes when media generation is wired.
import { randomUUID } from 'node:crypto'
import type { Context, Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { Deps } from '../../deps'
import { chatRefusalBody, chatRefusalStatus, mediaRefusalBody } from '../chat-refusal'
import type { Message } from '../db'
import { ChatMediaPort } from './chat-media-port'
import { logGenerationJob } from './chat-media-log'
import type { GenerationPart } from './domain/generation-part'
import { resubmission } from './domain/resubmit'
import { updatePart } from './generation-parts-store'
import { referenceBytes } from './input-image'
import { JobFollower } from './part-stream'
import { settlePart } from './part-settle'

const PART_ROUTE = '/api/v1/conversations/:id/messages/:msgId/parts/:partId'

export function registerChatMediaRoutes(app: Hono, d: Deps): void {
  const port = ChatMediaPort.of(d)
  if (!port) return
  app.post(`${PART_ROUTE}/retry`, async (c) => {
    const found = partOf(c, d)
    if ('response' in found) return found.response
    if (!port.mayGenerate(port.credentialOf(c))) return refusal(c, port, 'permission_denied', { capability: 'media:generate' })
    if (found.part.kind === 'reference') return c.json(chatRefusalBody('reference_part', 'This generation was copied from another chat and cannot be retried here.'), 409)
    return retry(c, d, port, found.message, found.part)
  })
  app.get(`${PART_ROUTE}/details`, (c) => {
    const found = partOf(c, d)
    if ('response' in found) return found.response
    const record = found.part.jobId ? port.status(found.part.jobId)?.record : null
    if (!record) return c.json(chatRefusalBody('not_found', 'This generation has no job.'), 404)
    const { requested, resolved } = record
    return c.json({
      mode: record.mode,
      prompt: requested.prompt,
      negative_prompt: requested.negative_prompt ?? null,
      seed: resolved.seed,
      steps: resolved.steps,
      size: { width: resolved.width, height: resolved.height },
      length_s: resolved.length_s ?? null,
      workflow: record.workflow,
      ignored_fields: record.ignored_fields,
    })
  })
}

function partOf(c: Context, d: Deps): { message: Message; part: GenerationPart } | { response: Response } {
  const { id, msgId, partId } = c.req.param()
  const message = d.db.getMessage(msgId)
  const part = message?.convId === id ? message.generationParts?.find((p) => p.partId === partId) : undefined
  if (!message || !part) return { response: c.json(chatRefusalBody('not_found', 'Generation not found.'), 404) }
  return { message, part }
}

async function retry(c: Context, d: Deps, port: ChatMediaPort, message: Message, part: GenerationPart): Promise<Response> {
  const again = resubmission('retry', { forced: part.origin === 'forced', requested: part.requested, origin: message.id, requestKey: part.requestKey ?? '' }, null)
  const { input_image: inputRef, ...fields } = again.submits ?? {}
  const image = typeof inputRef === 'string' ? await referenceBytes(d.db, port, message.convId, inputRef) : null
  if (typeof inputRef === 'string' && !image) return refusal(c, port, 'invalid_input', { fields: [{ field: 'input_image', rule: 'is no longer available' }] })
  const requestKey = `chat:${message.convId}:${message.id}:${part.partId}:${randomUUID()}`
  const follower = new JobFollower(port)
  const body = { ...fields, origin: { kind: 'chat', conversation: message.convId, message: again.origin }, request_key: requestKey }
  const outcome = await port.accept(body, image, port.credentialOf(c).identity)
  if (!outcome.ok) {
    follower.close()
    return refusal(c, port, outcome.category, { machine: outcome.machine, fields: outcome.fields })
  }
  d.db.transaction(() => {
    updatePart(d.db, message.id, part.partId, { jobId: outcome.id, lastState: outcome.state, mediaItems: [], refusal: null, requestKey })
    port.referenceJob(message.id, outcome.id, port.status(outcome.id)?.media_ids ?? [])
  })
  logGenerationJob(d, outcome.id, part.origin === 'forced' ? String(fields.mode).replace(/^.*_to_/, '') : 'auto', String(fields.prompt ?? ''))
  followRetriedPart(d, follower, { convId: message.convId, messageId: message.id, partId: part.partId, jobId: outcome.id })
  return c.json({ jobId: outcome.id, state: outcome.state })
}

/** Follows a Retried part's new job and settles the part from its end. A failure of the follow or the settle (the
 *  store closing at stop, a write that throws) is logged naming the part and its job, never left unhandled, and the
 *  follower is always closed (CHEF-C-012). */
function followRetriedPart(d: Deps, follower: JobFollower, retried: { convId: string; messageId: string; partId: string; jobId: string }): void {
  const { convId, messageId, partId, jobId } = retried
  void follower
    .follow(jobId, () => {})
    .then((end) => settlePart(d.db, messageId, partId, jobId, end))
    .catch((error: unknown) => {
      console.error(`[chat] settling part ${partId} of message ${messageId} in chat ${convId} from its retried job ${jobId} failed`, error)
    })
    .finally(() => follower.close())
}

function refusal(c: Context, port: ChatMediaPort, category: string, extra: Parameters<ChatMediaPort['refusalBody']>[1] = {}): Response {
  return c.json(mediaRefusalBody(port.refusalBody(category, extra)), chatRefusalStatus(category) as ContentfulStatusCode)
}
