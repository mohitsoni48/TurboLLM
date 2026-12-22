// contract:mgap-error-statuses (checks.md): every refusal and failure of the media endpoints has one HTTP status, type and
// code, from one mapping (MGAP-C-060.1, .2, .4, .5; MGAP-C-107; vectors mgap_error_map em-001 to em-025). The existing
// body-cap refusal keeps its body. The method's sdk-client steps (the OpenAI library's error kinds) are not run: the
// project does not declare the `openai` package; the status and `type` they key on are asserted here.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=120000 src/media/api/test/gateway-errors.test.ts
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { test } from 'node:test'
import { blockNonLoopbackConnects } from '../../test/test-support/autostart-network'
import { bootMediaDaemon, type MediaDaemon, textToImage } from '../../test/test-support/media-daemon'
import { TestBackend } from '../../test/test-support/test-backend'
import { MGEN_VALUES } from '../../test/test-support/vectors'
import { apiStrings, loadApiVectors, MGAP_VALUES } from './test-support/gateway-spec'
import { WireRequest } from './test-support/held-wire-client'

const STRINGS = apiStrings()
const CALL_DEADLINE_MS = 30_000
/** The gateway body cap the too-large run sets (`gateway.maxBodyMb`, its lowest allowed value). */
const BODY_CAP_MB = 1

interface ErrorRow {
  status: number
  envelope: string
  type: string
  code: string | null
}

const errorRows = new Map(loadApiVectors<{ cause: string; protocol: string }, ErrorRow>('mgap_error_map').cases.filter((c) => c.input.protocol === 'openai').map((c) => [c.input.cause, c.expect]))

/** A media daemon on the test-backend with no chat model (the GPU is not shared, so no swap is involved). */
async function mediaDaemon(t: TestContext, extra: Parameters<typeof bootMediaDaemon>[0] = {}): Promise<{ daemon: MediaDaemon; backend: TestBackend }> {
  const backend = new TestBackend()
  backend.sharesGpuWithChat = false
  const daemon = await bootMediaDaemon({ backends: { test: backend }, backend: 'test', sharesGpu: false, ...extra })
  t.after(() => daemon.stop())
  return { daemon, backend }
}

