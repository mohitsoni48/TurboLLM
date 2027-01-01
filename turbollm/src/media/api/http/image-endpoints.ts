// POST /v1/images/generations and /v1/images/edits (MGAP-C-010 to MGAP-C-032): the request waits for its job's end
// and is answered from the job's record, as base64 written while the stored file is read, or as addresses of the
// parent's media read. A client that leaves gets no answer; its job runs on through the grace period.
import { createHash, randomUUID } from 'node:crypto'
import type { JobRecord } from '../../queue/job-record'
import type { ReceivedImage } from '../../queue/submission-intake'
import { reducedAnswer } from '../api-log'
import { requestFingerprint } from '../domain/fingerprint'
import { imageAnswerBody, imageAnswerSummary, type ImageAnswerInput } from '../image-answer'
import { endedFailure } from '../image-requests'
import { type ApiCall, failed } from './api-call'

/** The status logged for a request whose client left before its answer. */
const CLIENT_LEFT = 499

export async function answerImage(call: ApiCall): Promise<Response> {
  const { c, api, caller, log, accepted } = call
  const file = accepted.imageField ? call.files.find((f) => f.field === accepted.imageField) : undefined
  const image: ReceivedImage | null = file ? { bytes: file.bytes, size: file.size ?? file.bytes.length } : null
  const digest = file ? createHash('sha256').update(file.bytes).digest('hex') : null
  const outcome = await api.images.run({
    id: randomUUID(),
    caller,
    endpoint: call.endpoint,
    submission: accepted.submission,
    image,
    imageField: accepted.imageField ?? 'image',
    fingerprint: requestFingerprint(call.endpoint, caller.identity, call.body, digest),
    requestKey: accepted.requestKey,
    signal: c.req.raw.signal,
    onJob: (id) => log.job(id),
  })
  if ('left' in outcome) {
    log.end(CLIENT_LEFT, 'client_closed')
    return new Response(null, { status: CLIENT_LEFT })
  }
  if ('failure' in outcome) return failed(c, log, outcome.failure)
  const failure = endedFailure(outcome.record)
  return failure ? failed(c, log, failure) : imageAnswer(call, outcome.record)
}

function imageAnswer(call: ApiCall, record: JobRecord): Response {
  const store = call.api.media.store
  const items = record.media_ids.flatMap((id) => {
    const item = store.get(id)
    return item ? [{ id, bytes: item.bytes, open: () => store.file(id) }] : []
  })
  const input: ImageAnswerInput = {
    record,
    items,
    format: call.accepted.responseFormat ?? 'b64_json',
    origin: new URL(call.c.req.url).origin,
    ignored: call.accepted.ignored,
  }
  call.log.end(200, null, reducedAnswer(imageAnswerSummary(input), items.map((item) => item.bytes)))
  return new Response(imageAnswerBody(input), { status: 200, headers: { 'content-type': 'application/json' } })
}
