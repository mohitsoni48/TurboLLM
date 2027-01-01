// The workflow capabilities read every client, linked device and consumer sub-feature uses (MGWF-C-060, MGWF-C-061.1,
// MGWF-C-045.2; checks.md contract:mgwf-capabilities-read, flow:mgwf-capabilities-forwarded, flow:mgwf-capabilities-push).
// Kept in its own file so the read route, its event and `@contract/media-workflows` can land first (plan section 5):
// media-generation/chat's generation panel consumes them.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { srcPath } from '../../test/test-support/seam'
import { bootCapabilitiesPair, HOST_MACHINE } from './test-support/capabilities-pair'
import { FIELDS, fixtureManifest, IMAGE_PRESETS, IMAGE_PRESETS_SD15, MGWF_VALUES, mgwfFixtureBytes, MODES, NATIVE_SD15, VIDEO_PRESETS } from './test-support/mgwf-spec'
import { ModelHost } from './test-support/model-host'
import { type WorkflowCapabilitiesAnswer, type WorkflowCapabilityAnswer, workflowIn } from './test-support/workflow-client'
import { bootWorkflowWorld, modelNamed, type WorkflowWorld, type WorkflowWorldOptions } from './test-support/workflow-world'

async function world(t: TestContext, options: WorkflowWorldOptions = {}): Promise<WorkflowWorld> {
  const w = await bootWorkflowWorld(options)
  t.after(() => w.stop())
  return w
}

async function read(w: WorkflowWorld, what: string): Promise<WorkflowCapabilitiesAnswer> {
  const answer = await w.workflows.capabilities()
  assert.equal(answer.status, 200, `${what}: GET /api/v1/media-generation/workflows/capabilities answered ${answer.status} ${JSON.stringify(answer.body)}`)
  return answer.body
}

/** Imports t2i-basic.json for text to image as "No steps", its proposal without the steps mapping. */
async function importNoSteps(w: WorkflowWorld): Promise<string> {
  const imported = await w.workflows.importFile(mgwfFixtureBytes('graphs/t2i-basic.json'), 'no steps.json')
  assert.equal(imported.status, 200, `the import answered ${imported.status} ${JSON.stringify(imported.body)}`)
  const mapping = { ...imported.body.proposals.text_to_image, steps: [] }
  const saved = await w.workflows.saveImport(imported.body.importId, { mode: 'text_to_image', name: 'No steps', mapping })
  assert.equal(saved.status, 200, `the save answered ${saved.status} ${JSON.stringify(saved.body)}`)
  return saved.body.id
}

test('MGWF-C-060.1 the capabilities read returns four modes, each with an active workflow ID and its selectable workflows with ID, name, version, kind and readiness', async (t) => {
  const w = await world(t)
  const capabilities = await read(w, 'MGWF-C-060.1')
  assert.deepEqual(Object.keys(capabilities.modes).sort(), [...MODES].sort(), 'exactly the four modes')
  assert.equal(capabilities.host, null, 'read on the media host itself')
  const manifest = fixtureManifest('manifest-v1.json')
  for (const mode of MODES) {
    const modeRead = capabilities.modes[mode]
    assert.equal(modeRead.active, `default.${mode}`, `${mode}: the default is active on a fresh install`)
    const ids = modeRead.workflows.map((wf) => wf.id)
    assert.ok(ids.includes(modeRead.active), `${mode}: the active workflow is among the selectable ones`)
    const entry = manifest.defaults.find((d) => d.id === `default.${mode}`)
    const listed = workflowIn(capabilities, mode, `default.${mode}`)
    assert.deepEqual(
      { kind: listed.kind, name: listed.name, version: listed.version, readiness: listed.readiness.state },
      { kind: 'default', name: entry?.name, version: entry?.version, readiness: 'ready' },
      `${mode}: the default's ID, kind, name, version and readiness`,
    )
  }
})

