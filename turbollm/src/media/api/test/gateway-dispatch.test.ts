// contract:mgap-dispatch and contract:mgap-not-configured (checks.md): the single /v1 dispatcher answers the media
// endpoints itself in every state, ahead of the pass-through to the chat engine, with 405 for a known path and another
// method and 404 for anything else under /v1/videos/ (MGAP-C-001.1 to .4, MGAP-C-101; vectors mgap_route rt-001 to
// rt-017, mgap_error_map em-021). The chat engine is the engine probe, which also serves /v1/images/generations, so a
// request passed through would be answered (and recorded) there.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=120000 src/media/api/test/gateway-dispatch.test.ts
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { test } from 'node:test'
import { apiStrings, fill, loadApiVectors } from './test-support/gateway-spec'
import { HeldRig } from './test-support/held-rig'
import type { WireRequest } from './test-support/held-wire-client'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const STRINGS = apiStrings()

/** The api-daemon of the method: M loaded on the engine probe, test-backend ready. */
async function dispatchDaemon(t: TestContext, criterion: string, backend: 'test' | 'comfyui' = 'test'): Promise<HeldRig> {
  const rig = await HeldRig.boot(t, { criterion, gate: false, backend })
  await rig.loadModel(rig.models.M)
  return rig
}

/** The IDs of the jobs in the parent queue snapshot and its job list, for "no job is created". */
async function jobIds(rig: HeldRig): Promise<string[]> {
  const snapshot = await rig.daemon.client.queue()
  assert.equal(snapshot.status, 200, `queue snapshot answered ${snapshot.status}`)
  return snapshot.body.jobs.map((j) => j.id).sort()
}

function mediaRequestsAtEngine(rig: HeldRig): string[] {
  return rig.engine
    .requests()
    .filter((r) => r.path.startsWith('/v1/images') || r.path.startsWith('/v1/videos'))
    .map((r) => `${r.method} ${r.path}`)
}

function errorOf(request: WireRequest): { code?: string; message?: string; type?: string } {
  const body = JSON.parse(request.text || '{}') as { error?: { code?: string; message?: string; type?: string } }
  return body.error ?? {}
}

test('MGAP-C-001.1 with a chat model loaded whose engine also serves an image path, POST /v1/images/generations creates a parent job and the engine receives no request', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await dispatchDaemon(t, 'MGAP-C-001.1')
  rig.backend.next({ holdBeforeStep: 0 })
  const gen = rig.v1('/v1/images/generations', { prompt: 'a red fox' })
  const accepted = rig.backend.waitForAccepted(1).then(() => 'accepted' as const)
  const first = await Promise.race([accepted, gen.done.then(() => 'answered' as const)])
  assert.equal(first, 'accepted', `MGAP-C-001.1: answered before any job was created: ${gen.describe()}`)
  const snapshot = await rig.daemon.client.queue()

  assert.equal(snapshot.body.jobs.length, 1, 'MGAP-C-001.1: the queue holds one job')
  assert.equal(snapshot.body.jobs[0].record.mode, 'text_to_image', 'MGAP-C-001.1: of mode text to image')
  assert.equal(snapshot.body.jobs[0].record.origin.kind, 'api', 'MGAP-C-001.1: of origin kind api')
  rig.backend.release(rig.backend.accepted[0].job.id)
  await gen.done
  assert.deepEqual(mediaRequestsAtEngine(rig), [], 'MGAP-C-001.1: the engine received no request at any time')
})

test('MGAP-C-001.3 GET /v1/images/generations answers 405 with code method_not_allowed and the string naming the path and method', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await dispatchDaemon(t, 'MGAP-C-001.3')
  const wrongMethod = rig.call('GET', '/v1/images/generations')
  await wrongMethod.done

  assert.equal(wrongMethod.status, 405, `MGAP-C-001.3: ${wrongMethod.describe()}`)
  const error = errorOf(wrongMethod)
  assert.equal(error.code, 'method_not_allowed', 'MGAP-C-001.3: code')
  assert.equal(error.message, fill(STRINGS['mgap.error.method_not_allowed'], { path: '/v1/images/generations', method: 'GET' }), 'MGAP-C-001.3: message')
  assert.deepEqual(mediaRequestsAtEngine(rig), [], 'MGAP-C-001.3: the engine received nothing')
})

