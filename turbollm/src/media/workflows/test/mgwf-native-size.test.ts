// Each default states its model's native size and the shipped SD 1.5 image defaults follow it (MGWF-C-066, MGWF-C-102,
// MGWF-C-108; checks.md contract:mgwf-manifest-native-size, contract:mgwf-shipped-native-presets,
// contract:mgwf-shipped-default-size; plan R18.2). The manifest checks read the manifest bundled into the build
// (src/media/workflows/manifest/default-workflows.json); the two contracts run the daemon with the manifest seam unset
// (`SHIPPED`), so it reads that same bundled file, with comfy-stub listing its graphs' checkpoint as present.
// Owner decisions (clarify, contract revision 18): the video entries state native 512 x 512 and keep the video presets
// (SF-1); both image defaults become version 2. Owner decision IMPL-SF-1 (target revision 13): the image to video
// default maps width and height to a scale node so it reports the video presets, and goes to version 2; text to video
// stays version 1.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { type TestContext, test } from 'node:test'
import { asInput, pngImage } from '../../test/test-support/jobs-images'
import { SHIPPED_MANIFEST } from './test-support/dr-manifest-checks'
import { remoteCaller } from './test-support/dl-credentials'
import { apiOrigin, inputOf, jobRecord, type RanJob, submitToStub } from './test-support/is-workflow-jobs'
import { changedManifest, graphSize, type ManifestChange, type ManifestProblem, nativeSizeProblemsOf } from './test-support/manifest-native'
import { bootCapabilitiesPair } from './test-support/capabilities-pair'
import {
  type Graph,
  IMAGE_PRESETS_SD15,
  loadMgwfVectors,
  type Manifest,
  manifestEntry,
  MGWF_VALUES,
  type Mode,
  MODES,
  NATIVE_SD15,
  objectInfo,
  VIDEO_MODES,
  VIDEO_PRESETS,
} from './test-support/mgwf-spec'
import type { WorkflowCapabilitiesAnswer, WorkflowCapabilityAnswer } from './test-support/workflow-client'
import { workflowIn } from './test-support/workflow-client'
import { bootWorkflowWorld, SHIPPED, type WorkflowWorld } from './test-support/workflow-world'

const IMAGE_MODES: readonly Mode[] = ['text_to_image', 'image_to_image']
const SD15_PRESETS = IMAGE_PRESETS_SD15.map((p) => ({ ...p, default: p.name === 'square' }))
const VIDEO_DEFAULT_PRESETS = VIDEO_PRESETS.map((p) => ({ ...p, default: p.name === 'landscape' }))

/** The manifest bundled into the build, read as raw JSON. */
function shippedManifest(): Manifest {
  return JSON.parse(readFileSync(SHIPPED_MANIFEST, 'utf8')) as Manifest
}

async function shippedWorld(t: TestContext): Promise<WorkflowWorld> {
  const w = await bootWorkflowWorld({ manifest: SHIPPED })
  t.after(() => w.stop())
  return w
}

