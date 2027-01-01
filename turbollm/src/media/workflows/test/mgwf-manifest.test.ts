// The release checks of the shipped default workflows (MGWF-C-004; checks.md contract:mgwf-manifest-built-in-nodes,
// contract:mgwf-manifest-licences, contract:mgwf-manifest-matches-decision-record, measure:mgwf-defaults-ready-on-
// target-comfyui, measure:mgwf-default-vram). The contracts read the shipped manifest
// (turbollm/src/media/workflows/manifest/default-workflows.json), the built-in listing it names and the decision
// record (docs/decisions/media-generation-workflows-defaults.md, format in test-support/dr-manifest-checks.ts); they
// stay red until the owner decides the default models (SF-27). Each carries its negative control over the fixtures.
// The two measures need the reference machine and a 12 GiB GPU and run only with MGWF_REFERENCE_COMFYUI set.
import assert from 'node:assert/strict'
import { existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  builtInNodeProblems,
  builtInNodeTypes,
  fixtureNodeTypes,
  licenceProblems,
  parseDecisionRecord,
  readDecisionRecord,
  readManifest,
  recordFor,
  recordMismatches,
  DECISION_RECORD, SHIPPED_MANIFEST,
} from './test-support/dr-manifest-checks'
import { readCapabilities, worldFor } from './test-support/dr-world-steps'
import { fixtureGraph, fixtureManifest, type Manifest, MODES } from './test-support/mgwf-spec'
import { workflowIn } from './test-support/workflow-client'

const REFERENCE_COMFYUI = process.env.MGWF_REFERENCE_COMFYUI ?? ''
const REFERENCE_COMFYUI_DIR = process.env.MGWF_REFERENCE_COMFYUI_DIR ?? ''
const VRAM_GIB = 12
const GIB = 1024 ** 3

const signedRecord = (): boolean => existsSync(DECISION_RECORD) && readDecisionRecord().signOff !== null

test('MGWF-C-004.2 every node type of the shipped defaults is in the target ComfyUI version’s built-in listing, and every mapping target names a node and input of its graph', () => {
  const manifest = readManifest(SHIPPED_MANIFEST)
  assert.deepEqual(MODES.map((mode) => manifest.defaults.some((e) => e.id === `default.${mode}`)), [true, true, true, true], 'one default per mode')
  assert.deepEqual(builtInNodeProblems(manifest, builtInNodeTypes(manifest, SHIPPED_MANIFEST)), [], 'no node type outside the built-in listing')
})

test('MGWF-C-004.2 negative control: the built-in node check reports MgwfUltraSharpen when t2i-custom-node.json replaces the text to image graph', () => {
  const manifest = fixtureManifest('manifest-v1.json')
  assert.deepEqual(builtInNodeProblems(manifest, fixtureNodeTypes()), [], 'control: the fixture manifest passes')
  const substituted = withTextToImageGraph(manifest, 't2i-custom-node.json')
  const problems = builtInNodeProblems(substituted, fixtureNodeTypes())
  assert.ok(problems.some((p) => p.includes('MgwfUltraSharpen')), `MgwfUltraSharpen is reported: ${JSON.stringify(problems)}`)
})

test('MGWF-C-004.3 every model file of the shipped manifest names a licence on the decision record’s list of open, redistributable licences', () => {
  const manifest = readManifest(SHIPPED_MANIFEST)
  const record = readDecisionRecord()
  assert.ok(record.allowedLicences.length > 0, 'the decision record lists its allowed licences')
  assert.deepEqual(licenceProblems(manifest, record.allowedLicences), [], 'every licence is on the list')
})

test('MGWF-C-004.3 negative control: a manifest with one licence changed to a name not on the list fails naming that file', () => {
  const manifest = fixtureManifest('manifest-v1.json')
  const allowed = parseDecisionRecord(recordFor(manifest)).allowedLicences
  assert.deepEqual(licenceProblems(manifest, allowed), [], 'control: the fixture manifest passes')
  const changed = structuredClone(manifest)
  changed.defaults[1].models[0].licence = 'Proprietary-Research-Only'
  const problems = licenceProblems(changed, allowed)
  assert.equal(problems.length, 1, `exactly one problem: ${JSON.stringify(problems)}`)
  assert.match(problems[0], new RegExp(changed.defaults[1].models[0].name.replace(/\./g, '\\.')), 'the problem names the file')
})

test('MGWF-C-004.5 the shipped manifest’s model files, licences and ComfyUI version equal the decision record’s, and the record carries the owner’s sign-off', { skip: !signedRecord() && 'the owner has not signed the decision record for the default models' }, () => {
  const manifest = readManifest(SHIPPED_MANIFEST)
  const record = readDecisionRecord()
  assert.deepEqual(recordMismatches(manifest, record), [], 'manifest and decision record agree')
  assert.ok(record.signOff && record.signOff.name.length > 0, 'the sign-off names the owner')
})

test('MGWF-C-004.5 negative controls: a missing record, a record without sign-off and a manifest with one extra file each fail', () => {
  const manifest = fixtureManifest('manifest-v1.json')
  assert.deepEqual(recordMismatches(manifest, parseDecisionRecord(recordFor(manifest))), [], 'control: a matching signed record passes')
  assert.throws(() => readDecisionRecord(join(SHIPPED_MANIFEST, '..', 'no-such-record.md')), /no decision record/, 'a missing record fails')
  const unsigned = recordMismatches(manifest, parseDecisionRecord(recordFor(manifest, { signed: false })))
  assert.deepEqual(unsigned, ['the decision record carries no owner sign-off'], 'a record without sign-off fails')
  const extra = structuredClone(manifest)
  extra.defaults[0].models.push({ ...extra.defaults[0].models[0], name: 'mgwf_extra.safetensors' })
  const mismatches = recordMismatches(extra, parseDecisionRecord(recordFor(manifest)))
  assert.deepEqual(mismatches, ['mgwf_extra.safetensors is in the manifest but not in the decision record'], 'a manifest with one extra file fails')
})

