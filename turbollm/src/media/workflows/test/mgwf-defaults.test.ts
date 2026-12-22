// The shipped default workflows on the daemon: one per mode at the manifest's version (MGWF-C-001), versioned with
// the app and leaving the user's choices alone on an update (MGWF-C-002), read-only (MGWF-C-003.2), and the previous
// version kept as fallback until the new one's models are verified (MGWF-C-005). Checks.md flow:mgwf-fresh-install-rows,
// -update-same-models, -update-keeps-choices, -update-new-model, contract:mgwf-defaults-read-only,
// flow:mgwf-fallback-previous-version, -skipped-version, -survives-restart; an app update is a reboot on the same data
// folder with another fixtures manifest (the manifest seam).
import assert from 'node:assert/strict'
import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { crashImageOf } from '../../test/test-support/progress-restart'
import {
  capabilitiesChange,
  importGraph,
  nodeTypes,
  readCapabilities,
  rebootFor,
  runTextToImage,
  samplerSteps,
  worldFor,
} from './test-support/dr-world-steps'
import { fixtureManifest, manifestEntry, mgwfFixtureBytes, MODES } from './test-support/mgwf-spec'
import { ModelHost } from './test-support/model-host'
import { refusalCode, type WorkflowCapabilitiesAnswer, workflowIn } from './test-support/workflow-client'
import { manifestModels, modelNamed, type WorkflowWorld } from './test-support/workflow-world'

const T2I = 'default.text_to_image'
const LORA = modelNamed('mgwf_detail_lora.safetensors')
const V1 = fixtureManifest('manifest-v1.json')

/** A world that ran on manifest-v1 (version 1 in effect, read once) and was updated to `manifest`, LoRA absent. */
async function updatedFromV1(t: TestContext, manifest: string): Promise<WorkflowWorld> {
  const v1 = await worldFor(t, { manifest: 'manifest-v1.json' })
  assert.equal(v1.install.has(LORA), false, 'precondition: the LoRA is absent')
  assert.equal(workflowIn(await readCapabilities(v1, 'version 1 in effect'), 'text_to_image', T2I).readiness.state, 'ready', 'precondition: version 1 reads ready')
  return rebootFor(t, v1, { manifest })
}

function versionsOf(read: WorkflowCapabilitiesAnswer): Record<string, number> {
  return Object.fromEntries(MODES.map((mode) => [mode, workflowIn(read, mode, `default.${mode}`).version]))
}

function waitingOf(read: WorkflowCapabilitiesAnswer): { version: number; waiting: { version: number; state: string } | null } {
  const t2i = workflowIn(read, 'text_to_image', T2I)
  return { version: t2i.version, waiting: t2i.waiting && { version: t2i.waiting.version, state: t2i.waiting.readiness.state } }
}

test('MGWF-C-001.1 on a fresh install the read has exactly four modes, each with its manifest default active, kind default, listed first', async (t) => {
  const w = await worldFor(t, { manifest: 'manifest-v1.json' })
  const read = await readCapabilities(w, 'MGWF-C-001.1')
  assert.deepEqual(Object.keys(read.modes).sort(), [...MODES].sort(), 'one row per mode, four rows')
  for (const mode of MODES) {
    const entry = manifestEntry(V1, mode)
    const row = read.modes[mode]
    assert.equal(row.active, entry.id, `${mode}: the manifest default is active`)
    assert.deepEqual(
      { id: row.workflows[0]?.id, kind: row.workflows[0]?.kind, name: row.workflows[0]?.name },
      { id: entry.id, kind: 'default', name: entry.name },
      `${mode}: the default comes first, marked default, with the manifest's name`,
    )
    assert.equal(row.workflows.filter((wf) => wf.kind === 'default').length, 1, `${mode}: exactly one default`)
  }
})

test('MGWF-C-001.2 each default reads the version its shipped manifest records: 1 on manifest-v1, text to image 2 on a fresh manifest-v2-same-models', async (t) => {
  const v1 = await worldFor(t, { manifest: 'manifest-v1.json' })
  assert.deepEqual(versionsOf(await readCapabilities(v1, 'manifest-v1')), { text_to_image: 1, text_to_video: 1, image_to_image: 1, image_to_video: 1 })
  const v2 = await worldFor(t, { manifest: 'manifest-v2-same-models.json' })
  const read = await readCapabilities(v2, 'manifest-v2-same-models')
  assert.deepEqual(versionsOf(read), { text_to_image: 2, text_to_video: 1, image_to_image: 1, image_to_video: 1 }, 'the read follows the manifest, not a constant')
  assert.equal(workflowIn(read, 'text_to_image', T2I).waiting, null, 'a fresh install has nothing waiting')
})

