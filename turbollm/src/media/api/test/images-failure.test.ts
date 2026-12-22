// checks.md contract:mgap-image-job-failure on the api-daemon with comfy-stub as the backend, so ComfyUI's own failure
// text reaches the job: an image job that ends without images answers the Errors table's status and code for its
// category, or 409 cancelled when someone else cancelled it (MGAP-C-032.1 to .3, MGAP-C-104, MGAP-C-107).
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { ComfyStub } from '../../test/test-support/comfy-stub'
import { bootMediaDaemon, type MediaDaemon } from '../../test/test-support/media-daemon'
import { freeDiskBytes, writeSizeLimitFiles } from '../../test/test-support/progress-storage'
import { tmpDir } from '../../../test-support/tmp'
import { ApiClient, errorOf, filled, queueSnapshot, until } from './test-support/jobs-api'

const GENERATIONS = '/v1/images/generations'
/** The over-limit output is a sparse file; the daemon writes a temporary copy of it before refusing it. */
const DISK_NEEDED_FOR_OVER_LIMIT = 2_200_000_000

async function stubWorld(t: TestContext): Promise<{ stub: ComfyStub; daemon: MediaDaemon; client: ApiClient }> {
  const stub = await new ComfyStub().start()
  const daemon = await bootMediaDaemon({ comfyui: { url: stub.url } })
  t.after(async () => {
    await daemon.stop()
    await stub.stop()
  })
  return { stub, daemon, client: ApiClient.loopback(daemon.origin) }
}

test('MGAP-C-032.1 a job that ends backend_failed answers 502 server_error backend_failed with the parent reason holding ComfyUI text', async (t) => {
  const { stub, daemon, client } = await stubWorld(t)
  stub.next({ error: 'KSampler: CUDA out of memory' })
  const failed = await client.json('POST', GENERATIONS, { prompt: 'fails' }).answer
  const error = errorOf(failed)
  assert.deepEqual({ status: failed.status, type: error.type, code: error.code }, { status: 502, type: 'server_error', code: 'backend_failed' }, failed.text.slice(0, 300))
  assert.ok(String(error.message).includes('KSampler: CUDA out of memory'), `the message holds ComfyUI's text: ${error.message}`)
  const jobs = (await daemon.client.list()).body.items
  assert.deepEqual(jobs, [], 'no media item was kept')
})

test("MGAP-C-032.2 a job cancelled from the owner's status view answers its open image request 409 cancelled", async (t) => {
  const { stub, daemon, client } = await stubWorld(t)
  stub.next({ holdBeforeStep: 0 })
  const request = client.json('POST', GENERATIONS, { prompt: 'cancel me' })
  await until(async () => (await queueSnapshot({ daemon })).jobs.length === 1 || request.isAnswered(), 'the image request made its job')
  assert.equal(request.isAnswered(), false, `the request was answered before its job ended: ${request.isAnswered() ? (await request.answer).text : ''}`)
  const jobId = (await queueSnapshot({ daemon })).jobs[0].id
  const cancelled = await daemon.client.cancel(jobId)
  assert.ok(cancelled.status < 300, `the owner's cancel answered ${cancelled.status}`)
  const answer = await request.answer
  const error = errorOf(answer)
  assert.deepEqual({ status: answer.status, code: error.code, type: error.type }, { status: 409, code: 'cancelled', type: 'invalid_request_error' }, answer.text.slice(0, 300))
  assert.equal(error.message, filled('mgap.error.cancelled'))
})

test('MGAP-C-032.3 a job that ends output_too_large answers 502 output_too_large', async (t) => {
  const { stub, daemon, client } = await stubWorld(t)
  const free = freeDiskBytes(daemon.dataDir)
  assert.ok(free >= DISK_NEEDED_FOR_OVER_LIMIT, `the over-limit run needs ${DISK_NEEDED_FOR_OVER_LIMIT} free bytes; ${free} are free`)
  const { overLimit } = writeSizeLimitFiles(tmpDir('mgap-size-limit-'))
  stub.next({ outputs: [{ filename: 'ComfyUI_00001_.png', declaredType: 'image/png', path: overLimit }] })
  const tooLarge = await client.json('POST', GENERATIONS, { prompt: 'too big' }).answer
  const error = errorOf(tooLarge)
  assert.deepEqual({ status: tooLarge.status, type: error.type, code: error.code }, { status: 502, type: 'server_error', code: 'output_too_large' }, tooLarge.text.slice(0, 300))
  assert.equal(error.message, filled('mgen.error.output_too_large'), 'the parent reason')
})