test('MGWF-C-004.1 measure: on the reference ComfyUI with no custom nodes each shipped default reads ready, and models_missing naming exactly a removed file', { skip: !REFERENCE_COMFYUI && 'a measure on the reference machine: set MGWF_REFERENCE_COMFYUI' }, async (t) => {
  assert.ok(REFERENCE_COMFYUI, 'MGWF-C-004.1 is a measure on the desktop reference machine: set MGWF_REFERENCE_COMFYUI to its ComfyUI address (and MGWF_REFERENCE_COMFYUI_DIR to its install folder) with every shipped model file present')
  const manifest = readManifest(SHIPPED_MANIFEST)
  const w = await worldFor(t, { manifest: SHIPPED_MANIFEST, comfy: 'stopped', models: 'none', comfyAddress: () => REFERENCE_COMFYUI })
  const read = await readCapabilities(w, 'MGWF-C-004.1')
  for (const mode of MODES) assert.equal(workflowIn(read, mode, `default.${mode}`).readiness.state, 'ready', `${mode}: ready with every file present`)
  assert.ok(REFERENCE_COMFYUI_DIR, 'the removal half needs MGWF_REFERENCE_COMFYUI_DIR, the reference ComfyUI install folder')
  for (const mode of MODES) {
    const model = manifest.defaults.find((e) => e.id === `default.${mode}`)?.models[0]
    assert.ok(model, `${mode}: the default uses a model file`)
    const path = join(REFERENCE_COMFYUI_DIR, 'models', model.folder_kind, model.name)
    assert.ok(existsSync(path), `${path} is present`)
    renameSync(path, `${path}.mgwf-removed`)
    try {
      assert.ok((await w.workflows.recheck()).status < 300, 'the recheck is accepted')
      const missing = workflowIn(await readCapabilities(w, mode), mode, `default.${mode}`).readiness
      assert.deepEqual({ state: missing.state, models: missing.missingModels }, { state: 'models_missing', models: [{ name: model.name, folderKind: model.folder_kind }] }, `${mode}: exactly the removed file`)
    } finally {
      renameSync(`${path}.mgwf-removed`, path)
    }
  }
})

test('MGWF-C-004.4 measure: each shipped default renders its default size (and default length) on a 12 GiB GPU without running out of memory', { skip: !REFERENCE_COMFYUI && 'a measure on the reference machine: set MGWF_REFERENCE_COMFYUI' }, async () => {
  assert.ok(REFERENCE_COMFYUI, `MGWF-C-004.4 is a measure on a GPU with ${VRAM_GIB} GiB (or ComfyUI capped to it): set MGWF_REFERENCE_COMFYUI to that ComfyUI's address with every shipped model file present`)
  const manifest = readManifest(SHIPPED_MANIFEST)
  const stats = (await (await fetch(`${REFERENCE_COMFYUI}/system_stats`, { signal: AbortSignal.timeout(30_000) })).json()) as { devices?: { vram_total?: number }[] }
  const vram = stats.devices?.[0]?.vram_total ?? Number.POSITIVE_INFINITY
  assert.ok(vram <= (VRAM_GIB + 0.5) * GIB, `the reference GPU reports ${vram} bytes; it must have, or be capped to, ${VRAM_GIB} GiB`)
  for (const entry of manifest.defaults) {
    const outcome = await renderOnReference(entry.graph, entry.mapping.prompt ?? [])
    assert.equal(outcome.status, 'success', `${entry.id}: ${outcome.status} ${outcome.messages}`)
    assert.doesNotMatch(outcome.messages, /out of memory|OutOfMemory|OOM/i, `${entry.id}: no out-of-memory error`)
  }
})

function withTextToImageGraph(manifest: Manifest, graphFile: string): Manifest {
  const copy = structuredClone(manifest)
  const entry = copy.defaults.find((e) => e.id === 'default.text_to_image')
  assert.ok(entry, 'the fixture manifest has a text to image default')
  entry.graph = fixtureGraph(graphFile)
  return copy
}

/** Queues a default graph (prompt filled) on the reference ComfyUI and waits for its history entry. */
async function renderOnReference(graph: Manifest['defaults'][number]['graph'], promptTargets: [string, string][]): Promise<{ status: string; messages: string }> {
  const prompt = structuredClone(graph)
  for (const [nodeId, input] of promptTargets) prompt[nodeId].inputs[input] = 'a red fox in snow'
  const queued = (await (
    await fetch(`${REFERENCE_COMFYUI}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt }),
      signal: AbortSignal.timeout(30_000),
    })
  ).json()) as { prompt_id?: string; error?: unknown }
  assert.ok(queued.prompt_id, `the reference ComfyUI refused the graph: ${JSON.stringify(queued)}`)
  const deadline = Date.now() + 30 * 60_000
  while (Date.now() < deadline) {
    const history = (await (await fetch(`${REFERENCE_COMFYUI}/history/${queued.prompt_id}`, { signal: AbortSignal.timeout(30_000) })).json()) as Record<
      string,
      { status?: { status_str?: string; completed?: boolean; messages?: unknown[] } }
    >
    const status = history[queued.prompt_id]?.status
    if (status?.completed || status?.status_str === 'error') return { status: status.status_str ?? 'unknown', messages: JSON.stringify(status.messages ?? []) }
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  return { status: 'timeout', messages: 'no history entry within 30 minutes' }
}