test('MGWF-C-002.1 after an update raising text to image to version 2 with the same models, a new job records version 2 and runs steps 30; the earlier job keeps version 1', async (t) => {
  const v1 = await worldFor(t, { manifest: 'manifest-v1.json' })
  const before = await runTextToImage(v1, v1.subscribe())
  assert.deepEqual(before.record.workflow, { id: T2I, name: manifestEntry(V1, 'text_to_image').name, version: '1' }, 'the job on version 1')
  assert.equal(samplerSteps(before.graph), 25, 'version 1 graph: steps 25')

  const w = await rebootFor(t, v1, { manifest: 'manifest-v2-same-models.json' })
  const read = await readCapabilities(w, 'after the update')
  assert.deepEqual(versionsOf(read), { text_to_image: 2, text_to_video: 1, image_to_image: 1, image_to_video: 1 }, 'text to image shows 2, the others 1')
  assert.equal(workflowIn(read, 'text_to_image', T2I).readiness.state, 'ready', 'version 2 reads ready')
  const after = await runTextToImage(w, w.subscribe())
  assert.equal(after.record.workflow?.version, '2', 'the new job records version 2')
  assert.equal(samplerSteps(after.graph), 30, 'comfy-stub received the version 2 graph (steps 30, not 25)')
  const earlier = await w.client.status(before.id)
  assert.equal(earlier.body.record?.workflow?.version, '1', 'the job done before the update still records version 1')
})

test('MGWF-C-002.2 an imported workflow active before an update stays active with the same ID, version and mapping, and the default shows version 2 waiting', async (t) => {
  const v1 = await worldFor(t, { manifest: 'manifest-v1.json' })
  const twoSamplers = await importGraph(v1, 't2i-two-samplers.json', { mode: 'text_to_image', name: 'Two samplers', ranges: { steps: { min: 10, max: 40 } } })
  const myVideo = await importGraph(v1, 't2v-basic.json', { mode: 'text_to_video', name: 'My video' })
  assert.ok((await v1.workflows.chooseActive('text_to_image', twoSamplers)).status < 300, 'choosing "Two samplers" is accepted')
  const before = await readCapabilities(v1, 'before the update')
  const mappingBefore = await v1.workflows.editable(twoSamplers)
  assert.equal(mappingBefore.status, 200, `the edit read answered ${mappingBefore.status}`)

  const w = await rebootFor(t, v1, { manifest: 'manifest-v2-new-model.json' })
  const after = await readCapabilities(w, 'after the update')
  assert.equal(after.modes.text_to_image.active, twoSamplers, 'text to image: "Two samplers" is still active')
  assert.deepEqual(workflowIn(after, 'text_to_image', twoSamplers), workflowIn(before, 'text_to_image', twoSamplers), 'same ID, name, version, fields and presets')
  assert.deepEqual((await w.workflows.editable(twoSamplers)).body.mapping, mappingBefore.body.mapping, 'same mapping')
  assert.equal(after.modes.text_to_video.active, before.modes.text_to_video.active, 'the text to video active choice is unchanged')
  assert.ok(after.modes.text_to_video.workflows.some((wf) => wf.id === myVideo), 'the imported text to video workflow is still listed')
  assert.deepEqual(waitingOf(after), { version: 1, waiting: { version: 2, state: 'models_missing' } }, 'control: the default took the update (version 2 waiting)')

  const job = await runTextToImage(w, w.subscribe(), 'fox')
  assert.deepEqual(job.record.workflow, { id: twoSamplers, name: 'Two samplers', version: '1' }, 'the job runs "Two samplers"')
  assert.equal(job.graph['6']?.inputs.text, 'fox', 'the prompt is in node 6')
  assert.equal(job.graph['10']?.inputs.noise_seed, job.graph['11']?.inputs.noise_seed, 'one seed in nodes 10 and 11')
})

