// Editing, replacing, deleting and choosing workflows, and which workflow a submission runs: versions, a replaced
// file's missing target, the job fixed at acceptance, the default after a delete, the active choice across a
// restart, a named workflow and a workflow that cannot run (MGWF-C-047, MGWF-C-048, MGWF-C-050, MGWF-C-051,
// MGWF-C-012; checks.md contract:mgwf-edit-versions, flow:mgwf-reimport-missing-target (daemon half),
// contract:mgwf-job-fixed-at-acceptance, flow:mgwf-delete-active (daemon half), contract:mgwf-active-choice,
// flow:mgwf-choose-not-ready (daemon half), contract:mgwf-named-workflow, contract:mgwf-submit-not-ready).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { queueShape, readQueue } from '../../test/test-support/jobs-submissions'
import {
  apiOrigin,
  bootWorld,
  fieldRefusal,
  flaggedProblem,
  graphBytes,
  importSaved,
  inputOf,
  jobRecord,
  problemNamed,
  ranWorkflow,
  readCapabilities,
  rebootWorld,
  submitToStub,
} from './test-support/is-workflow-jobs'
import { fixtureManifest, type Mapping, MODES } from './test-support/mgwf-spec'
import { type WorkflowCapabilitiesAnswer, workflowIn } from './test-support/workflow-client'
import { modelNamed } from './test-support/workflow-world'

const T2I = 'text_to_image' as const
const T2V = 'text_to_video' as const
const T2I_PROPOSAL: Mapping = {
  prompt: [['6', 'text']],
  negative_prompt: [['7', 'text']],
  width: [['5', 'width']],
  height: [['5', 'height']],
  seed: [['3', 'seed']],
  steps: [['3', 'steps']],
}
const DEFAULT_T2I = { id: 'default.text_to_image', name: 'TurboLLM text to image', version: '1' }

/** The fields of `mapping` that have targets: a field listed with no targets and an absent field both mean unmapped. */
function mappedFields(mapping: Mapping): Mapping {
  return Object.fromEntries(Object.entries(mapping).filter(([, targets]) => (targets?.length ?? 0) > 0))
}

function versionOf(read: WorkflowCapabilitiesAnswer, id: string): number {
  return workflowIn(read, T2I, id).version
}

test('MGWF-C-047.1 each saved change raises the version by one, a refused edit keeps version and mapping, jobs record the version then current, and concurrent edits never share a version', async (t) => {
  const w = await bootWorld(t)
  const saved = await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: 'Versions' })
  const unseeded = await w.workflows.edit(saved.id, { mapping: { ...T2I_PROPOSAL, seed: [] } })
  assert.equal(unseeded.status, 200, `the mapping edit answered ${unseeded.status} ${JSON.stringify(unseeded.body).slice(0, 300)}`)
  assert.equal(versionOf(await readCapabilities(w, 'read1'), saved.id), 2, 'a changed mapping is version 2')
  assert.equal((await submitToStub(w, { mode: T2I, prompt: 'fox', workflow_id: saved.id })).record.workflow?.version, '2', 'a job after it records version 2')

  const renamed = await w.workflows.edit(saved.id, { name: 'Renamed' })
  assert.equal(renamed.status, 200, `the rename answered ${renamed.status}`)
  const refused = await w.workflows.edit(saved.id, { mapping: { ...T2I_PROPOSAL, seed: [], prompt: [] } })
  assert.equal(problemNamed(refused, 'mgwf.mapping.error.required', 'prompt unmapped').field, 'prompt', 'the edit with prompt unmapped is refused')
  const read2 = workflowIn(await readCapabilities(w, 'read2'), T2I, saved.id)
  assert.deepEqual({ version: read2.version, seed: read2.fields.seed.supported, prompt: read2.fields.prompt.supported }, { version: 3, seed: false, prompt: true }, 'version 3 with the earlier mapping')
  assert.equal((await submitToStub(w, { mode: T2I, prompt: 'fox', workflow_id: saved.id })).record.workflow?.version, '3', 'a job after it records version 3')

  const both = await Promise.all([w.workflows.edit(saved.id, { name: 'Concurrent A' }), w.workflows.edit(saved.id, { name: 'Concurrent B' })])
  const kept = both.filter((answer) => answer.status === 200).map((answer) => answer.body.version)
  assert.ok(kept.length >= 1, `at least one concurrent edit is kept: ${both.map((a) => a.status).join(', ')}`)
  assert.equal(new Set(kept).size, kept.length, `never two contents under one version: ${JSON.stringify(kept)}`)
  assert.equal(versionOf(await readCapabilities(w, 'after the concurrent edits'), saved.id), 3 + kept.length, 'version 5, or 4 when one edit was refused')
})

