// The video endpoints over HTTP (MGAP-C-040 to MGAP-C-046): create, retrieve, list and delete answer JSON from the
// Videos service; content streams the stored file with Range support (MGAP-C-042), once the video is completed.
import { answerStoredFile } from '../../http/stored-file-answer'
import { apiFailure } from '../api-failure'
import type { VideoAnswer } from '../videos'
import { notFound } from '../videos'
import { type ApiCall, failed } from './api-call'

export async function answerVideo(call: ApiCall): Promise<Response> {
  if (call.endpoint === 'videos.content') return content(call)
  return json(call, await videoAnswer(call))
}

function videoAnswer(call: ApiCall): VideoAnswer | Promise<VideoAnswer> {
  const { api, caller, accepted } = call
  const id = call.videoId ?? ''
  switch (call.endpoint) {
    case 'videos.create': {
      const file = accepted.imageField ? call.files.find((f) => f.field === accepted.imageField) : undefined
      const image = file ? { bytes: file.bytes, size: file.size ?? file.bytes.length } : null
      const imageField = accepted.imageField ?? 'input_reference'
      return api.videos.create({ caller, submission: accepted.submission, ignored: accepted.ignored, image, imageField, requestKey: accepted.requestKey })
    }
    case 'videos.list':
      return api.videos.list(caller, Object.fromEntries(new URL(call.c.req.url).searchParams))
    case 'videos.delete':
      return api.videos.delete(id, caller)
    default:
      return api.videos.retrieve(id, caller)
  }
}

function json(call: ApiCall, answer: VideoAnswer): Response {
  if ('failure' in answer) return failed(call.c, call.log, answer.failure)
  if (typeof answer.body.id === 'string' && answer.body.object === 'video') call.log.job(answer.body.id)
  call.log.end(200, null, answer.body)
  return call.c.json(answer.body, 200)
}

/** GET /v1/videos/{id}/content: the video file of a completed video, whole or the asked range, through the one serve
 *  step (MSTI-C-104): the stored content type and nosniff, as the other serve routes send them. */
function content(call: ApiCall): Response {
  const id = call.videoId ?? ''
  const found = call.api.videos.visible(id, call.caller)
  if (!found) return failed(call.c, call.log, notFound(id))
  const status = String(call.api.videos.objectOf(found).status)
  const store = call.api.media.store
  const item = status === 'completed' ? found.snapshot.record.media_ids.map((m) => store.get(m)).find((m) => m?.mediaType.startsWith('video/')) : null
  if (!item) return failed(call.c, call.log, apiFailure('video_not_ready', { id, status }))
  call.log.job(id)
  const answer = answerStoredFile(call.c, store, item, { ranges: 'single_range', validator: 'none' })
  if (!answer) return failed(call.c, call.log, notFound(id))
  call.log.end(answer.status, null)
  return answer
}