test('MGWF-C-002.3 after an update whose text to image default needs a new file, its new version reads models_missing listing exactly the LoRA; a fresh install on that manifest has no fallback', async (t) => {
  const w = await updatedFromV1(t, 'manifest-v2-new-model.json')
  const waiting = workflowIn(await readCapabilities(w, 'MGWF-C-002.3'), 'text_to_image', T2I).waiting
  assert.deepEqual(
    waiting && { version: waiting.version, state: waiting.readiness.state, missing: waiting.readiness.missingModels },
    { version: 2, state: 'models_missing', missing: [{ name: LORA.name, folderKind: 'loras' }] },
    'version 2 lists the LoRA in loras and no other file',
  )
  const withoutLora = manifestModels(fixtureManifest('manifest-v2-new-model.json'))
    .map((model) => model.name)
    .filter((name) => name !== LORA.name)
  const fresh = await worldFor(t, { manifest: 'manifest-v2-new-model.json', models: withoutLora })
  const t2i = workflowIn(await readCapabilities(fresh, 'fresh install on manifest-v2-new-model'), 'text_to_image', T2I)
  assert.deepEqual({ version: t2i.version, state: t2i.readiness.state, waiting: t2i.waiting }, { version: 2, state: 'models_missing', waiting: null }, 'vector ve-001: no fallback')
})

test('MGWF-C-005.2 after such an update the text to image row reads the previous version in use and the new version waiting; the other modes have nothing waiting', async (t) => {
  const w = await updatedFromV1(t, 'manifest-v2-new-model.json')
  const read = await readCapabilities(w, 'MGWF-C-005.2')
  assert.deepEqual(waitingOf(read), { version: 1, waiting: { version: 2, state: 'models_missing' } }, 'previous 1 in use, new 2 waiting')
  assert.equal(workflowIn(read, 'text_to_image', T2I).readiness.state, 'ready', 'the version in use reads ready')
  for (const mode of MODES.filter((m) => m !== 'text_to_image')) assert.equal(workflowIn(read, mode, `default.${mode}`).waiting, null, `${mode}: nothing waiting`)
})

test('MGWF-C-003.2 delete, edit and replace on a default are refused, and every default reads the same before, after and after a restart', async (t) => {
  const w = await worldFor(t, { manifest: 'manifest-v1.json' })
  const before = await readCapabilities(w, 'before')
  const refusals = {
    delete: await w.workflows.delete(T2I),
    edit: await w.workflows.edit(T2I, { name: 'Renamed', mapping: { steps: [] } }),
    replace: await w.workflows.replaceFile('default.text_to_video', mgwfFixtureBytes('graphs/t2v-basic.json'), 't2v-basic.json'),
  }
  for (const [call, answer] of Object.entries(refusals)) {
    assert.ok(answer.status >= 400 && answer.status !== 404, `${call} on a default is refused (not "no such route"): ${answer.status} ${JSON.stringify(answer.body)}`)
    assert.notEqual(refusalCode(answer), null, `${call}: a refusal body`)
  }
  assert.deepEqual(await readCapabilities(w, 'after'), before, 'nothing changed')
  const job = await runTextToImage(w, w.subscribe())
  assert.deepEqual(nodeTypes(job.graph), nodeTypes(manifestEntry(V1, 'text_to_image').graph), 'the next job runs the manifest graph')
  assert.equal(samplerSteps(job.graph), 25, 'with the manifest steps')
  const restarted = await rebootFor(t, w)
  assert.deepEqual((await readCapabilities(restarted, 'after a restart')).modes, before.modes, 'nothing was persisted')
})

