// Readiness of every workflow against ComfyUI's node listing (MGWF-C-010, MGWF-C-011, MGWF-C-029.1, MGWF-C-049) and
// the readiness of a backend with no usable listing (SF-26). Checks.md contract:mgwf-readiness-states,
// flow:mgwf-readiness-comfy-stopped, flow:mgwf-recheck-after-manual-copy, flow:mgwf-download-makes-ready,
// flow:mgwf-import-readiness. comfy-stub serves fixtures/object-info.json with loader options read from comfy-install
// at each request and records every listing request (`GET /object_info`), so the counts below are exact.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { ComfyStub } from '../../test/test-support/comfy-stub'
import { ManualClock, textToImage } from '../../test/test-support/media-daemon'
import { TestBackend } from '../../test/test-support/test-backend'
import { capabilitiesChange, importGraph, readCapabilities, readinessById, worldFor } from './test-support/dr-world-steps'
import { fixtureManifest, mgwfFixtureBytes, MODES } from './test-support/mgwf-spec'
import { ModelHost } from './test-support/model-host'
import { type Readiness, type WorkflowCapabilitiesAnswer, workflowIn } from './test-support/workflow-client'
import { manifestModels, modelNamed, type WorkflowWorld } from './test-support/workflow-world'

const T2I = 'default.text_to_image'
const BASE = modelNamed('mgwf_base_xl.safetensors')
const LISTING = '/object_info'
const WATCH_INTERVAL_MS = 5000
const ALL_BUT_BASE = manifestModels(fixtureManifest('manifest-v1.json'))
  .map((m) => m.name)
  .filter((name) => name !== BASE.name)

/** manifest-v1 with every model present, ComfyUI ready, and the custom node and no-output workflows imported. */
async function readinessWorld(t: TestContext): Promise<{ w: WorkflowWorld; customNode: string; noOutput: string }> {
  const w = await worldFor(t, { manifest: 'manifest-v1.json' })
  const customNode = await importGraph(w, 't2i-custom-node.json', { mode: 'text_to_image', name: 'Custom node' })
  const noOutput = await importGraph(w, 't2i-no-output.json', { mode: 'text_to_image', name: 'No output' })
  return { w, customNode, noOutput }
}

function t2iReadiness(read: WorkflowCapabilitiesAnswer, id: string): Readiness {
  return workflowIn(read, 'text_to_image', id).readiness
}

async function recheck(w: WorkflowWorld): Promise<void> {
  const answer = await w.workflows.recheck()
  assert.ok(answer.status < 300, `POST /recheck answered ${answer.status} ${JSON.stringify(answer.body)}`)
}

test('MGWF-C-010.1 a default with its checkpoint removed reads models_missing listing that file with folder kind checkpoints; with it back it reads ready', async (t) => {
  const { w } = await readinessWorld(t)
  assert.equal(t2iReadiness(await readCapabilities(w, 'before'), T2I).state, 'ready', 'vector rd-001: every file present reads ready')
  w.install.remove(BASE)
  await recheck(w)
  const missing = t2iReadiness(await readCapabilities(w, 'file removed'), T2I)
  assert.deepEqual(
    { state: missing.state, models: missing.missingModels, nodes: missing.missingNodes },
    { state: 'models_missing', models: [{ name: BASE.name, folderKind: 'checkpoints' }], nodes: [] },
    'vector rd-002',
  )
  w.install.place(BASE)
  await recheck(w)
  assert.equal(t2iReadiness(await readCapabilities(w, 'file back'), T2I).state, 'ready', 'positive control: ready again')
})

test('MGWF-C-010.2 MGWF-C-010.5 an imported workflow with a custom node reads nodes_missing naming MgwfUltraSharpen, and also lists its checkpoint once that is gone', async (t) => {
  const { w, customNode } = await readinessWorld(t)
  const present = t2iReadiness(await readCapabilities(w, 'before'), customNode)
  assert.deepEqual(
    { state: present.state, nodes: present.missingNodes, models: present.missingModels },
    { state: 'nodes_missing', nodes: ['MgwfUltraSharpen'], models: [] },
    'vector rd-003',
  )
  w.install.remove(BASE)
  await recheck(w)
  const both = t2iReadiness(await readCapabilities(w, 'checkpoint gone'), customNode)
  assert.deepEqual(
    { state: both.state, nodes: both.missingNodes, models: both.missingModels },
    { state: 'nodes_missing', nodes: ['MgwfUltraSharpen'], models: [{ name: BASE.name, folderKind: 'checkpoints' }] },
    'vector rd-006: nodes_missing first, the missing file listed too',
  )
})