test('MGWF-C-047.2 replacing the file with one lacking node 7 keeps the other targets, flags node 7 text as missing, and refuses the save until it is removed', async (t) => {
  const w = await bootWorld(t)
  const saved = await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: 'Replaced' })
  const replacement = await w.workflows.replaceFile(saved.id, graphBytes('t2i-replaced.json'), 't2i-replaced.json')
  assert.equal(replacement.status, 200, `the replacement answered ${replacement.status} ${JSON.stringify(replacement.body).slice(0, 300)}`)
  const { replacementId, mapping } = replacement.body as { replacementId: string; mapping: Mapping }
  assert.deepEqual(mappedFields(mapping), T2I_PROPOSAL, 'vector mc-014: every target kept, node 7 shown so the user can remove it')
  const flagged = flaggedProblem(replacement, 'mgwf.mapping.error.missing_target', 'mc-014')
  assert.deepEqual({ node: flagged.node, input: flagged.input }, { node: '7', input: 'text' }, 'mc-014: node 7 text flagged')
  assert.ok(flagged.field === undefined || flagged.field === 'negative_prompt', `mc-014: flagged on negative prompt, not ${String(flagged.field)}`)

  const stale = await w.workflows.edit(saved.id, { replacementId, mapping })
  problemNamed(stale, 'mgwf.mapping.error.missing_target', 'the save with the stale target')
  assert.equal(versionOf(await readCapabilities(w, 'after the refused save'), saved.id), 1, 'still version 1')
  const before = await submitToStub(w, { mode: T2I, prompt: 'fox', workflow_id: saved.id })
  assert.ok(before.graph['7'], 'jobs still run the old graph, which has node 7')

  const fixed = await w.workflows.edit(saved.id, { replacementId, mapping: { ...mapping, negative_prompt: [] } })
  assert.equal(fixed.status, 200, `mc-015: the fixed save answered ${fixed.status} ${JSON.stringify(fixed.body).slice(0, 300)}`)
  assert.equal(versionOf(await readCapabilities(w, 'after the fixed save'), saved.id), 2, 'version 2')
  const after = await submitToStub(w, { mode: T2I, prompt: 'fox', workflow_id: saved.id })
  assert.equal(after.graph['7'], undefined, 'version 2 runs the new graph, without node 7')
})

test('MGWF-C-047.3 a job accepted before an edit records the earlier version and runs its graph; MGWF-C-048.2 a job naming a workflow deleted after submission still runs with it', async (t) => {
  const w = await bootWorld(t)
  const events = w.subscribe()
  await events.opened
  const held = await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: 'Held' })
  assert.ok((await w.workflows.chooseActive(T2I, held.id)).status < 300, 'Held chosen active')
  w.stub.next({ holdBeforeStep: 0 })
  const blocker = await submitToStub(w, { mode: 'text_to_video', prompt: 'keeps the queue busy' })
  const a = await w.client.submit({ mode: T2I, prompt: 'before edit', steps: 33, origin: apiOrigin('a') })
  const b = await w.client.submit({ mode: T2I, prompt: 'before delete', workflow_id: held.id, origin: apiOrigin('b') })
  assert.ok(a.status < 300 && b.status < 300, `a and b accepted: ${a.status} ${b.status}`)
  const edited = await w.workflows.edit(held.id, { mapping: { ...T2I_PROPOSAL, steps: [] } })
  assert.equal(edited.status, 200, `the edit answered ${edited.status}`)
  const deleted = await w.workflows.delete(held.id)
  assert.ok(deleted.status < 300, `the delete answered ${deleted.status}`)

  w.stub.release(w.stub.prompts[blocker.prompt].id)
  const [aEnd, bEnd] = await Promise.all([events.waitForEnd(a.body.id, 60_000), events.waitForEnd(b.body.id, 60_000)])
  const graphA = w.stub.prompts.find((p) => (p.graph['6'] as { inputs?: { text?: unknown } } | undefined)?.inputs?.text === 'before edit')?.graph
  assert.ok(graphA, 'comfy-stub received job a')
  assert.deepEqual(ranWorkflow(await jobRecord(w, a.body.id)), { id: held.id, name: 'Held', version: '1' }, 'MGWF-C-047.3: a records Held version 1')
  assert.equal((graphA['3'] as { inputs: Record<string, unknown> }).inputs.steps, 33, 'MGWF-C-047.3: node 3 steps written from the version 1 mapping')
  assert.deepEqual(ranWorkflow(await jobRecord(w, b.body.id)), { id: held.id, name: 'Held', version: '1' }, 'MGWF-C-048.2: b records Held')
  assert.equal(bEnd.data.state, 'done', `MGWF-C-048.2: b ended ${String(bEnd.data.state)}`)
  assert.equal(aEnd.data.state, 'done', `a ended ${String(aEnd.data.state)}`)

  const late = await w.client.submit({ mode: T2I, prompt: 'after delete', workflow_id: held.id, origin: apiOrigin('late') })
  assert.equal(fieldRefusal(late, 'workflow', 'a job naming the deleted workflow').rule, 'mgwf.rule.workflow_unknown')
})

