// The mapping step on the daemon: the proposal in the import answer, one field on two targets, the save rules,
// unsupported fields and per-workflow ranges and defaults (MGWF-C-043 to MGWF-C-046; checks.md
// flow:mgwf-mapping-proposal, flow:mgwf-mapping-two-targets, flow:mgwf-mapping-save-rules,
// contract:mgwf-unsupported-field-ignored, flow:mgwf-ranges-and-defaults, daemon halves).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixtureBytes } from '../../test/test-support/vectors'
import { asInput } from '../../test/test-support/jobs-images'
import {
  bootWorld,
  graphBytes,
  importSaved,
  inputOf,
  problemNamed,
  problemsOf,
  readCapabilities,
  storedImports,
  submitToStub,
} from './test-support/is-workflow-jobs'
import { FIELDS, fixtureGraph, loadMgwfVectors, type Mapping, MGWF_VALUES, type Mode } from './test-support/mgwf-spec'
import { type SaveBody, workflowIn } from './test-support/workflow-client'
import type { WorkflowWorld } from './test-support/workflow-world'

const T2I = 'text_to_image' as const
const T2I_PROPOSAL: Mapping = {
  prompt: [['6', 'text']],
  negative_prompt: [['7', 'text']],
  width: [['5', 'width']],
  height: [['5', 'height']],
  seed: [['3', 'seed']],
  steps: [['3', 'steps']],
}

interface ProposalCase {
  graph: string
  mode: Mode
}

/** Every proposal case of the vector file whose ID is listed, each imported and compared field by field. */
async function assertProposals(w: WorkflowWorld, ids: readonly string[], criterion: string): Promise<void> {
  const vectors = loadMgwfVectors<ProposalCase, { mapping: Mapping }>('mgwf_proposal')
  for (const id of ids) {
    const entry = vectors.cases.find((c) => c.id === id)
    assert.ok(entry, `${criterion}: no vector ${id}`)
    const imported = await w.workflows.importFile(graphBytes(entry.input.graph), entry.input.graph)
    assert.equal(imported.status, 200, `${id}: importing ${entry.input.graph} answered ${imported.status} ${JSON.stringify(imported.body).slice(0, 300)}`)
    const proposal = imported.body.proposals?.[entry.input.mode] ?? {}
    const normalised = Object.fromEntries(FIELDS.map((field) => [field, proposal[field] ?? []]))
    assert.deepEqual(normalised, entry.expect.mapping, `${criterion} vector mgwf_proposal/${id}: ${entry.input.graph} for ${entry.input.mode}`)
  }
}

test('MGWF-C-043.1 the proposal for the common text to image graph maps prompt, negative prompt, width, height, seed and steps to their node inputs', async (t) => {
  const w = await bootWorld(t)
  await assertProposals(w, ['pr-001'], 'MGWF-C-043.1')
})

test('MGWF-C-043.2 the proposal for an image to image graph maps input image to its one loader, and the image to video graph keeps prompt and negative prompt apart', async (t) => {
  const w = await bootWorld(t)
  await assertProposals(w, ['pr-002', 'pr-006', 'pr-007'], 'MGWF-C-043.2')
})

test('MGWF-C-043.3 fields with no likely target are proposed unmapped', async (t) => {
  const w = await bootWorld(t)
  await assertProposals(w, ['pr-002', 'pr-003', 'pr-004', 'pr-005'], 'MGWF-C-043.3')
})

test('MGWF-C-043.4 one field mapped to two node inputs sends the value to both: prompt on node 6 and node 7 text, a seed on both noise seeds of the two-sampler graph', async (t) => {
  const w = await bootWorld(t)
  const twice = await importSaved(w, graphBytes('t2i-basic.json'), {
    mode: T2I,
    name: 'Twice',
    mapping: { ...T2I_PROPOSAL, prompt: [['6', 'text'], ['7', 'text']], negative_prompt: [] },
  })
  assert.deepEqual(twice.mapping.prompt, [['6', 'text'], ['7', 'text']], 'prompt saved with both targets')
  const job = await submitToStub(w, { mode: T2I, prompt: 'twice', workflow_id: twice.id })
  assert.deepEqual([inputOf(job.graph, '6', 'text'), inputOf(job.graph, '7', 'text')], ['twice', 'twice'], 'node 6 and node 7 text both hold the prompt')

  const two = await importSaved(w, graphBytes('t2i-two-samplers.json'), { mode: T2I, name: 'Two samplers' })
  assert.deepEqual(two.mapping.seed, [['10', 'noise_seed'], ['11', 'noise_seed']], 'vector pr-005: seed proposed on both samplers')
  const seeded = await submitToStub(w, { mode: T2I, prompt: 'fox', seed: 42, workflow_id: two.id })
  assert.deepEqual([inputOf(seeded.graph, '10', 'noise_seed'), inputOf(seeded.graph, '11', 'noise_seed')], [42, 42], 'vector rs-009: 42 on node 10 and node 11')
})