test('MGWF-C-010.3 MGWF-C-010.6 an imported workflow with no output node reads invalid with mgwf.import.error.no_output, still invalid (not models_missing) once its checkpoint is gone', async (t) => {
  const { w, noOutput } = await readinessWorld(t)
  const present = t2iReadiness(await readCapabilities(w, 'before'), noOutput)
  assert.deepEqual({ state: present.state, reason: present.reason }, { state: 'invalid', reason: 'mgwf.import.error.no_output' }, 'vector rd-004')
  w.install.remove(BASE)
  await recheck(w)
  const gone = t2iReadiness(await readCapabilities(w, 'checkpoint gone'), noOutput)
  assert.deepEqual({ state: gone.state, reason: gone.reason }, { state: 'invalid', reason: 'mgwf.import.error.no_output' }, 'vector rd-014: invalid before models_missing')
})

test('MGWF-C-010.6 with a node type it uses also gone from ComfyUI, the no-output workflow reads nodes_missing naming KSampler, before invalid', async (t) => {
  const { w, noOutput } = await readinessWorld(t)
  w.install.remove(BASE)
  w.stub.removeNodeTypes(['KSampler'])
  await recheck(w)
  const read = await readCapabilities(w, 'no sampler')
  const noSampler = t2iReadiness(read, noOutput)
  assert.deepEqual({ state: noSampler.state, nodes: noSampler.missingNodes }, { state: 'nodes_missing', nodes: ['KSampler'] }, 'vector rd-015')
  for (const [id, state] of Object.entries(readinessById(read))) assert.equal(typeof state, 'string', `${id}: exactly one readiness value`)
})

/** ComfyUI stopped and not startable (no install, no start command), t2i-basic and t2v-basic imported meanwhile. */
async function stoppedWithTwoImports(t: TestContext, clock?: ManualClock): Promise<{ w: WorkflowWorld; imported: string[] }> {
  const w = await worldFor(t, { manifest: 'manifest-v1.json', comfy: 'stopped', install: 'none', clock })
  const imported = [
    await importGraph(w, 't2i-basic.json', { mode: 'text_to_image', name: 'My image' }),
    await importGraph(w, 't2v-basic.json', { mode: 'text_to_video', name: 'My video' }),
  ]
  return { w, imported }
}

test('MGWF-C-010.4 with ComfyUI stopped every workflow, the four defaults and two imported, reads not_checked', async (t) => {
  const { w, imported } = await stoppedWithTwoImports(t)
  const states = readinessById(await readCapabilities(w, 'ComfyUI stopped'))
  const expected = Object.fromEntries([...MODES.map((mode) => `default.${mode}`), ...imported].map((id) => [id, 'not_checked']))
  assert.deepEqual(states, expected, 'vector rd-005: six workflows, all not_checked')
})

test('MGWF-C-011.1 starting ComfyUI turns every workflow from not_checked to its readiness in one pushed change, from exactly one listing request', async (t) => {
  const clock = new ManualClock()
  const { w, imported } = await stoppedWithTwoImports(t, clock)
  const events = w.subscribe()
  await events.waitFor((e) => e.event === 'mgwf.capabilities' && e.data.change === 'snapshot', 'the capabilities snapshot')
  await w.stub.start()
  clock.advance(WATCH_INTERVAL_MS)
  await events.waitFor((e) => e.event === 'mgen.availability' && e.data.state === 'ready', 'availability ready')
  const ids = [...MODES.map((mode) => `default.${mode}`), ...imported]
  const read = await capabilitiesChange(
    events,
    'readiness',
    (r) => ids.every((id) => readinessById(r)[id] === 'ready'),
    'every workflow ready',
  )
  assert.deepEqual(Object.keys(readinessById(read)).sort(), [...ids].sort(), 'the six workflows')
  clock.advance(WATCH_INTERVAL_MS)
  await readCapabilities(w, 'after the change')
  assert.equal(w.stub.requestsTo(LISTING).length, 1, 'exactly one listing request for the ready transition, shared by all six')
})

test('MGWF-C-011.2 a model file copied by hand changes nothing until recheck; then one more listing request and the default reads ready', async (t) => {
  const w = await worldFor(t, { manifest: 'manifest-v1.json', models: ALL_BUT_BASE })
  assert.equal(t2iReadiness(await readCapabilities(w, 'before'), T2I).state, 'models_missing', 'precondition: the checkpoint is missing')
  const listingsBefore = w.stub.requestsTo(LISTING).length
  w.install.place(BASE)
  assert.equal(t2iReadiness(await readCapabilities(w, 'copied'), T2I).state, 'models_missing', 'nothing polled the folder')
  assert.equal(w.stub.requestsTo(LISTING).length, listingsBefore, 'no listing request before the recheck')
  await recheck(w)
  assert.equal(t2iReadiness(await readCapabilities(w, 'rechecked'), T2I).state, 'ready', 'vector rd-001 after the recheck')
  assert.equal(w.stub.requestsTo(LISTING).length, listingsBefore + 1, 'exactly one more listing request')
})