test('MGWF-C-060.1 the test manifest’s default text to image workflow reports native 512 × 512, width and height on the image side range with multiple 16, and the presets it lists (value:mgwf.preset.image_sd15, square default)', async (t) => {
  const w = await world(t)
  const t2i = workflowIn(await read(w, 'MGWF-C-060.1'), 'text_to_image', 'default.text_to_image')
  const [low, high] = MGWF_VALUES.imageSideRange
  assert.deepEqual((t2i as WorkflowCapabilityAnswer & { native?: unknown }).native, NATIVE_SD15, 'the native size the manifest entry states')
  for (const side of ['width', 'height'] as const) {
    assert.deepEqual(
      pick(t2i.fields[side], ['supported', 'min', 'max', 'multiple']),
      { supported: true, min: low, max: high, multiple: MGWF_VALUES.sizeMultiple },
      `${side} is supported on value:mgwf.image.side_range with value:mgwf.size.multiple`,
    )
  }
  assert.deepEqual(t2i.presets, IMAGE_PRESETS_SD15.map((p) => ({ ...p, default: p.name === 'square' })), 'vector mgwf_presets/ps-001: as manifest-v1 lists them')
})

test('MGWF-C-061.1 the default text to video workflow lists the three video presets with landscape as default and its frames per second', async (t) => {
  const w = await world(t)
  const t2v = workflowIn(await read(w, 'MGWF-C-061.1'), 'text_to_video', 'default.text_to_video')
  assert.deepEqual(t2v.presets, VIDEO_PRESETS.map((p) => ({ ...p, default: p.name === 'landscape' })), 'value:mgwf.preset.video, landscape default')
  assert.deepEqual(t2v.frames, { fps: MGWF_VALUES.defaultFps, rule: { multiple: 4, offset: 1 } }, 'frames per second and frame rule')
  assert.deepEqual(
    pick(t2v.fields.length, ['supported', 'min', 'max', 'default']),
    { supported: true, min: MGWF_VALUES.videoLengthS[0], max: MGWF_VALUES.videoLengthS[1], default: MGWF_VALUES.videoLengthDefaultS },
    'length from value:mgwf.default.video_length_s (SF-34: from the Values table, the manifest gives no range)',
  )
})

test('MGWF-C-045.2 an imported workflow without a steps mapping is read with steps unsupported, and every workflow lists all eight fields', async (t) => {
  const w = await world(t)
  const id = await importNoSteps(w)
  const capabilities = await read(w, 'MGWF-C-045.2')
  const noSteps = workflowIn(capabilities, 'text_to_image', id)
  assert.deepEqual(noSteps.fields.steps, { supported: false }, 'steps is unsupported')
  for (const field of ['prompt', 'negative_prompt', 'width', 'height', 'seed'] as const) {
    assert.equal(noSteps.fields[field]?.supported, true, `${field} stays supported`)
  }
  const fromFile = noSteps.fields.seed
  assert.deepEqual(pick(fromFile, ['min', 'max']), { min: MGWF_VALUES.seedRange[0], max: MGWF_VALUES.seedRange[1] }, 'the seed range')
  for (const mode of MODES) {
    for (const workflow of capabilities.modes[mode].workflows) assertEightFields(workflow, mode)
  }
})

function assertEightFields(workflow: WorkflowCapabilityAnswer, mode: string): void {
  assert.deepEqual(Object.keys(workflow.fields).sort(), [...FIELDS].sort(), `${mode} ${workflow.id}: all eight fields`)
  for (const field of FIELDS) assert.equal(typeof workflow.fields[field].supported, 'boolean', `${mode} ${workflow.id} ${field}: a supported flag`)
}

test('MGWF-C-060.3 a device forwarding to this media host reads the host’s capabilities, not its own, and reads the host as unreachable while the link is cut', async (t) => {
  const pair = await bootCapabilitiesPair()
  t.after(() => pair.stop())
  const imported = await pair.host.workflows.importAndSave(mgwfFixtureBytes('graphs/t2v-basic.json'), 'my video.json', {
    mode: 'text_to_video',
    name: 'My video',
  })
  assert.equal(imported.status, 200, `the import on H answered ${imported.status} ${JSON.stringify(imported.body)}`)
  const chosen = await pair.host.workflows.chooseActive('text_to_video', imported.body.id)
  assert.equal(chosen.status < 300, true, `choosing on H answered ${chosen.status}`)

  const host = await read(pair.host, 'MGWF-C-060.3 host')
  const device = await pair.forwarderWorkflows.capabilities()
  assert.equal(device.status, 200, `F's read answered ${device.status} ${JSON.stringify(device.body)}`)
  assert.equal(device.body.host, HOST_MACHINE, "F's read names the media host")
  assert.deepEqual(device.body.modes, host.modes, "F's read equals H's in every mode")
  assert.equal(workflowIn(device.body, 'text_to_image', 'default.text_to_image').version, 1, "H's version 1, not F's own manifest's version 2")

  pair.proxy.cut()
  const cut = await pair.forwarderWorkflows.capabilities()
  assert.deepEqual(
    { status: cut.status, code: (cut.body as unknown as { error?: { code?: string } }).error?.code },
    { status: 503, code: 'forward_unreachable' },
    'with the link cut F reports the host unreachable rather than local values',
  )
})