test('MGAP-C-001.4 POST /v1/videos/{id}/remix answers 404 with code not_found and creates no job', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await dispatchDaemon(t, 'MGAP-C-001.4')
  const before = await jobIds(rig)
  const remix = rig.v1('/v1/videos/job_9a01/remix', { prompt: 'again' })
  await remix.done

  assert.equal(remix.status, 404, `MGAP-C-001.4: ${remix.describe()}`)
  assert.equal(errorOf(remix).code, 'not_found', 'MGAP-C-001.4: code')
  assert.deepEqual(await jobIds(rig), before, 'MGAP-C-001.4: the queue is unchanged')
  assert.equal(rig.backend.accepted.length, 0, 'MGAP-C-001.4: test-backend received no submission')
  assert.deepEqual(mediaRequestsAtEngine(rig), [], 'MGAP-C-001.4: the engine received nothing')
})

interface RouteCase {
  method: string
  path: string
  server: string
}

const routes = loadApiVectors<RouteCase, { answer: string }>('mgap_route')

test('MGAP-C-001.1 MGAP-C-001.3 MGAP-C-001.4 every daemon case of mgap_route answers on the daemon as its vector, and no media path reaches the engine', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await dispatchDaemon(t, 'contract:mgap-dispatch route cases')
  for (const entry of routes.cases.filter((c) => c.input.server === 'daemon')) {
    const { method, path } = entry.input
    const what = `${entry.id} ${method} ${path}`
    const enginePathsBefore = rig.engine.requests().length
    const request = rig.call(method, path, method === 'GET' || method === 'DELETE' ? undefined : { prompt: 'x' })
    await request.done
    const reachedEngine = rig.engine.requests().slice(enginePathsBefore)

    if (entry.expect.answer === 'not_media') {
      assert.equal(reachedEngine.filter((r) => r.path === path).length, 1, `${what}: left to the existing branch, which reaches the engine: ${request.describe()}`)
      continue
    }
    const mediaAtEngine = reachedEngine.filter((r) => r.path.startsWith('/v1/images') || r.path.startsWith('/v1/videos'))
    assert.deepEqual(mediaAtEngine, [], `${what}: answered by TurboLLM, never the engine: ${request.describe()}`)
    if (entry.expect.answer === '405') {
      assert.deepEqual([request.status, errorOf(request).code], [405, 'method_not_allowed'], `${what}: ${request.describe()}`)
    } else if (entry.expect.answer === '404') {
      assert.deepEqual([request.status, errorOf(request).code], [404, 'not_found'], `${what}: ${request.describe()}`)
    } else {
      // An ID path of an unknown video is served by its endpoint, which answers that this video does not exist.
      const videoId = /^\/v1\/videos\/([^/]+)/.exec(path)?.[1]
      if (videoId) {
        assert.equal(request.status, 404, `${what}: served as ${entry.expect.answer}: ${request.describe()}`)
        assert.equal(errorOf(request).message, fill(STRINGS['mgap.error.not_found'], { id: videoId }), `${what}: the endpoint's unknown-video answer`)
      } else {
        assert.ok(request.status !== 404 && request.status !== 405, `${what}: served as ${entry.expect.answer}: ${request.describe()}`)
      }
    }
  }
})

test('MGAP-C-001.2 with no ComfyUI address set, image and video requests answer 503 not_configured with the setup step, and the queue is unchanged', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await dispatchDaemon(t, 'MGAP-C-001.2', 'comfyui')
  const before = await jobIds(rig)
  const answer = rig.v1('/v1/images/generations', { prompt: 'a red fox' })
  const video = rig.v1('/v1/videos', { prompt: 'waves' })
  await Promise.all([answer.done, video.done])

  for (const [name, request] of [['generations', answer], ['videos', video]] as const) {
    assert.equal(request.status, 503, `MGAP-C-001.2 ${name}: ${request.describe()}`)
    const error = errorOf(request)
    assert.deepEqual([error.type, error.code], ['server_error', 'not_configured'], `MGAP-C-001.2 ${name}: ${request.describe()}`)
    const message = error.message ?? ''
    const reason = message.indexOf(STRINGS['mgen.error.not_configured'])
    const setup = message.indexOf(STRINGS['mgen.setup.open_settings'])
    assert.ok(reason >= 0 && setup > reason, `MGAP-C-001.2 ${name}: the reason followed by the setup step: ${message}`)
  }
  assert.deepEqual(await jobIds(rig), before, 'MGAP-C-001.2: the queue is unchanged')
  assert.deepEqual(mediaRequestsAtEngine(rig), [], 'MGAP-C-001.2: the engine received nothing')
})