test('MGWF-C-029.1 when the last file is verified the default turns ready by a pushed change after a fresh listing, with no chat model folder rescan', async (t) => {
  const modelHost = await new ModelHost().start()
  t.after(() => modelHost.stop())
  const w = await worldFor(t, { manifest: 'manifest-v1.json', models: ALL_BUT_BASE })
  const scanner = w.daemon.deps.scanner
  const rescan = scanner.rescan
  let rescans = 0
  scanner.rescan = () => {
    rescans++
    return rescan.call(scanner)
  }
  t.after(() => {
    scanner.rescan = rescan
  })
  const events = w.subscribe()
  await events.waitFor((e) => e.event === 'mgwf.capabilities' && e.data.change === 'snapshot', 'the capabilities snapshot')
  const offer = await w.workflows.downloadOffer('text_to_image')
  assert.equal(offer.status, 200, `the offer answered ${offer.status} ${JSON.stringify(offer.body)}`)
  assert.ok((await w.workflows.downloadAccept('text_to_image', offer.body.key)).status < 300, 'the accept is taken')
  await capabilitiesChange(events, 'readiness', (r) => t2iReadiness(r, T2I).state === 'ready', 'the default turns ready', 60_000)
  const placed = w.install.fileFacts(BASE)
  assert.ok(placed, 'the verified file is in comfy-install')
  assert.ok(w.stub.requestsTo(LISTING).some((r) => r.at >= placed.mtimeMs), 'a listing request after the file was written and verified')
  assert.equal(rescans, 0, 'no chat model folder rescan')
})

test('MGWF-C-049.1 importing a graph with a custom node answers readiness nodes_missing naming MgwfUltraSharpen, from a listing request made during the import', async (t) => {
  const w = await worldFor(t, { manifest: 'manifest-v1.json' })
  const startedAt = Date.now()
  const imported = await w.workflows.importFile(mgwfFixtureBytes('graphs/t2i-custom-node.json'), 't2i-custom-node.json')
  const endedAt = Date.now()
  assert.equal(imported.status, 200, `the import answered ${imported.status} ${JSON.stringify(imported.body)}`)
  assert.deepEqual({ state: imported.body.readiness.state, nodes: imported.body.readiness.missingNodes }, { state: 'nodes_missing', nodes: ['MgwfUltraSharpen'] }, 'vector rd-003 before save')
  const during = w.stub.requestsTo(LISTING).filter((r) => r.at >= startedAt && r.at <= endedAt)
  assert.equal(during.length, 1, 'one listing request during the import')
})

test('MGWF-C-049.2 importing with ComfyUI stopped answers not_checked, saves, and the saved workflow reads not_checked', async (t) => {
  const w = await worldFor(t, { manifest: 'manifest-v1.json', comfy: 'stopped', install: 'none' })
  const imported = await w.workflows.importFile(mgwfFixtureBytes('graphs/t2i-custom-node.json'), 't2i-custom-node.json')
  assert.equal(imported.status, 200, `the import answered ${imported.status} ${JSON.stringify(imported.body)}`)
  assert.equal(imported.body.readiness.state, 'not_checked', 'the mapping step reads not_checked')
  const saved = await w.workflows.saveImport(imported.body.importId, { mode: 'text_to_image', name: 'Custom node', mapping: imported.body.proposals.text_to_image })
  assert.equal(saved.status, 200, `the save answered ${saved.status} ${JSON.stringify(saved.body)}`)
  assert.equal(saved.body.readiness.state, 'not_checked', 'saved as not_checked')
  assert.equal(t2iReadiness(await readCapabilities(w, 'saved'), saved.body.id).state, 'not_checked', 'read as not_checked')
})

test('SF-26 MGWF-C-010 a ComfyUI that answers but serves no node listing leaves every workflow not_checked, and a job is accepted', async (t) => {
  const noListing = await new ComfyStub().start()
  t.after(() => noListing.stop())
  const w = await worldFor(t, { manifest: 'manifest-v1.json', comfyAddress: () => noListing.url })
  const availability = await w.client.availability()
  assert.equal(availability.body.state, 'ready', 'precondition: ComfyUI answers')
  const states = readinessById(await readCapabilities(w, 'no listing'))
  assert.ok(Object.keys(states).length >= MODES.length, 'every default is listed')
  for (const [id, state] of Object.entries(states)) assert.equal(state, 'not_checked', `${id}: not_checked`)
  assert.ok(noListing.requestsTo(LISTING).length >= 1, 'the daemon asked this ComfyUI for its listing')
  const job = await w.client.submit(textToImage('fox'))
  assert.ok(job.status < 300, `the job is accepted: ${job.status} ${JSON.stringify(job.body)}`)
})

test('SF-26 MGWF-C-010 the test backend has no node listing: every workflow reads not_checked and a job is accepted', async (t) => {
  const w = await worldFor(t, { manifest: 'manifest-v1.json', backends: { test: new TestBackend() } })
  const states = readinessById(await readCapabilities(w, 'test backend'))
  assert.deepEqual(Object.values(states), MODES.map(() => 'not_checked'), 'the four defaults read not_checked')
  const job = await w.client.submit(textToImage('fox'))
  assert.ok(job.status < 300, `the job is accepted: ${job.status} ${JSON.stringify(job.body)}`)
})
