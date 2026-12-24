// A submission resolved against its workflow, observed in the job record and in the graph comfy-stub receives:
// sizes, video length, seed and steps, and the values that reach the graph (MGWF-C-062 to MGWF-C-065; checks.md
// contract:mgwf-size-resolution, contract:mgwf-length-resolution, contract:mgwf-seed-steps,
// contract:mgwf-values-reach-graph).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { asInput, pngImage } from '../../test/test-support/jobs-images'
import { fixtureBytes } from '../../test/test-support/vectors'
import {
  apiOrigin,
  bootWorld,
  fieldRefusal,
  graphBytes,
  importSaved,
  inputOf,
  type RanJob,
  ranWorkflow,
  submitToStub,
} from './test-support/is-workflow-jobs'
import { fixtureManifest, type Graph, type Mapping, manifestEntry, MGWF_VALUES, type Mode } from './test-support/mgwf-spec'
import type { WorkflowWorld } from './test-support/workflow-world'

const T2I = 'text_to_image' as const
const T2V = 'text_to_video' as const

/** "Edit": i2i-scaled.json for image to image, its proposal plus width and height on the scale node 14. */
async function importEdit(w: WorkflowWorld): Promise<string> {
  const imported = await w.workflows.importFile(graphBytes('i2i-scaled.json'), 'Edit.json')
  assert.equal(imported.status, 200, `importing i2i-scaled answered ${imported.status} ${JSON.stringify(imported.body).slice(0, 300)}`)
  const mapping: Mapping = { ...imported.body.proposals.image_to_image, width: [['14', 'width']], height: [['14', 'height']] }
  const saved = await w.workflows.saveImport(imported.body.importId, {
    mode: 'image_to_image',
    name: 'Edit',
    mapping,
    ranges: { width: { min: 256, max: 2048 }, height: { min: 256, max: 2048 } },
    multiple: MGWF_VALUES.sizeMultiple,
  })
  assert.equal(saved.status, 200, `saving Edit answered ${saved.status} ${JSON.stringify(saved.body).slice(0, 300)}`)
  return saved.body.id
}

function sizeOf(job: RanJob, node: string): { recorded: [unknown, unknown]; written: [unknown, unknown] } {
  return {
    recorded: [job.record.resolved.width, job.record.resolved.height],
    written: [inputOf(job.graph, node, 'width'), inputOf(job.graph, node, 'height')],
  }
}

function png(width: number, height: number) {
  return asInput(pngImage(width, height), `${width}x${height}.png`, 'image/png')
}

test('MGWF-C-062.1 a width of 4000 on the default text to image workflow is refused naming width with the out-of-workflow-range rule', async (t) => {
  const w = await bootWorld(t)
  const refused = await w.client.submit({ mode: T2I, prompt: 'fox', width: 4000, height: 1024, origin: apiOrigin('sz-001') })
  const { rule, params } = fieldRefusal(refused, 'width', 'vector sz-001')
  assert.deepEqual({ rule, min: params.min, max: params.max }, { rule: 'mgwf.rule.out_of_workflow_range', min: 256, max: 2048 }, 'sz-001')
  const boundary = await w.client.submit({ mode: T2I, prompt: 'fox', width: 2049, height: 1024, origin: apiOrigin('sz-003') })
  assert.equal(fieldRefusal(boundary, 'width', 'vector sz-003').rule, 'mgwf.rule.out_of_workflow_range', 'sz-003: 2049 is refused')
  assert.equal(w.stub.prompts.length, 0, 'nothing reached comfy-stub')
})

test('MGWF-C-062.2 a width of 1000 is recorded as 1008 and written to node 5 width', async (t) => {
  const w = await bootWorld(t)
  const job = await submitToStub(w, { mode: T2I, prompt: 'fox', width: 1000, height: 1000 })
  assert.deepEqual(sizeOf(job, '5'), { recorded: [1008, 1008], written: [1008, 1008] }, 'vector sz-006: rounded to the multiple of 16')
  assert.deepEqual(ranWorkflow(job.record), { id: 'default.text_to_image', name: 'TurboLLM text to image', version: '1' }, 'resolved against the default')
})