/** Imports `graph` and tries to save it with `mapping`; returns the answer and checks nothing was stored. */
async function refusedSave(w: WorkflowWorld, graph: string, mode: Mode, mapping: Mapping, label: string) {
  const imported = await w.workflows.importFile(graphBytes(graph), graph)
  assert.equal(imported.status, 200, `${label}: importing ${graph} answered ${imported.status} ${JSON.stringify(imported.body).slice(0, 300)}`)
  const saved = await w.workflows.saveImport(imported.body.importId, { mode, name: `${label} ${mode}`, mapping })
  assert.equal(saved.status, 400, `${label}: the save answered ${saved.status} ${JSON.stringify(saved.body).slice(0, 300)}`)
  assert.deepEqual(storedImports(w), [], `${label}: nothing stored`)
  return { saved, importId: imported.body.importId }
}

const WITHOUT_PROMPT: Mapping = { ...T2I_PROPOSAL, prompt: [] }
const SEED_TO_TEXT: Mapping = { ...T2I_PROPOSAL, seed: [['6', 'text']] }

test('MGWF-C-044.1 saving with prompt unmapped is refused with the required message for prompt; the proposal then saves', async (t) => {
  const w = await bootWorld(t)
  const { saved, importId } = await refusedSave(w, 't2i-basic.json', T2I, WITHOUT_PROMPT, 'mc-003')
  assert.equal(problemNamed(saved, 'mgwf.mapping.error.required', 'mc-003').field, 'prompt', 'mc-003: names prompt')
  const fixed = await w.workflows.saveImport(importId, { mode: T2I, name: 'Fixed', mapping: T2I_PROPOSAL })
  assert.equal(fixed.status, 200, `mc-001: the fixed mapping saves, got ${fixed.status} ${JSON.stringify(fixed.body).slice(0, 300)}`)
})

test('MGWF-C-044.2 saving an image to video workflow with input image unmapped is refused with the required message for input image', async (t) => {
  const w = await bootWorld(t)
  const mapping: Mapping = { ...loadMgwfVectors<ProposalCase, { mapping: Mapping }>('mgwf_proposal').cases.find((c) => c.id === 'pr-006')?.expect.mapping, input_image: [] }
  const { saved } = await refusedSave(w, 'i2v-wan.json', 'image_to_video', mapping, 'mc-005')
  assert.equal(problemNamed(saved, 'mgwf.mapping.error.required', 'mc-005').field, 'input_image', 'mc-005: names input image')
})

test('MGWF-C-044.3 saving a text to image workflow with input image mapped is refused with the text-mode message', async (t) => {
  const w = await bootWorld(t)
  const { saved } = await refusedSave(w, 'i2i-edit.json', T2I, { prompt: [['6', 'text']], input_image: [['12', 'image']] }, 'mc-006')
  problemNamed(saved, 'mgwf.mapping.error.image_in_text_mode', 'mc-006')
})

for (const comfy of ['running', 'stopped'] as const) {
  test(`MGWF-C-044.4 seed mapped to node 6 text is refused with the type message naming node 6 and input text, ComfyUI ${comfy}`, async (t) => {
    const w = await bootWorld(t, { comfy })
    const vector = comfy === 'running' ? 'mc-007 (types from the listing)' : 'mc-008 (types from the file)'
    const { saved } = await refusedSave(w, 't2i-basic.json', T2I, SEED_TO_TEXT, vector)
    const params = problemNamed(saved, 'mgwf.mapping.error.type', vector)
    assert.deepEqual({ field: params.field, node: params.node, input: params.input }, { field: 'seed', node: '6', input: 'text' }, `${vector}: names the field, node and input`)
  })
}

test('MGWF-C-044.5 a save with prompt unmapped and seed on a text input lists both problems', async (t) => {
  const w = await bootWorld(t)
  const { saved } = await refusedSave(w, 't2i-basic.json', T2I, { ...WITHOUT_PROMPT, seed: [['6', 'text']] }, 'mc-009')
  const problems = (saved.body as unknown as { error?: { problems?: unknown[] } }).error?.problems
  assert.ok(Array.isArray(problems), `mc-009: error.problems lists every problem: ${JSON.stringify(saved.body).slice(0, 300)}`)
  assert.deepEqual(
    problemsOf(saved).filter((p) => p.code.startsWith('mgwf.mapping.error.')).map((p) => [p.code, p.params.field]),
    [['mgwf.mapping.error.required', 'prompt'], ['mgwf.mapping.error.type', 'seed']],
    'mc-009: both problems, in field order',
  )
})