async function read(w: WorkflowWorld, what: string): Promise<WorkflowCapabilitiesAnswer> {
  const answer = await w.workflows.capabilities()
  assert.equal(answer.status, 200, `${what}: the capabilities read answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
  return answer.body
}

/** The native size a capability reports (`native`, MGWF-C-108; plan R18.2 `WorkflowCapability.native`). */
function nativeOf(workflow: WorkflowCapabilityAnswer): unknown {
  return (workflow as WorkflowCapabilityAnswer & { native?: unknown }).native
}

function sizeFacts(workflow: WorkflowCapabilityAnswer) {
  const side = (field: 'width' | 'height') => {
    const { supported, min, max, multiple } = workflow.fields[field] ?? { supported: false }
    return { supported, min, max, multiple }
  }
  return { native: nativeOf(workflow), width: side('width'), height: side('height'), presets: workflow.presets }
}

// contract:mgwf-manifest-native-size

test('MGWF-C-066.1 every entry of the shipped manifest, video entries included, states a native width and height, and the SD 1.5 image entries state 512 × 512', async () => {
  const manifest = shippedManifest()
  const stated = Object.fromEntries(MODES.map((mode) => [mode, manifestEntry(manifest, mode).native ?? null]))
  assert.deepEqual(
    stated,
    {
      text_to_image: NATIVE_SD15,
      text_to_video: NATIVE_SD15,
      image_to_image: NATIVE_SD15,
      image_to_video: NATIVE_SD15,
    },
    'value:mgwf.native.sd15 on every entry (the video entries render SD 1.5 frames too, SF-1)',
  )
  const problems = await nativeSizeProblemsOf(manifest, 'MGWF-C-066.1')
  assert.deepEqual(problems.filter((p) => p.problem === 'no_native_size'), [], 'the manifest check finds no entry without a native size')
})

test('MGWF-C-066.4 each shipped image entry lists square at its native size as default, portrait 512 × 768 and landscape 768 × 512: exactly value:mgwf.preset.image_sd15', async () => {
  const manifest = shippedManifest()
  for (const mode of IMAGE_MODES) assert.deepEqual(manifestEntry(manifest, mode).presets, SD15_PRESETS, `${mode}: value:mgwf.preset.image_sd15, square default`)
  const problems = await nativeSizeProblemsOf(manifest, 'MGWF-C-066.4')
  assert.deepEqual(problems.filter((p) => p.problem === 'presets_not_native'), [], 'the manifest check finds the presets follow the native size')
})

test('MGWF-C-066.5 the shipped text to image graph holds 512 × 512 at its width and height targets, the image to image graph holds it at its scale node, and the manifest check reports nothing', async () => {
  const manifest = shippedManifest()
  const t2i = manifestEntry(manifest, 'text_to_image')
  assert.deepEqual(graphSize(t2i), [512, 512], 'text to image: the default preset, not 1024 × 1024')
  const i2i = manifestEntry(manifest, 'image_to_image')
  assert.deepEqual(graphSize(i2i), [512, 512], 'image to image: width and height are mapped and hold the default preset')
  const scaleNode = i2i.mapping.width?.[0]?.[0] ?? ''
  assert.equal(i2i.graph[scaleNode]?.class_type, 'ImageScale', 'image to image maps its size to a scale node')
  const loadImage = i2i.mapping.input_image?.[0]?.[0]
  assert.deepEqual(i2i.graph[scaleNode]?.inputs.image, [loadImage, 0], 'the scale node scales the input image')
  assert.deepEqual(await nativeSizeProblemsOf(manifest, 'MGWF-C-066.5'), [], 'no problem on the shipped manifest')
})

test('MGWF-C-066.5 MGWF-C-002 the shipped image defaults and the image to video default are version 2 (their graphs changed) and text to video stays version 1', () => {
  const manifest = shippedManifest()
  const versions = Object.fromEntries(MODES.map((mode) => [mode, manifestEntry(manifest, mode).version]))
  assert.deepEqual(versions, { text_to_image: 2, text_to_video: 1, image_to_image: 2, image_to_video: 2 }, 'owner decision IMPL-SF-1')
})

test('MGWF-C-066.9 MGWF-C-066.1 the shipped image to video graph maps width and height to one scale node between the input image and its encoder, holding the landscape video default', () => {
  const i2v = manifestEntry(shippedManifest(), 'image_to_video')
  const scaleNode = i2v.mapping.width?.[0]?.[0] ?? ''
  assert.deepEqual(
    { width: i2v.mapping.width, height: i2v.mapping.height },
    { width: [[scaleNode, 'width']], height: [[scaleNode, 'height']] },
    'width and height are mapped, both to the same node',
  )
  assert.equal(i2v.graph[scaleNode]?.class_type, 'ImageScale', 'image to video maps its size to a scale node')
  const loadImage = i2v.mapping.input_image?.[0]?.[0]
  assert.deepEqual(i2v.graph[scaleNode]?.inputs.image, [loadImage, 0], 'the scale node scales the input image')
  const encoders = Object.values(i2v.graph).filter((node) => node.class_type === 'VAEEncode')
  assert.deepEqual(encoders.map((node) => node.inputs.pixels), [[scaleNode, 0]], 'the encoder reads the scaled image, so the size reaches the frames')
  const landscape = VIDEO_DEFAULT_PRESETS.find((preset) => preset.default)
  assert.deepEqual(graphSize(i2v), [landscape?.width, landscape?.height], 'the graph holds the default video preset, as the text to video graph does')
})

const entryVectors = loadMgwfVectors<{ manifest: string; changes: ManifestChange[] }, { problems: ManifestProblem[] }>('mgwf_manifest_entry')

for (const vector of entryVectors.cases.filter((c) => c.input.changes.length > 0)) {
  test(`MGWF-C-066.1 MGWF-C-066.4 MGWF-C-066.5 negative control on the shipped manifest: mgwf_manifest_entry/${vector.id} ${vector.note.replace(/^MGWF-C-[\d.]+ (negative(?:, the reported fault)?: )?/, '')}`, async () => {
    const changed = changedManifest(shippedManifest(), vector.input.changes)
    assert.deepEqual({ problems: await nativeSizeProblemsOf(changed, 'MGWF-C-066') }, vector.expect, 'reported for the changed entry only')
  })
}

// contract:mgwf-shipped-native-presets

test('MGWF-C-066.2 on the shipped manifest the text to image default lists exactly square 512 × 512 (default), portrait 512 × 768 and landscape 768 × 512, no side above 768', async (t) => {
  const t2i = workflowIn(await read(await shippedWorld(t), 'MGWF-C-066.2'), 'text_to_image', 'default.text_to_image')
  assert.deepEqual(t2i.presets, SD15_PRESETS, 'vector mgwf_presets/ps-001')
  for (const preset of t2i.presets ?? []) assert.ok(preset.width <= 768 && preset.height <= 768, `${preset.name} has no side above 768`)
})

test('MGWF-C-066.3 on the shipped manifest the image to image default lists the same three presets with square 512 × 512 as default', async (t) => {
  const i2i = workflowIn(await read(await shippedWorld(t), 'MGWF-C-066.3'), 'image_to_image', 'default.image_to_image')
  assert.deepEqual(i2i.presets, SD15_PRESETS, 'vector mgwf_presets/ps-011')
})

test('MGWF-C-066.9 the shipped text to image default reports native 512 × 512 and width and height on value:mgwf.image.side_range with value:mgwf.size.multiple', async (t) => {
  const t2i = workflowIn(await read(await shippedWorld(t), 'MGWF-C-066.9'), 'text_to_image', 'default.text_to_image')
  const [min, max] = MGWF_VALUES.imageSideRange
  const side = { supported: true, min, max, multiple: MGWF_VALUES.sizeMultiple }
  assert.deepEqual(sizeFacts(t2i), { native: NATIVE_SD15, width: side, height: side, presets: SD15_PRESETS })
})

test('MGWF-C-066.9 MGWF-C-066.1 the shipped video defaults report native 512 × 512 and keep value:mgwf.preset.video with landscape as default', async (t) => {
  const capabilities = await read(await shippedWorld(t), 'video defaults')
  for (const mode of VIDEO_MODES) {
    const video = workflowIn(capabilities, mode, `default.${mode}`)
    assert.deepEqual({ native: nativeOf(video), presets: video.presets }, { native: NATIVE_SD15, presets: VIDEO_DEFAULT_PRESETS }, `${mode}: vectors ps-002, ps-015`)
  }
})

/** Adds the built-in node types the shipped video graphs use that `fixtures/object-info.json` does not list, then has
 *  the daemon read the listing again, so the shipped image to video default reads ready as on a real ComfyUI. */
async function listShippedVideoNodes(w: WorkflowWorld): Promise<void> {
  const node = (input: Record<string, unknown[]>, output: string[], outputNode: boolean) => ({ input: { required: input }, output, output_node: outputNode })
  w.stub.serveListing(
    {
      ...objectInfo(),
      RepeatLatentBatch: node({ samples: ['LATENT'], amount: ['INT'] }, ['LATENT'], false),
      SaveAnimatedWEBP: node({ images: ['IMAGE'], filename_prefix: ['STRING'], fps: ['FLOAT'], lossless: ['BOOLEAN'], quality: ['INT'], method: [['default', 'fastest', 'slowest']] }, [], true),
    },
    w.install.dir,
  )
  const rechecked = await w.workflows.recheck()
  assert.ok(rechecked.status < 300, `the recheck answered ${rechecked.status}`)
  const i2v = workflowIn(await read(w, 'after the recheck'), 'image_to_video', 'default.image_to_video')
  assert.equal(i2v.readiness.state, 'ready', `precondition: the shipped image to video default is ready, read ${JSON.stringify(i2v.readiness)}`)
}

test('MGWF-C-066.9 a portrait preset picked on the shipped image to video default is written to its scale node and recorded', async (t) => {
  const w = await shippedWorld(t)
  await listShippedVideoNodes(w)
  const scaleNode = manifestEntry(shippedManifest(), 'image_to_video').mapping.width?.[0]?.[0] ?? ''
  assert.notEqual(scaleNode, '', 'the shipped image to video default maps its width to a node')
  const portrait = VIDEO_PRESETS.find((preset) => preset.name === 'portrait')
  assert.ok(portrait, 'value:mgwf.preset.video has a portrait preset')
  const input = asInput(pngImage(640, 640), 'still.png', 'image/png')
  const job = await submitToStub(w, { mode: 'image_to_video', prompt: 'fox', width: portrait.width, height: portrait.height }, input)
  assert.deepEqual(
    { recorded: [job.record.resolved.width, job.record.resolved.height], written: [inputOf(job.graph, scaleNode, 'width'), inputOf(job.graph, scaleNode, 'height')] },
    { recorded: [portrait.width, portrait.height], written: [portrait.width, portrait.height] },
    'the picked preset reaches the graph',
  )
})

test('MGWF-C-066.2 MGWF-C-066.9 MGWF-C-108 the event snapshot and a forwarding device’s read report the host’s native size and presets', async (t) => {
  const pair = await bootCapabilitiesPair({ manifest: SHIPPED })
  t.after(() => pair.stop())
  const host = workflowIn(await read(pair.host, 'host'), 'text_to_image', 'default.text_to_image')
  assert.deepEqual(sizeFacts(host).presets, SD15_PRESETS, 'precondition: the host reads the SD 1.5 presets')

  const events = pair.host.subscribe()
  const snapshot = await events.waitFor((e) => e.event === 'mgwf.capabilities' && e.data.change === 'snapshot', 'the snapshot')
  const fromSnapshot = workflowIn(snapshot.data.capabilities as WorkflowCapabilitiesAnswer, 'text_to_image', 'default.text_to_image')
  assert.deepEqual(sizeFacts(fromSnapshot), { ...sizeFacts(host), native: NATIVE_SD15 }, 'the first snapshot a subscriber receives')

  const forwarded = await pair.forwarderWorkflows.capabilities()
  assert.equal(forwarded.status, 200, `F's read answered ${forwarded.status} ${JSON.stringify(forwarded.body).slice(0, 300)}`)
  const onDevice = workflowIn(forwarded.body, 'text_to_image', 'default.text_to_image')
  assert.deepEqual(sizeFacts(onDevice), { ...sizeFacts(host), native: NATIVE_SD15 }, "F reads the host's native size and presets")
})