test('MGWF-C-062.3 an image to image job with no size and a 3000 × 2000 input resolves to 2048 × 1360 on node 14', async (t) => {
  const w = await bootWorld(t)
  const edit = await importEdit(w)
  const job = await submitToStub(w, { mode: 'image_to_image', prompt: 'fox', workflow_id: edit }, png(3000, 2000))
  assert.deepEqual(sizeOf(job, '14'), { recorded: [2048, 1360], written: [2048, 1360] }, 'vector sz-009')
})

test('MGWF-C-062.4 a text to image job with no size resolves to the manifest entry’s default preset, 512 × 512, in the default workflow’s graph', async (t) => {
  const w = await bootWorld(t)
  const preset = manifestEntry(fixtureManifest('manifest-v1.json'), T2I).presets?.find((p) => p.default)
  assert.deepEqual([preset?.width, preset?.height], [512, 512], 'precondition: manifest-v1’s text to image default preset is square 512 × 512')
  const job = await submitToStub(w, { mode: T2I, prompt: 'fox' })
  assert.deepEqual(sizeOf(job, '5'), { recorded: [512, 512], written: [512, 512] }, 'vector sz-012')
  assertManifestGraph(job.graph, T2I)
})

test('MGWF-C-062.5 a width of 760 on "Small" (maximum 760, multiple 16) is recorded and written as 752, not 768', async (t) => {
  const w = await bootWorld(t)
  const small = await importSaved(w, graphBytes('t2i-basic.json'), {
    mode: T2I,
    name: 'Small',
    ranges: { width: { max: 760 }, height: { max: 760 } },
    multiple: MGWF_VALUES.sizeMultiple,
  })
  const job = await submitToStub(w, { mode: T2I, prompt: 'fox', width: 760, height: 512, workflow_id: small.id })
  assert.deepEqual(sizeOf(job, '5'), { recorded: [752, 512], written: [752, 512] }, 'vector sz-016')
})

test('MGWF-C-062.6 an image to image job with a 200 × 100 input is accepted, resolves to 512 × 256 on node 14, and the input is uploaded unchanged', async (t) => {
  const w = await bootWorld(t)
  const edit = await importEdit(w)
  const input = png(200, 100)
  w.stub.next({ holdBeforeStep: 0 })
  const job = await submitToStub(w, { mode: 'image_to_image', prompt: 'fox', workflow_id: edit }, input)
  assert.deepEqual(sizeOf(job, '14'), { recorded: [512, 256], written: [512, 256] }, 'vector sz-017: scaled up, not refused')
  const uploaded = String(inputOf(job.graph, '12', 'image'))
  const bytes = w.stub.inputFiles.get(uploaded)
  assert.ok(bytes, `comfy-stub holds the upload ${uploaded}`)
  assert.ok(Buffer.from(bytes).equals(Buffer.from(input.bytes)), 'the 200 × 100 file reached comfy-stub byte for byte')
})

test('MGWF-C-062.7 a text to video job on the default giving width 640 alone resolves to 640 × 368 on node 40', async (t) => {
  const w = await bootWorld(t)
  const job = await submitToStub(w, { mode: T2V, prompt: 'fox', width: 640 })
  assert.deepEqual(sizeOf(job, '40'), { recorded: [640, 368], written: [640, 368] }, 'vector sz-018: the landscape default’s aspect')
})

test('MGWF-C-062.8 a text to video job on the default giving height 640 alone resolves to 1104 × 640 on node 40', async (t) => {
  const w = await bootWorld(t)
  const job = await submitToStub(w, { mode: T2V, prompt: 'fox', height: 640 })
  assert.deepEqual(sizeOf(job, '40'), { recorded: [1104, 640], written: [1104, 640] }, 'vector sz-019')
})