test('MGWF-C-005.1 MGWF-C-005.3 the fallback runs version 1 without the LoraLoader; once the LoRA is verified the next job records version 2 with it, with no restart', async (t) => {
  const modelHost = await new ModelHost().start()
  t.after(() => modelHost.stop())
  const w = await updatedFromV1(t, 'manifest-v2-new-model.json')
  const events = w.subscribe()

  const fallback = await runTextToImage(w, events)
  assert.deepEqual(fallback.record.workflow, { id: T2I, name: manifestEntry(V1, 'text_to_image').name, version: '1' }, 'accepted on version 1')
  assert.ok(!nodeTypes(fallback.graph).includes('LoraLoader'), 'comfy-stub received the version 1 graph (no LoraLoader)')

  modelHost.throttle(LORA.name, 256 * 1024)
  const offer = await w.workflows.downloadOffer('text_to_image')
  assert.equal(offer.status, 200, `the offer answered ${offer.status} ${JSON.stringify(offer.body)}`)
  const accepted = await w.workflows.downloadAccept('text_to_image', offer.body.key)
  assert.ok(accepted.status < 300, `the accept answered ${accepted.status} ${JSON.stringify(accepted.body)}`)
  const during = await runTextToImage(w, events, 'fox during the download')
  assert.ok(!w.install.has(LORA), 'precondition: the LoRA was still downloading')
  assert.equal(during.record.workflow?.version, '1', 'a job submitted while the download runs records version 1')
  modelHost.throttle(LORA.name, 1024 ** 3)

  const change = await capabilitiesChange(events, 'version_in_effect', (read) => waitingOf(read).version === 2, 'the version in effect change to 2', 60_000)
  assert.deepEqual(waitingOf(change), { version: 2, waiting: null }, 'version 2 in effect, pushed without any read')
  const updated = await runTextToImage(w, events)
  assert.equal(updated.record.workflow?.version, '2', 'the next job records version 2')
  assert.ok(nodeTypes(updated.graph).includes('LoraLoader'), 'its graph contains the LoraLoader')
  const starts = events.named('mgen.availability').filter((e) => e.data.state === 'starting')
  assert.deepEqual(starts, [], 'ComfyUI was not started again')
  assert.ok(modelHost.requestsFor(LORA.name).length >= 1, 'the LoRA came from the model host')
})

test('MGWF-C-005.4 after an update that skips version 2, the fallback is version 1 (steps 25, no LoraLoader); with version 2 in effect before, it is version 2', async (t) => {
  const w = await updatedFromV1(t, 'manifest-v3-new-model.json')
  assert.deepEqual(waitingOf(await readCapabilities(w, 'v1 to v3')), { version: 1, waiting: { version: 3, state: 'models_missing' } }, 'previous 1, new 3')
  const job = await runTextToImage(w, w.subscribe())
  assert.equal(job.record.workflow?.version, '1', 'the job records version 1')
  assert.deepEqual({ steps: samplerSteps(job.graph), lora: nodeTypes(job.graph).includes('LoraLoader') }, { steps: 25, lora: false }, 'the version 1 graph')

  const v2 = await updatedFromV1(t, 'manifest-v2-same-models.json')
  assert.equal(workflowIn(await readCapabilities(v2, 'version 2 in effect'), 'text_to_image', T2I).version, 2, 'precondition: version 2 in effect')
  const v3 = await rebootFor(t, v2, { manifest: 'manifest-v3-new-model.json' })
  const negative = await runTextToImage(v3, v3.subscribe())
  assert.equal(negative.record.workflow?.version, '2', 'negative: from version 2 the fallback is version 2')
  assert.equal(samplerSteps(negative.graph), 30, 'running version 2’s steps 30')
})

test('MGWF-C-005.5 the kept version 1 survives a clean restart and a crash, still in effect with version 2 waiting, with no partial copy beside it', async (t) => {
  const updated = await updatedFromV1(t, 'manifest-v2-new-model.json')
  const restarted = await rebootFor(t, updated)
  const job = await runTextToImage(restarted, restarted.subscribe())
  assert.equal(job.record.workflow?.version, '1', 'after a clean restart the job records version 1')
  assert.ok(!nodeTypes(job.graph).includes('LoraLoader'), 'and runs the version 1 graph')

  const dataDir = restarted.daemon.dataDir
  const image = crashImageOf(dataDir)
  await restarted.stop()
  for (const entry of readdirSync(dataDir)) rmSync(join(dataDir, entry), { recursive: true, force: true })
  cpSync(image, dataDir, { recursive: true })
  await restarted.stub.start()
  const afterCrash = await rebootFor(t, restarted)
  const read = await readCapabilities(afterCrash, 'after the crash')
  assert.deepEqual(waitingOf(read), { version: 1, waiting: { version: 2, state: 'models_missing' } }, 'version 1 in effect, version 2 waiting')
  const keptFolder = join(dataDir, 'media', 'workflows', 'defaults')
  assert.ok(existsSync(join(keptFolder, 'text_to_image.json')), 'the kept copy is in the daemon’s private storage')
  const leftovers = readdirSync(keptFolder).filter((name) => !MODES.some((mode) => name === `${mode}.json`))
  assert.deepEqual(leftovers, [], 'no partially written copy beside it')
})