test('MGWF-C-048.1 deleting the active imported workflow makes the default active, tells subscribers, and the next job and a restart keep the default', async (t) => {
  const w = await bootWorld(t)
  const mine = await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: 'Mine' })
  assert.ok((await w.workflows.chooseActive(T2I, mine.id)).status < 300, 'Mine chosen active')
  const events = w.subscribe()
  await events.waitFor((e) => e.event === 'mgwf.capabilities', 'the capabilities snapshot')
  const deleted = await w.workflows.delete(mine.id)
  assert.ok(deleted.status < 300, `the delete answered ${deleted.status}`)
  const read = await readCapabilities(w, 'after the delete')
  assert.equal(read.modes[T2I].active, DEFAULT_T2I.id, 'the default is active')
  assert.equal(read.modes[T2I].workflows.some((wf) => wf.id === mine.id), false, 'Mine left the list')
  await events.waitFor(
    (e) => e.event === 'mgwf.capabilities' && (e.data.capabilities as WorkflowCapabilitiesAnswer | undefined)?.modes?.text_to_image?.active === DEFAULT_T2I.id && e.data.change !== 'snapshot',
    'the change of the active workflow back to the default',
  )
  const job = await submitToStub(w, { mode: T2I, prompt: 'fox' })
  assert.deepEqual(ranWorkflow(job.record), DEFAULT_T2I, 'vector rs-018: the job records the default')
  const restarted = await rebootWorld(t, w)
  assert.equal((await readCapabilities(restarted, 'after the restart')).modes[T2I].active, DEFAULT_T2I.id, 'still the default after a restart')
})

test('MGWF-C-050.1 after choosing an imported workflow for text to video, a text to video job naming no workflow records its name and version', async (t) => {
  const w = await bootWorld(t)
  const myVideo = await importSaved(w, graphBytes('t2v-basic.json'), { mode: T2V, name: 'My video' })
  const chosen = await w.workflows.chooseActive(T2V, myVideo.id)
  assert.ok(chosen.status < 300, `choosing answered ${chosen.status} ${JSON.stringify(chosen.body).slice(0, 200)}`)
  const job = await submitToStub(w, { mode: T2V, prompt: 'fox', length_s: 3 })
  assert.deepEqual(ranWorkflow(job.record), { id: myVideo.id, name: 'My video', version: '1' }, 'j1 records My video version 1')
})

test('MGWF-C-050.2 the active choice is still active after a daemon restart, the other modes keep the default', async (t) => {
  const w = await bootWorld(t)
  const myVideo = await importSaved(w, graphBytes('t2v-basic.json'), { mode: T2V, name: 'My video' })
  assert.ok((await w.workflows.chooseActive(T2V, myVideo.id)).status < 300, 'My video chosen active')
  const restarted = await rebootWorld(t, w)
  const read = await readCapabilities(restarted, 'after the restart')
  for (const mode of MODES) assert.equal(read.modes[mode].active, mode === T2V ? myVideo.id : `default.${mode}`, `${mode}: active after the restart`)
  const job = await submitToStub(restarted, { mode: T2V, prompt: 'fox', length_s: 3 })
  assert.deepEqual(ranWorkflow(job.record), { id: myVideo.id, name: 'My video', version: '1' }, 'j2 records My video')
})

test('MGWF-C-050.3 a workflow reading models_missing can be chosen, keeps reading models_missing, and a submission is then refused as not ready', async (t) => {
  const w = await bootWorld(t)
  const lora = modelNamed('mgwf_detail_lora.safetensors')
  assert.equal(w.install.has(lora), false, 'precondition: the LoRA is absent')
  const withLora = await importSaved(w, graphBytes('t2i-lora.json'), { mode: T2I, name: 'With LoRA' })
  const chosen = await w.workflows.chooseActive(T2I, withLora.id)
  assert.ok(chosen.status < 300, `choosing a not-ready workflow is accepted, got ${chosen.status} ${JSON.stringify(chosen.body).slice(0, 200)}`)
  const read = await readCapabilities(w, 'after the choice')
  assert.equal(read.modes[T2I].active, withLora.id, 'the imported workflow is active')
  assert.equal(workflowIn(read, T2I, withLora.id).readiness.state, 'models_missing', 'it keeps reading models_missing')
  const refused = await w.client.submit({ mode: T2I, prompt: 'fox', origin: apiOrigin('not ready') })
  const { rule, params } = fieldRefusal(refused, 'workflow', 'vector rs-010')
  assert.deepEqual({ rule, readiness: params.readiness }, { rule: 'mgwf.rule.workflow_not_ready', readiness: 'models_missing' }, 'refused as in MGWF-C-012')
})