function lengthOf(job: RanJob): { written: unknown; recorded: unknown } {
  return { written: inputOf(job.graph, '40', 'length'), recorded: job.record.resolved.length_s }
}

test('MGWF-C-063.1 a 6 second request to the default text to video workflow is refused naming length', async (t) => {
  const w = await bootWorld(t)
  const refused = await w.client.submit({ mode: T2V, prompt: 'fox', length_s: 6, origin: apiOrigin('fr-001') })
  const { rule, params } = fieldRefusal(refused, 'length', 'vector fr-001')
  assert.deepEqual({ rule, min: params.min, max: params.max }, { rule: 'mgwf.rule.out_of_workflow_range', min: 1, max: 5 }, 'fr-001: inside the parent’s 1 to 30 s, outside the workflow’s 1 to 5 s')
})

test('MGWF-C-063.2 a 3 second request writes 49 frames into node 40 and records 49 over 16', async (t) => {
  const w = await bootWorld(t)
  const job = await submitToStub(w, { mode: T2V, prompt: 'fox', length_s: 3 })
  assert.deepEqual(lengthOf(job), { written: 49, recorded: 49 / 16 }, 'vector fr-004')
})

test('MGWF-C-063.3 a video job with no length writes the default length’s 49 frames', async (t) => {
  const w = await bootWorld(t)
  const job = await submitToStub(w, { mode: T2V, prompt: 'fox' })
  assert.deepEqual(lengthOf(job), { written: 49, recorded: 49 / 16 }, 'vector fr-005: value:mgwf.default.video_length_s')
})

test('MGWF-C-063.4 a 5 second request writes 77 frames, not 81, and records 77 over 16; 1 second writes 17', async (t) => {
  const w = await bootWorld(t)
  const five = await submitToStub(w, { mode: T2V, prompt: 'fox', length_s: 5 })
  assert.deepEqual(lengthOf(five), { written: 77, recorded: 77 / 16 }, 'vector fr-002: 81 frames would be 5.0625 s, outside the range')
  const one = await submitToStub(w, { mode: T2V, prompt: 'fox', length_s: 1 })
  assert.deepEqual(lengthOf(one), { written: 17, recorded: 17 / 16 }, 'vector fr-003')
})

test('MGWF-C-064.1 steps 60 on "Narrow" (steps 10 to 40) is refused naming steps; 40 is accepted', async (t) => {
  const w = await bootWorld(t)
  const narrow = await importSaved(w, graphBytes('t2i-basic.json'), {
    mode: T2I,
    name: 'Narrow',
    ranges: { steps: { min: 10, max: 40, default: 30 }, seed: { min: 0, max: 1000 } },
  })
  const refused = await w.client.submit({ mode: T2I, prompt: 'fox', steps: 60, workflow_id: narrow.id, origin: apiOrigin('rs-004') })
  const { rule, params } = fieldRefusal(refused, 'steps', 'vector rs-004')
  assert.deepEqual({ rule, ...params }, { rule: 'mgwf.rule.out_of_workflow_range', min: 10, max: 40, workflow: 'Narrow' }, 'rs-004')
  assert.equal(w.stub.prompts.length, 0, 'nothing reached comfy-stub')
  const boundary = await submitToStub(w, { mode: T2I, prompt: 'fox', steps: 40, workflow_id: narrow.id })
  assert.equal(inputOf(boundary.graph, '3', 'steps'), 40, 'rs-005: 40 is accepted and written')
})

const DRAWN_JOBS = 20