test('MGWF-C-060.4 after the active workflow changes, subscribers on the host and on a forwarding device receive the new capabilities without polling', async (t) => {
  const pair = await bootCapabilitiesPair()
  t.after(() => pair.stop())
  const imported = await pair.host.workflows.importAndSave(mgwfFixtureBytes('graphs/t2v-basic.json'), 'my video.json', {
    mode: 'text_to_video',
    name: 'My video',
  })
  assert.equal(imported.status, 200, `the import answered ${imported.status} ${JSON.stringify(imported.body)}`)
  const onHost = pair.host.subscribe()
  const onDevice = pair.forwarder.subscribe()
  await Promise.all([onHost.opened, onDevice.opened])
  for (const [name, log] of [['H', onHost], ['F', onDevice]] as const) {
    const first = await log.waitFor((e) => e.event === 'mgwf.capabilities', `${name}: the capabilities snapshot`)
    assert.equal(first.data.change, 'snapshot', `${name}: the first capabilities event is the snapshot`)
    const names = log.events.map((e) => e.event)
    assert.ok(names.indexOf('mgen.snapshot') < names.indexOf('mgwf.capabilities'), `${name}: sent right after mgen.snapshot`)
  }

  const chosen = await pair.host.workflows.chooseActive('text_to_video', imported.body.id)
  assert.equal(chosen.status < 300, true, `choosing answered ${chosen.status}`)
  for (const [name, log] of [['H', onHost], ['F', onDevice]] as const) {
    const change = await log.waitFor(
      (e) => e.event === 'mgwf.capabilities' && e.data.change === 'active',
      `${name}: the active change`,
    )
    const capabilities = change.data.capabilities as WorkflowCapabilitiesAnswer
    assert.equal(capabilities.modes.text_to_video.active, imported.body.id, `${name}: the new active workflow, whole read`)
  }
})

test('MGWF-C-060.5 while the previous default version is in effect the read reports it with the newer version waiting, and reports the change when the newer one takes effect', async (t) => {
  const modelHost = await new ModelHost().start()
  t.after(() => modelHost.stop())
  const v1 = await bootWorkflowWorld({ manifest: 'manifest-v1.json' })
  t.after(() => v1.stop())
  const lora = modelNamed('mgwf_detail_lora.safetensors')
  assert.equal(v1.install.has(lora), false, 'precondition: the LoRA is absent')
  assert.equal((await v1.workflows.capabilities()).status, 200, 'precondition: version 1 read once, so it was in effect')
  const w = await v1.reboot({ manifest: 'manifest-v2-new-model.json' })
  t.after(() => w.stop())

  const events = w.subscribe()
  const snapshot = await events.waitFor((e) => e.event === 'mgwf.capabilities' && e.data.change === 'snapshot', 'the snapshot')
  const before = workflowIn(snapshot.data.capabilities as WorkflowCapabilitiesAnswer, 'text_to_image', 'default.text_to_image')
  assert.deepEqual(
    { version: before.version, waiting: before.waiting && { version: before.waiting.version, state: before.waiting.readiness.state } },
    { version: 1, waiting: { version: 2, state: 'models_missing' } },
    'version 1 in effect, version 2 waiting for its models',
  )
  assert.deepEqual(before.waiting?.readiness.missingModels, [{ name: lora.name, folderKind: lora.folder_kind }], 'version 2 lists the LoRA')

  const offer = await w.workflows.downloadOffer('text_to_image')
  assert.equal(offer.status, 200, `the offer answered ${offer.status} ${JSON.stringify(offer.body)}`)
  const accepted = await w.workflows.downloadAccept('text_to_image', offer.body.key)
  assert.equal(accepted.status < 300, true, `the accept answered ${accepted.status} ${JSON.stringify(accepted.body)}`)
  const change = await events.waitFor(
    (e) => e.event === 'mgwf.capabilities' && e.data.change === 'version_in_effect',
    'the version in effect change',
    60_000,
  )
  const after = workflowIn(change.data.capabilities as WorkflowCapabilitiesAnswer, 'text_to_image', 'default.text_to_image')
  assert.deepEqual({ version: after.version, waiting: after.waiting }, { version: 2, waiting: null }, 'version 2 in effect, nothing waiting')
})