async function send(daemon: MediaDaemon, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<WireRequest> {
  const request = new WireRequest(daemon.origin, method, path, body, headers)
  await request.done
  return request
}

function errorOf(request: WireRequest): { message?: string; type?: string; code?: string | null; param?: string | null } {
  return ((JSON.parse(request.text || '{}') as { error?: Record<string, never> }).error ?? {}) as never
}

async function queueLength(daemon: MediaDaemon): Promise<number> {
  const snapshot = await daemon.client.queue()
  return snapshot.body.jobs.length
}

test('MGAP-C-060.1 with the queue at value:mgen.queue.max_jobs, an image request answers 429 rate_limit_error queue_full and the queue length is unchanged', async (t) => {
  const { daemon, backend } = await mediaDaemon(t)
  backend.next({ holdBeforeStep: 0 })
  for (let i = 0; i < MGEN_VALUES.queueMaxJobs; i++) {
    const answer = await daemon.client.submit(textToImage(`fill ${i}`))
    assert.equal(answer.failure, null, `filling the queue: job ${i} answered ${JSON.stringify(answer.body)}`)
  }
  assert.equal(await queueLength(daemon), MGEN_VALUES.queueMaxJobs, 'precondition: the queue is full')
  const full = await send(daemon, 'POST', '/v1/images/generations', { prompt: 'one more' })

  assert.equal(full.status, 429, `MGAP-C-060.1: ${full.describe()}`)
  assert.deepEqual(errorOf(full), { message: STRINGS['mgen.error.queue_full'], type: 'rate_limit_error', code: 'queue_full', param: null }, 'MGAP-C-060.1: the Errors table row')
  assert.equal(await queueLength(daemon), MGEN_VALUES.queueMaxJobs, 'MGAP-C-060.1: the queue length is unchanged')
})

test('MGAP-C-060.2 with ComfyUI configured on another machine that does not answer, an image request answers 503 server_error backend_unreachable with the parent reason', async (t) => {
  const network = blockNonLoopbackConnects()
  t.after(() => network.restore())
  const daemon = await bootMediaDaemon({ backend: 'comfyui', comfyui: { url: 'http://192.0.2.1:8188' } })
  t.after(() => daemon.stop())
  const unreachable = await send(daemon, 'POST', '/v1/images/generations', { prompt: 'a red fox' })

  assert.equal(unreachable.status, 503, `MGAP-C-060.2: ${unreachable.describe()}`)
  const error = errorOf(unreachable)
  assert.deepEqual([error.type, error.code, error.message], ['server_error', 'backend_unreachable', STRINGS['mgen.error.backend_unreachable']], `MGAP-C-060.2: ${unreachable.describe()}`)
  assert.ok(network.attempts.every((a) => a.host === '192.0.2.1'), 'MGAP-C-060.2: only the configured address was contacted')
})

test('MGAP-C-060.4 an edit whose body exceeds the gateway body cap answers 413 request_too_large with the existing body before any job is created', async (t) => {
  const { daemon, backend } = await mediaDaemon(t, {
    configure: (c) => {
      c.gateway.maxBodyMb = BODY_CAP_MB
    },
  })
  const form = new FormData()
  form.set('prompt', 'night')
  form.set('image', new Blob([Buffer.alloc(BODY_CAP_MB * 1024 * 1024 + 1)], { type: 'image/png' }), 'big.png')
  const res = await fetch(`${daemon.origin}/v1/images/edits`, { method: 'POST', body: form, signal: AbortSignal.timeout(CALL_DEADLINE_MS) })
  const body = (await res.json()) as { error?: { type?: string; code?: string; message?: string } }

  assert.equal(res.status, 413, `MGAP-C-060.4: ${JSON.stringify(body)}`)
  assert.equal(body.error?.code, 'request_too_large', 'MGAP-C-060.4: code')
  assert.equal(body.error?.type, 'invalid_request_error', "MGAP-C-060.4: the gateway's existing body")
  assert.equal(backend.accepted.length, 0, 'MGAP-C-060.4: test-backend received nothing')
  assert.equal(await queueLength(daemon), 0, 'MGAP-C-060.4: no job was created')
})

test('MGAP-C-060.5 every 4xx and 5xx body of the media endpoints a request can reach has error.message, error.type and error.code equal to its mgap_error_map row', async (t) => {
  const network = blockNonLoopbackConnects()
  t.after(() => network.restore())
  const { daemon, backend } = await mediaDaemon(t)
  backend.next({ holdBeforeStep: 0 })
  const queuedVideo = new WireRequest(daemon.origin, 'POST', '/v1/videos', { prompt: 'waves' })
  await queuedVideo.done
  const videoId = String(queuedVideo.json().id)
  const reachable: { cause: string; request: () => Promise<WireRequest> }[] = [
    { cause: 'invalid_input', request: () => send(daemon, 'POST', '/v1/images/generations', { prompt: '' }) },
    { cause: 'invalid_size', request: () => send(daemon, 'POST', '/v1/images/generations', { prompt: 'fox', size: 'large' }) },
    { cause: 'invalid_response_format', request: () => send(daemon, 'POST', '/v1/images/generations', { prompt: 'fox', response_format: 'png' }) },
    { cause: 'n_unsupported', request: () => send(daemon, 'POST', '/v1/images/generations', { prompt: 'fox', n: 2 }) },
    { cause: 'unsupported_parameter', request: () => send(daemon, 'POST', '/v1/images/generations', { prompt: 'fox', stream: true }) },
    { cause: 'invalid_content_type', request: () => send(daemon, 'POST', '/v1/images/edits', { prompt: 'fox', image: 'https://example.invalid/a.png' }) },
    {
      cause: 'invalid_idempotency_key',
      request: () => send(daemon, 'POST', '/v1/images/generations', { prompt: 'fox' }, { 'Idempotency-Key': 'k'.repeat(MGAP_VALUES.idempotencyKeyMaxChars + 1) }),
    },
    { cause: 'not_found', request: () => send(daemon, 'GET', '/v1/videos/job_unknown') },
    { cause: 'method_not_allowed', request: () => send(daemon, 'GET', '/v1/images/generations') },
    { cause: 'video_not_ready', request: () => send(daemon, 'GET', `/v1/videos/${videoId}/content`) },
  ]
  for (const { cause, request } of reachable) {
    const row = errorRows.get(cause)
    assert.ok(row, `mgap_error_map has an OpenAI row for ${cause}`)
    const answer = await request()
    const error = errorOf(answer)
    assert.equal(answer.status, row.status, `MGAP-C-060.5 ${cause}: ${answer.describe()}`)
    assert.deepEqual({ type: error.type, code: error.code }, { type: row.type, code: row.code }, `MGAP-C-060.5 ${cause}: ${answer.describe()}`)
    assert.ok(typeof error.message === 'string' && error.message.length > 0, `MGAP-C-060.5 ${cause}: error.message is set`)
  }
  assert.deepEqual(network.attempts, [], 'MGAP-C-060.5: no address found in a body was contacted')
})
