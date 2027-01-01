// Vector tests of the gateway's pure seams (docs/dexter/media-generation-api-web-typescript-plan.md, section 2):
// mgap_route over domain/api-route.ts routeMediaApi (answer column) and auth.ts requiredCapability (capability
// column), and mgap_error_map over domain/api-errors.ts apiErrorAnswer. Only the cases of the daemon's own /v1
// dispatcher are loaded here: the Turbo Link façade case rt-018 is observed on the daemon (gateway-access.test.ts), and
// the phone cases (MGAP-A-*) are not bound to web-typescript.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { requiredCapability } from '../../../auth'
import { seamFunction } from '../../test/test-support/seam'
import { apiCaseCriteria, apiVectorTestName, loadApiVectors } from './test-support/gateway-spec'

type MediaApiEndpoint = 'images.generations' | 'images.edits' | 'videos.create' | 'videos.list' | 'videos.retrieve' | 'videos.content' | 'videos.delete'
type RouteAnswer = { endpoint: MediaApiEndpoint; videoId?: string } | { refusal: 'method_not_allowed' | 'not_found' } | null
type RouteMediaApi = (method: string, path: string) => RouteAnswer

interface RouteInput {
  method: string
  path: string
  server: string
}

interface RouteExpect {
  answer: string
  capability: string | null
}

const routes = loadApiVectors<RouteInput, RouteExpect>('mgap_route')

/** The vector's answer column as routeMediaApi's result: an endpoint (with the one path segment after /v1/videos/ as the
 *  video ID), a refusal, or null for a path the dispatcher leaves to its existing branches. */
function expectedRoute(input: RouteInput, answer: string): RouteAnswer {
  if (answer === 'not_media') return null
  if (answer === '405') return { refusal: 'method_not_allowed' }
  if (answer === '404') return { refusal: 'not_found' }
  const videoId = /^\/v1\/videos\/([^/]+)/.exec(input.path)?.[1]
  return videoId ? { endpoint: answer as MediaApiEndpoint, videoId } : { endpoint: answer as MediaApiEndpoint }
}

for (const entry of routes.cases.filter((c) => c.input.server === 'daemon')) {
  test(apiVectorTestName(routes, entry), async () => {
    const criteria = apiCaseCriteria(routes, entry)
    const routeMediaApi = await seamFunction<RouteMediaApi>('media/api/domain/api-route.ts', 'routeMediaApi', criteria)
    const { method, path } = entry.input

    assert.deepEqual(routeMediaApi(method, path), expectedRoute(entry.input, entry.expect.answer), `${criteria}: ${method} ${path} is dispatched as the vector says`)
    assert.equal(requiredCapability(method, path), entry.expect.capability, `${criteria}: a remote credential needs ${entry.expect.capability} for ${method} ${path}`)
  })
}

interface ErrorInput {
  cause: string
  protocol: 'openai' | 'anthropic'
}

interface ErrorExpect {
  status: number
  envelope: string
  type: string
  code: string | null
  message: string[]
  marks_no_retry?: boolean
}

interface ApiErrorAnswer {
  status: number
  envelope: string
  type: string
  code: string | null
  messageKeys: string[]
  marksNoRetry: boolean
}

type ApiErrorAnswerFn = (cause: string, protocol: 'openai' | 'anthropic') => ApiErrorAnswer

const errors = loadApiVectors<ErrorInput, ErrorExpect>('mgap_error_map')

for (const entry of errors.cases) {
  test(apiVectorTestName(errors, entry), async () => {
    const criteria = apiCaseCriteria(errors, entry)
    const apiErrorAnswer = await seamFunction<ApiErrorAnswerFn>('media/api/domain/api-errors.ts', 'apiErrorAnswer', criteria)
    const { cause, protocol } = entry.input
    const { status, envelope, type, code, message, marks_no_retry } = entry.expect

    const answer = apiErrorAnswer(cause, protocol)
    assert.deepEqual(
      {
        status: answer.status,
        envelope: answer.envelope,
        type: answer.type,
        code: answer.code,
        messageKeys: answer.messageKeys,
        marksNoRetry: answer.marksNoRetry,
      },
      { status, envelope, type, code, messageKeys: message, marksNoRetry: marks_no_retry ?? false },
      `${criteria}: ${cause} over ${protocol} answers as the Errors table row`,
    )
  })
}