/** t2i-basic.json with its latent size set to `width` x `height`, as bytes of an API-format file. */
function t2iSized(width: number, height: number): Buffer {
  const graph = JSON.parse(mgwfFixtureBytes('graphs/t2i-basic.json').toString('utf8'))
  graph['5'].inputs.width = width
  graph['5'].inputs.height = height
  return Buffer.from(JSON.stringify(graph))
}

async function importWithSideMaximum(w: WorkflowWorld, name: string, bytes: Buffer, max: number): Promise<string> {
  const ranges = { width: { max }, height: { max } }
  const saved = await w.workflows.importAndSave(bytes, `${name}.json`, { mode: 'text_to_image', name, ranges, multiple: 16 })
  assert.equal(saved.status, 200, `saving ${name} answered ${saved.status} ${JSON.stringify(saved.body)}`)
  return saved.body.id
}

test('MGWF-C-061.2 an imported image workflow with a width and height maximum of 768 lists presets that each fit 768 and keep the preset aspect within one multiple, its file size 768 x 528 the default', async (t) => {
  const w = await world(t)
  const id = await importWithSideMaximum(w, 'Narrow 768', t2iSized(768, 528), 768)
  const presets = workflowIn(await read(w, 'MGWF-C-061.2'), 'text_to_image', id).presets
  assert.deepEqual(presets, [
    { name: 'square', width: 768, height: 768, default: false },
    { name: 'portrait', width: 528, height: 768, default: false },
    { name: 'landscape', width: 768, height: 528, default: true },
  ], 'vector mgwf_presets/ps-003')
  for (const preset of presets ?? []) {
    const standard = IMAGE_PRESETS.find((p) => p.name === preset.name) as { width: number; height: number }
    const scaledHeight = (preset.width * standard.height) / standard.width
    assert.ok(Math.abs(scaledHeight - preset.height) <= MGWF_VALUES.sizeMultiple, `${preset.name} keeps its aspect within one multiple`)
  }
})

test('MGWF-C-061.3 an imported image workflow with a maximum of 760 and multiple 16 lists the square preset as 752 x 752 and no preset side above 760', async (t) => {
  const w = await world(t)
  const id = await importWithSideMaximum(w, 'Narrow 760', mgwfFixtureBytes('graphs/t2i-basic.json'), 760)
  const presets = workflowIn(await read(w, 'MGWF-C-061.3'), 'text_to_image', id).presets
  assert.deepEqual(presets, [
    { name: 'square', width: 752, height: 752, default: true },
    { name: 'portrait', width: 528, height: 752, default: false },
    { name: 'landscape', width: 752, height: 528, default: false },
  ], 'vector mgwf_presets/ps-009: the file size 1024 x 1024 fits no preset, so square is the default')
  for (const preset of presets ?? []) assert.ok(preset.width <= 760 && preset.height <= 760, `${preset.name} stays within 760`)
})

test('MGWF-C-060.1 the contract types of the read are published as turbollm/src/contract/media-workflows.ts for the web UI and media-generation/chat', () => {
  const path = srcPath('contract/media-workflows.ts')
  assert.ok(existsSync(path), 'turbollm/src/contract/media-workflows.ts (@contract/media-workflows) does not exist yet')
  const source = readFileSync(path, 'utf8')
  for (const name of ['WorkflowMode', 'WorkflowField', 'ReadinessState', 'WorkflowCapabilities', 'ModeCapabilities', 'WorkflowCapability', 'FieldCapability', 'SizePreset', 'Readiness']) {
    assert.match(source, new RegExp(`export (type|interface) ${name}\\b`), `exports ${name}`)
  }
})

function pick(value: object | undefined, keys: string[]): Record<string, unknown> {
  const source = (value ?? {}) as Record<string, unknown>
  return Object.fromEntries(keys.map((key) => [key, source[key]]))
}