// contract:mgwf-shipped-default-size

function shippedSize(job: RanJob): { recorded: [unknown, unknown]; written: [unknown, unknown] } {
  return {
    recorded: [job.record.resolved.width, job.record.resolved.height],
    written: [inputOf(job.graph, '5', 'width'), inputOf(job.graph, '5', 'height')],
  }
}

const sized = (width: number, height: number) => ({ recorded: [width, height], written: [width, height] })

test('MGWF-C-066.6 a text to image job with no size on the shipped default is accepted, written 512 × 512 at node 5 and recorded 512 × 512', async (t) => {
  const job = await submitToStub(await shippedWorld(t), { mode: 'text_to_image', prompt: 'fox' })
  assert.deepEqual(shippedSize(job), sized(512, 512), 'vector mgwf_size/sz-012')
})

test('MGWF-C-066.7 an explicit 1024 × 1024 on the shipped default is accepted, not reduced to the native size, written and recorded 1024 × 1024', async (t) => {
  const job = await submitToStub(await shippedWorld(t), { mode: 'text_to_image', prompt: 'fox', width: 1024, height: 1024 })
  assert.deepEqual(shippedSize(job), sized(1024, 1024), 'vector mgwf_size/sz-027')
})

test('MGWF-C-066.8 width 768 alone and height 768 alone on the shipped default each resolve to 768 × 768 from the square default preset', async (t) => {
  const w = await shippedWorld(t)
  assert.deepEqual(shippedSize(await submitToStub(w, { mode: 'text_to_image', prompt: 'fox', width: 768 })), sized(768, 768), 'width_only, vector sz-028')
  assert.deepEqual(shippedSize(await submitToStub(w, { mode: 'text_to_image', prompt: 'fox', height: 768 })), sized(768, 768), 'height_only, vector sz-029')
})

test('MGWF-C-066.6 MGWF-C-066.7 the API pass: a remote-access credential with media:generate gets 512 × 512 with no size and 1024 × 1024 when asked', async (t) => {
  const w = await shippedWorld(t)
  const caller = remoteCaller(t, w, ['media:generate'])
  const submitRemote = async (body: Record<string, unknown>): Promise<RanJob> => {
    const before = w.stub.prompts.length
    const answer = await caller.call<{ id: string }>('POST', '/api/v1/media-generation/jobs', { mode: 'text_to_image', prompt: 'fox', origin: apiOrigin(`remote-${before}`), ...body })
    assert.ok(answer.status < 300 && typeof answer.body.id === 'string', `the remote submission answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
    await w.stub.waitForPrompts(before + 1)
    return { id: answer.body.id, record: await jobRecord(w, answer.body.id), graph: w.stub.prompts[before].graph as Graph, prompt: before }
  }
  assert.deepEqual(shippedSize(await submitRemote({})), sized(512, 512), 'no size: the native default')
  assert.deepEqual(shippedSize(await submitRemote({ width: 1024, height: 1024 })), sized(1024, 1024), 'an explicit size is honoured')
})