test('MGWF-C-064.2 an empty seed on "Two samplers" is drawn once, written to node 10 and node 11 noise seed and recorded; twenty jobs draw at least two values', async (t) => {
  const w = await bootWorld(t)
  const two = await importSaved(w, graphBytes('t2i-two-samplers.json'), { mode: T2I, name: 'Two samplers' })
  const seeds = new Set<unknown>()
  for (let n = 0; n < DRAWN_JOBS; n++) {
    const job = await submitToStub(w, { mode: T2I, prompt: 'fox', seed: null, workflow_id: two.id })
    const recorded = job.record.resolved.seed
    assert.equal(typeof recorded, 'number', `job ${n}: a seed is recorded`)
    const [low, high] = MGWF_VALUES.seedRange
    assert.ok((recorded as number) >= low && (recorded as number) <= high, `job ${n}: ${String(recorded)} inside the workflow's seed range`)
    assert.deepEqual([inputOf(job.graph, '10', 'noise_seed'), inputOf(job.graph, '11', 'noise_seed')], [recorded, recorded], `job ${n}: vector rs-008, the recorded seed on both targets`)
    seeds.add(recorded)
  }
  assert.ok(seeds.size >= 2, `the seed is drawn, not fixed: ${[...seeds].join(', ')}`)
})

const ODD_PROMPT = 'a "quoted" {braced} fox\nsecond line\ttab'

test('MGWF-C-065.1 a prompt with quotes, braces, a line break and a tab reaches node 6 text byte for byte, and node 7 text is empty', async (t) => {
  const w = await bootWorld(t)
  const job = await submitToStub(w, { mode: T2I, prompt: ODD_PROMPT })
  assert.equal(inputOf(job.graph, '6', 'text'), ODD_PROMPT, 'vector rs-002')
  assert.equal(inputOf(job.graph, '7', 'text'), '', 'vector rs-001: no negative prompt given, written empty')
  assertManifestGraph(job.graph, T2I)
})

test('MGWF-C-065.2 an image to video job’s node 52 image holds the name comfy-stub gave the uploaded image', async (t) => {
  const w = await bootWorld(t)
  w.stub.next({ holdBeforeStep: 0 })
  const image = asInput(fixtureBytes('input-4x4.png'), 'input-4x4.png', 'image/png')
  const job = await submitToStub(w, { mode: 'image_to_video', prompt: 'turn', length_s: 3 }, image)
  const name = inputOf(job.graph, '52', 'image')
  assert.deepEqual([...w.stub.inputFiles.keys()], [name], 'vector rs-019: the one upload’s name, as comfy-stub answered it')
})

test('MGWF-C-065.3 every input with no mapping is sent with the manifest graph’s value, for a text to image and an image to video job', async (t) => {
  const w = await bootWorld(t)
  const text = await submitToStub(w, { mode: T2I, prompt: 'fox' })
  assertManifestGraph(text.graph, T2I)
  const image = asInput(fixtureBytes('input-4x4.png'), 'input-4x4.png', 'image/png')
  const video = await submitToStub(w, { mode: 'image_to_video', prompt: 'turn', length_s: 3 }, image)
  assertManifestGraph(video.graph, 'image_to_video')
})

/** The submitted graph has the manifest graph's nodes, and every input no mapping targets keeps the manifest's value
 *  (vector rs-021): cfg, sampler, scheduler, denoise, loader names, save prefix, codec and the rest. */
function assertManifestGraph(graph: Graph, mode: Mode): void {
  const entry = manifestEntry(fixtureManifest('manifest-v1.json'), mode)
  assert.deepEqual(Object.keys(graph).sort(), Object.keys(entry.graph).sort(), `${mode}: the manifest graph's nodes`)
  const mapped = new Set(Object.values(entry.mapping).flatMap((targets) => (targets ?? []).map(([node, input]) => `${node}/${input}`)))
  for (const [node, definition] of Object.entries(entry.graph)) {
    assert.equal(graph[node].class_type, definition.class_type, `${mode} node ${node}: class`)
    for (const [input, value] of Object.entries(definition.inputs)) {
      if (mapped.has(`${node}/${input}`)) continue
      assert.deepEqual(graph[node].inputs[input], value, `${mode} node ${node} ${input}: the file's value`)
    }
  }
}