test('MGWF-C-051.1 a text to image job naming a non-active text to image workflow runs it, and the active choice is unchanged', async (t) => {
  const w = await bootWorld(t)
  const narrow = await importSaved(w, graphBytes('t2i-basic.json'), {
    mode: T2I,
    name: 'Narrow',
    ranges: { steps: { min: 10, max: 40, default: 30 }, seed: { min: 0, max: 1000 } },
  })
  const job = await submitToStub(w, { mode: T2I, prompt: 'fox', workflow_id: narrow.id })
  assert.deepEqual(ranWorkflow(job.record), { id: narrow.id, name: 'Narrow', version: '1' }, 'vector rs-015: j records Narrow')
  assert.equal(inputOf(job.graph, '3', 'steps'), 30, 'vector rs-015: the submitted graph is Narrow’s, steps at its default 30')
  assert.equal((await readCapabilities(w, 'after the job')).modes[T2I].active, DEFAULT_T2I.id, 'the default is still active')
})

test('MGWF-C-051.2 a text to image job naming the image to video default, or an unknown ID, is refused naming the workflow field and nothing is queued', async (t) => {
  const w = await bootWorld(t)
  const before = queueShape(await readQueue(w.client, 'MGWF-C-051.2'))
  for (const [workflowId, vector] of [['default.image_to_video', 'rs-016'], ['no-such-id', 'rs-017']] as const) {
    const refused = await w.client.submit({ mode: T2I, prompt: 'fox', workflow_id: workflowId, origin: apiOrigin(vector) })
    const { rule, params } = fieldRefusal(refused, 'workflow', vector)
    assert.deepEqual({ rule, mode: params.mode }, { rule: 'mgwf.rule.workflow_unknown', mode: T2I }, `${vector}: workflow_unknown naming text to image`)
  }
  assert.deepEqual(queueShape(await readQueue(w.client, 'MGWF-C-051.2')), before, 'nothing queued')
  assert.equal(w.stub.prompts.length, 0, 'comfy-stub received nothing')
})

test('MGWF-C-012.1 a submission whose active default reads models_missing is refused naming the workflow with readiness models_missing, and the queue is unchanged', async (t) => {
  const manifest = fixtureManifest('manifest-v1.json')
  const t2iModels = new Set(manifest.defaults.find((d) => d.id === DEFAULT_T2I.id)?.models.map((m) => m.name))
  const others = manifest.defaults.flatMap((d) => d.models.map((m) => m.name)).filter((name) => !t2iModels.has(name))
  const w = await bootWorld(t, { models: others })
  w.stub.next({ holdBeforeStep: 0 })
  await submitToStub(w, { mode: T2V, prompt: 'queued earlier' })
  const before = queueShape(await readQueue(w.client, 'before'))
  const refused = await w.client.submit({ mode: T2I, prompt: 'fox', origin: apiOrigin('models missing') })
  const { rule, params } = fieldRefusal(refused, 'workflow', 'vector rs-010')
  assert.deepEqual({ rule, readiness: params.readiness }, { rule: 'mgwf.rule.workflow_not_ready', readiness: 'models_missing' }, 'not ready, models_missing')
  assert.deepEqual(queueShape(await readQueue(w.client, 'after')), before, 'the queue is unchanged')
})

test('MGWF-C-012.2 with ComfyUI stopped the default reads not_checked and a submission is accepted and queued against it', async (t) => {
  const w = await bootWorld(t, { comfy: 'stopped' })
  const read = await readCapabilities(w, 'MGWF-C-012.2')
  assert.equal(workflowIn(read, T2I, DEFAULT_T2I.id).readiness.state, 'not_checked', 'precondition: not_checked')
  const accepted = await w.client.submit({ mode: T2I, prompt: 'fox', origin: apiOrigin('not checked') })
  assert.ok(accepted.status < 300, `vector rs-013: accepted, got ${accepted.status} ${JSON.stringify(accepted.body).slice(0, 300)}`)
  // The queue starts it at once and it fails on the stopped ComfyUI, often before the queue can be read, so the job's
  // own record is what shows it was queued.
  assert.ok((await jobRecord(w, accepted.body.id)).timestamps.queued, 'the job was queued')
  assert.deepEqual(ranWorkflow(await jobRecord(w, accepted.body.id)), DEFAULT_T2I, 'resolved against the default workflow')
})