test('MGWF-C-045.1 a job requesting steps 30 on a workflow without a steps mapping is accepted, records steps as ignored and keeps the file’s 25', async (t) => {
  const w = await bootWorld(t)
  const noSteps = await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: 'No steps', mapping: { ...T2I_PROPOSAL, steps: [] } })
  const job = await submitToStub(w, { mode: T2I, prompt: 'fox', steps: 30, workflow_id: noSteps.id })
  assert.ok(job.record.ignored_fields.includes('steps'), `steps is among the ignored fields: ${JSON.stringify(job.record.ignored_fields)}`)
  assert.equal(job.record.workflow?.name, 'No steps', 'the job ran "No steps"')
  assert.equal(inputOf(job.graph, '3', 'steps'), 25, 'vector rs-003: node 3 steps keeps the file’s 25, not 30')
})

async function saveWithRanges(w: WorkflowWorld, importId: string, ranges: SaveBody['ranges'], name: string) {
  return w.workflows.saveImport(importId, { mode: T2I, name, mapping: T2I_PROPOSAL, ranges })
}

test('MGWF-C-046.1 a steps maximum of 151 is refused with the wider message naming steps between 1 and 150, nothing is saved; 150 is accepted', async (t) => {
  const w = await bootWorld(t)
  const imported = await w.workflows.importFile(graphBytes('t2i-basic.json'), 'ranges.json')
  assert.equal(imported.status, 200, `the import answered ${imported.status} ${JSON.stringify(imported.body).slice(0, 300)}`)
  const wider = await saveWithRanges(w, imported.body.importId, { steps: { max: MGWF_VALUES.stepsRange[1] + 1 } }, 'Ranges')
  assert.deepEqual(
    problemNamed(wider, 'mgwf.range.error.wider', 'rg-001'),
    { field: 'steps', min: MGWF_VALUES.stepsRange[0], max: MGWF_VALUES.stepsRange[1] },
    'rg-001: params from value:mgen.steps.range',
  )
  assert.deepEqual(storedImports(w), [], 'rg-001: nothing stored')
  const atMax = await saveWithRanges(w, imported.body.importId, { steps: { max: MGWF_VALUES.stepsRange[1] } }, 'Ranges')
  assert.equal(atMax.status, 200, `rg-002: a maximum of 150 is accepted, got ${atMax.status} ${JSON.stringify(atMax.body).slice(0, 300)}`)
  const steps = workflowIn(await readCapabilities(w, 'rg-002'), T2I, atMax.body.id).fields.steps
  assert.deepEqual([steps.min, steps.max], [1, 150], 'rg-002: the saved range')
})

test('MGWF-C-046.2 the steps default of a newly imported workflow is the file’s 25', async (t) => {
  const w = await bootWorld(t)
  const saved = await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: 'Defaults' })
  const steps = workflowIn(await readCapabilities(w, 'MGWF-C-046.2'), T2I, saved.id).fields.steps
  assert.deepEqual({ min: steps.min, max: steps.max, default: steps.default }, { min: 1, max: 150, default: 25 }, 'vector rg-003')
})

test('MGWF-C-046.3 an image to video workflow saved with no frame settings reads 16 frames per second and any whole count, and a 2 second job writes 32 frames', async (t) => {
  const w = await bootWorld(t)
  const saved = await importSaved(w, graphBytes('i2v-wan.json'), { mode: 'image_to_video', name: 'Wan' })
  const read = workflowIn(await readCapabilities(w, 'MGWF-C-046.3'), 'image_to_video', saved.id)
  assert.deepEqual(read.frames, { fps: MGWF_VALUES.defaultFps, rule: { multiple: 1, offset: 0 } }, 'vector rg-014')
  const image = asInput(fixtureBytes('input-4x4.png'), 'input-4x4.png', 'image/png')
  const job = await submitToStub(w, { mode: 'image_to_video', prompt: 'turn', length_s: 2, workflow_id: saved.id }, image)
  assert.equal(inputOf(job.graph, '50', 'length'), 32, 'vector fr-007: 2 s × 16 fps = 32 frames on node 50 length')
})

test('MGWF-C-046.4 a text to video copy holding 48 frames saved at 16 frames per second has a length default of 3 seconds, and a job with no length writes 49 frames', async (t) => {
  const w = await bootWorld(t)
  const graph = fixtureGraph('t2v-basic.json')
  graph['40'].inputs.length = 48
  const saved = await importSaved(w, Buffer.from(JSON.stringify(graph)), {
    mode: 'text_to_video',
    name: 'Forty-eight',
    frames: { fps: 16, rule: { multiple: 4, offset: 1 } },
  })
  const length = workflowIn(await readCapabilities(w, 'MGWF-C-046.4'), 'text_to_video', saved.id).fields.length
  assert.equal(length.default, 3, 'vector rg-016: 48 / 16 = 3 seconds, not 48')
  const job = await submitToStub(w, { mode: 'text_to_video', prompt: 'fox', workflow_id: saved.id })
  assert.equal(inputOf(job.graph, '40', 'length'), 49, 'the 3 s default under the multiple-of-4-plus-1 rule writes 49 frames')
})
