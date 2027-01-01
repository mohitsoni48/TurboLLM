// contract:mgap-access and contract:mgap-link-facade (checks.md): the media endpoints use the existing credentials, and a
// remote-access credential needs `media:generate` for every media path, ahead of the general /v1 mapping to
// `models:use` (MGAP-C-070.1 to .6, MGAP-C-108; vectors mgap_route rt-001 to rt-007 and rt-018, mgap_error_map em-009,
// em-010). Remote credentials arrive on the remote-access ingress (store-access.ts IngressCaller); the Turbo Link token
// is minted with the full preset, which holds `media:generate`.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=120000 src/media/api/test/gateway-access.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { TestContext } from 'node:test'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { LINK_PRESETS } from '../../../link/capabilities'
import { startedWithCtx } from '../../test/test-support/gpu-stand-in'
import { until } from '../../test/test-support/forward-wait'
import { enableTurboLink, type IngressCaller, mintLinkToken } from '../../test/test-support/store-access'
import { loadApiVectors } from './test-support/gateway-spec'
import { chatBody, HeldRig } from './test-support/held-rig'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const VIDEO = readFileSync(fileURLToPath(new URL('../../../../../specs/media-generation/api/validation/fixtures/video-with-metadata.mp4', import.meta.url)))

interface RouteCase {
  method: string
  path: string
  server: string
}

const mediaRoutes = loadApiVectors<RouteCase, { answer: string }>('mgap_route').cases.filter(
  (c) => c.input.server === 'daemon' && c.expect.answer.includes('.') && !c.input.path.endsWith('/'),
)

async function accessDaemon(t: TestContext, criterion: string): Promise<HeldRig> {
  const rig = await HeldRig.boot(t, { criterion, gate: false, configure: enableTurboLink })
  await rig.loadModel(rig.models.M)
  return rig
}

async function answer(caller: IngressCaller, method: string, path: string, body?: unknown, withKey = true): Promise<{ status: number; body: Record<string, unknown>; bytes: Buffer }> {
  const init = body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
  const res = withKey ? await caller.response(method, path, { ...init, signal: AbortSignal.timeout(60_000) }) : await caller.responseWithoutCredential(method, path, init)
  const bytes = Buffer.from(await res.arrayBuffer())
  let parsed: Record<string, unknown> = {}
  if ((res.headers.get('content-type') ?? '').includes('json')) parsed = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
  return { status: res.status, body: parsed, bytes }
}

async function jobCount(rig: HeldRig): Promise<number> {
  return (await rig.daemon.client.queue()).body.jobs.length + (await rig.daemon.client.list()).body.items.length
}

test('MGAP-C-070.1 a request from another machine with no key answers 401 on every media route, and no job is created', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await accessDaemon(t, 'MGAP-C-070.1')
  const nokey = rig.remoteCaller([])
  for (const route of mediaRoutes) {
    const { method, path } = route.input
    const res = await answer(nokey, method, path, method === 'POST' ? { prompt: 'x' } : undefined, false)
    assert.equal(res.status, 401, `MGAP-C-070.1 ${route.id} ${method} ${path}: ${JSON.stringify(res.body)}`)
    assert.equal((res.body.error as { code?: string } | undefined)?.code, 'unauthorized', `MGAP-C-070.1 ${route.id}: the existing body`)
  }
  assert.equal(await jobCount(rig), 0, 'MGAP-C-070.1: no job is created')
  assert.equal(rig.backend.accepted.length, 0, 'MGAP-C-070.1: test-backend received nothing')
})

test('MGAP-C-070.2 a remote credential holding only models:use is refused POST /v1/images/generations with 403 naming media:generate, and no job is created', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await accessDaemon(t, 'MGAP-C-070.2')
  const u = rig.remoteCaller(['models:use'])
  const res = await answer(u, 'POST', '/v1/images/generations', { prompt: 'fox' })

  assert.equal(res.status, 403, `MGAP-C-070.2: ${JSON.stringify(res.body)}`)
  const error = res.body.error as { code?: string; capability?: string; message?: string } | undefined
  assert.deepEqual([error?.code, error?.capability], ['forbidden', 'media:generate'], `MGAP-C-070.2: the existing 403 body naming media:generate: ${JSON.stringify(res.body)}`)
  assert.equal(await jobCount(rig), 0, 'MGAP-C-070.2: no job is created')
  assert.equal(rig.engine.requests().filter((r) => r.path.startsWith('/v1/images')).length, 0, 'MGAP-C-070.2: nothing reached the engine')
  for (const route of mediaRoutes) {
    const { method, path } = route.input
    const other = await answer(u, method, path, method === 'POST' ? { prompt: 'x' } : undefined)
    assert.equal(other.status, 403, `MGAP-C-070.2 ${route.id} ${method} ${path} as models:use only: ${JSON.stringify(other.body)}`)
  }
})

test('MGAP-C-070.4 a remote credential without media:generate is refused GET /v1/videos/{id}/content with 403', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await accessDaemon(t, 'MGAP-C-070.4')
  rig.backend.next({ outputs: [{ name: 'clip.mp4', declaredType: 'video/mp4', bytes: VIDEO }] })
  const owner = rig.v1('/v1/videos', { prompt: 'waves' })
  await owner.done
  const id = String(owner.json().id)
  const u = rig.remoteCaller(['models:use'])
  const res = await answer(u, 'GET', `/v1/videos/${id}/content`)

  assert.equal(res.status, 403, `MGAP-C-070.4: ${JSON.stringify(res.body)}`)
  assert.equal((res.body.error as { capability?: string } | undefined)?.capability, 'media:generate', 'MGAP-C-070.4: names media:generate')
})

test('MGAP-C-070.3 MGAP-C-070.5 a remote credential holding only media:generate creates, retrieves, downloads and deletes a video, and its image request swaps M out and M is loaded again with its options', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await HeldRig.boot(t, { criterion: 'MGAP-C-070.3', gate: false, configure: enableTurboLink, modelProfile: { ctx: 12_288 } })
  await rig.loadModel(rig.models.M)
  const firstStart = rig.starts().at(-1)
  assert.ok(firstStart && startedWithCtx(firstStart, 12_288), 'precondition: M was loaded with its own options')
  const g = rig.remoteCaller(['media:generate'])

  rig.backend.next({ outputs: [{ name: 'clip.mp4', declaredType: 'video/mp4', bytes: VIDEO }] })
  const created = await answer(g, 'POST', '/v1/videos', { prompt: 'waves' })
  assert.equal(created.status, 200, `MGAP-C-070.3 create: ${JSON.stringify(created.body)}`)
  const id = String(created.body.id)
  const completed = await until(async () => {
    const read = await answer(g, 'GET', `/v1/videos/${id}`)
    assert.equal(read.status, 200, `MGAP-C-070.3 retrieve: ${JSON.stringify(read.body)}`)
    return read.body.status === 'completed' ? read : undefined
  }, 'MGAP-C-070.3: the video completes', 60_000)
  assert.equal(completed.body.id, id, 'MGAP-C-070.3: retrieve answers the Video object')
  const content = await answer(g, 'GET', `/v1/videos/${id}/content`)
  assert.equal(content.status, 200, 'MGAP-C-070.3: content download')
  assert.ok(content.bytes.equals(VIDEO), 'MGAP-C-070.3: the stored video bytes')
  const deleted = await answer(g, 'DELETE', `/v1/videos/${id}`)
  assert.equal(deleted.status, 200, `MGAP-C-070.3 delete: ${JSON.stringify(deleted.body)}`)

  await rig.waitLoaded(rig.models.M)
  const startsBefore = rig.starts().length
  const unloadsSeen = rig.log.events.length
  const image = await answer(g, 'POST', '/v1/images/generations', { prompt: 'fox' })
  assert.equal(image.status, 200, `MGAP-C-070.3 image request: ${JSON.stringify(image.body).slice(0, 300)}`)
  await rig.waitLoaded(rig.models.M)
  const reload = rig.starts().slice(startsBefore)
  assert.equal(reload.length, 1, `MGAP-C-070.5: M was swapped out and loaded again once: ${reload.map((s) => s.model).join(', ')}`)
  assert.equal(reload[0].model, rig.models.M.name, 'MGAP-C-070.5: the reload is of M')
  assert.ok(startedWithCtx(reload[0], 12_288), 'MGAP-C-070.5: M is loaded again with its options')
  assert.ok(rig.log.events.slice(unloadsSeen).some((e) => e.event === 'mgen.queue' && e.data.phase === 'running'), 'MGAP-C-070.5: the image request ran the swap')
})

test('MGAP-C-070.6 a Turbo Link token cannot reach any media endpoint through the façade: /api/link/v1 media paths answer 404 and create no job', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await accessDaemon(t, 'MGAP-C-070.6')
  const { token } = await mintLinkToken(rig.daemon.origin, 'L', LINK_PRESETS.full, 'full')
  const headers = { Authorization: `Bearer ${token}` }
  for (const path of ['/api/link/v1/images/generations', '/api/link/v1/images/edits', '/api/link/v1/videos']) {
    const request = rig.call('POST', path, { prompt: 'fox' }, headers)
    await request.done
    assert.equal(request.status, 404, `MGAP-C-070.6 ${path}: ${request.describe()}`)
  }
  assert.equal(await jobCount(rig), 0, 'MGAP-C-070.6: no job is created')
  assert.equal(rig.backend.accepted.length, 0, 'MGAP-C-070.6: test-backend received nothing')
  const control = rig.call('POST', '/api/link/v1/chat/completions', chatBody(rig.models.M.name, 'facade-control'), headers)
  await control.done
  assert.equal(control.status, 200, `MGAP-C-070.6 control: the façade's chat completions answer as today: ${control.describe()}`)
})
