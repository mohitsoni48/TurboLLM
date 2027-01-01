// Importing a workflow file: listing, the name rule and the per-mode limit, and the refusals of broken, oversized
// and hostile files (MGWF-C-040, MGWF-C-041.1, MGWF-C-042; checks.md flow:mgwf-import-text-to-image (daemon half),
// contract:mgwf-import-limits-and-names, contract:mgwf-import-file-refusals, measure:mgwf-import-hostile-files).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  bootWorld,
  graphBytes,
  importSaved,
  problemNamed,
  problemsOf,
  readCapabilities,
  storedImports,
} from './test-support/is-workflow-jobs'
import { largeFiles, MGWF_VALUES, mgwfFixtureBytes, MODES } from './test-support/mgwf-spec'
import { workflowIn } from './test-support/workflow-client'
import type { WorkflowWorld } from './test-support/workflow-world'

const T2I = 'text_to_image' as const
const NAME_REFUSAL = { mode: T2I, max: MGWF_VALUES.nameMaxChars }

test('MGWF-C-040.1 a valid API-format file imported for text to image is listed under text to image only, at version 1 with its readiness', async (t) => {
  const w = await bootWorld(t)
  const saved = await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: 'fox portrait' }, 'fox portrait.json')
  assert.deepEqual({ kind: saved.kind, mode: saved.mode, version: saved.version }, { kind: 'imported', mode: T2I, version: 1 }, 'the saved record')
  const read = await readCapabilities(w, 'MGWF-C-040.1')
  const listed = workflowIn(read, T2I, saved.id)
  assert.deepEqual(
    { name: listed.name, version: listed.version, kind: listed.kind, readiness: listed.readiness.state },
    { name: 'fox portrait', version: 1, kind: 'imported', readiness: 'ready' },
    'listed under text to image, selectable, ready (every model of t2i-basic is in comfy-install)',
  )
  for (const mode of MODES.filter((m) => m !== T2I)) {
    assert.equal(read.modes[mode].workflows.some((wf) => wf.id === saved.id), false, `not listed under ${mode}`)
  }
  assert.deepEqual(storedImports(w).length, 1, 'one record stored')
})

test('MGWF-C-040.2 the import answer prefills the name with the file name without its extension', async (t) => {
  const w = await bootWorld(t)
  const imported = await w.workflows.importFile(graphBytes('t2i-basic.json'), 'fox portrait.json')
  assert.equal(imported.status, 200, `the import answered ${imported.status} ${JSON.stringify(imported.body).slice(0, 300)}`)
  assert.equal(imported.body.name, 'fox portrait', 'vector mgwf_import_name/in-001')
  const bare = await w.workflows.importFile(graphBytes('t2i-basic.json'), 'foxflow')
  assert.equal(bare.body.name, 'foxflow', 'vector in-002: a file name with no extension')
  assert.deepEqual(storedImports(w), [], 'an import that is not saved stores nothing')
})

test('MGWF-C-040.3 the 21st import into text to image is refused with the limit message naming the mode and 20, and stores nothing', async (t) => {
  const w = await bootWorld(t)
  for (let n = 1; n <= MGWF_VALUES.importMaxPerMode; n++) await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: `Flow ${n}` })
  assert.equal(storedImports(w).length, MGWF_VALUES.importMaxPerMode, 'precondition: twenty imported workflows stored (vector in-004 kept the 20th)')
  const refused = await w.workflows.importAndSave(graphBytes('t2i-basic.json'), 'Twenty-first.json', { mode: T2I, name: 'Twenty-first' })
  assert.deepEqual(
    problemNamed(refused, 'mgwf.import.error.limit', 'MGWF-C-040.3'),
    { mode: T2I, max: MGWF_VALUES.importMaxPerMode },
    'vector in-003: params mode and value:mgwf.import.max_per_mode',
  )
  assert.equal(storedImports(w).length, MGWF_VALUES.importMaxPerMode, 'no 21st record stored')
  const read = await readCapabilities(w, 'MGWF-C-040.3')
  assert.equal(read.modes[T2I].workflows.filter((wf) => wf.kind === 'imported').length, MGWF_VALUES.importMaxPerMode, 'twenty imported listed')
  const otherMode = await w.workflows.importAndSave(graphBytes('t2v-basic.json'), 'video.json', { mode: 'text_to_video', name: 'Video' })
  assert.equal(otherMode.status, 200, `the limit is per mode: a text to video import answered ${otherMode.status}`)
})

test('MGWF-C-040.4 a name already used in the mode, the default’s name, an empty name and an 81-character name are refused with the name message; 80 characters and the same name in another mode are kept', async (t) => {
  const w = await bootWorld(t)
  await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: 'My flow' })
  const refusedNames = [
    ['My flow', 'in-005'],
    ['TurboLLM text to image', 'in-006'],
    ['n'.repeat(MGWF_VALUES.nameMaxChars + 1), 'in-008'],
    ['', 'in-010'],
  ] as const
  for (const [name, vector] of refusedNames) {
    const before = storedImports(w)
    const refused = await w.workflows.importAndSave(graphBytes('t2i-basic.json'), 'fox portrait.json', { mode: T2I, name })
    assert.deepEqual(problemNamed(refused, 'mgwf.import.error.name', `${vector} "${name.slice(0, 20)}"`), NAME_REFUSAL, `${vector}: params`)
    assert.deepEqual(storedImports(w), before, `${vector}: nothing stored`)
  }
  const longest = await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: 'n'.repeat(MGWF_VALUES.nameMaxChars) })
  assert.equal(longest.name.length, MGWF_VALUES.nameMaxChars, 'in-009: 80 characters kept')
  const otherMode = await importSaved(w, graphBytes('t2v-basic.json'), { mode: 'text_to_video', name: 'My flow' })
  assert.equal(otherMode.mode, 'text_to_video', 'in-007: a name is unique within its mode only')
})

test('MGWF-C-040.5 names differing only in letter case are refused on import and on rename, a refused rename leaves name and version, a new name is kept', async (t) => {
  const w = await bootWorld(t)
  await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: 'My flow' })
  const other = await importSaved(w, graphBytes('t2i-basic.json'), { mode: T2I, name: 'Other flow' })
  for (const [name, vector] of [['MY FLOW', 'in-012'], ['turbollm text to image', 'in-013']] as const) {
    const before = storedImports(w)
    const refused = await w.workflows.importAndSave(graphBytes('t2i-basic.json'), 'fox portrait.json', { mode: T2I, name })
    assert.deepEqual(problemNamed(refused, 'mgwf.import.error.name', `${vector} import "${name}"`), NAME_REFUSAL, `${vector}: params`)
    assert.deepEqual(storedImports(w), before, `${vector}: nothing stored`)
  }
  for (const [name, vector] of [['my Flow', 'in-014'], ['My flow', 'in-015']] as const) {
    const refused = await w.workflows.edit(other.id, { name })
    assert.deepEqual(problemNamed(refused, 'mgwf.import.error.name', `${vector} rename to "${name}"`), NAME_REFUSAL, `${vector}: params`)
    const listed = workflowIn(await readCapabilities(w, vector), T2I, other.id)
    assert.deepEqual({ name: listed.name, version: listed.version }, { name: 'Other flow', version: 1 }, `${vector}: name and version unchanged`)
  }
  const renamed = await w.workflows.edit(other.id, { name: 'My flow 2' })
  assert.equal(renamed.status, 200, `in-016: the rename answered ${renamed.status} ${JSON.stringify(renamed.body).slice(0, 300)}`)
  const listed = workflowIn(await readCapabilities(w, 'in-016'), T2I, other.id)
  assert.deepEqual({ name: listed.name, version: listed.version }, { name: 'My flow 2', version: 2 }, 'in-016: renamed, next version')
})

/** Imports a file that must be refused, and checks the refusal and that nothing was stored. */
async function assertRefusedImport(w: WorkflowWorld, bytes: Uint8Array, fileName: string, code: string, params: Record<string, unknown>, label: string): Promise<void> {
  const answer = await w.workflows.importFile(bytes, fileName)
  assert.ok(answer.status >= 400 && answer.status < 500, `${label}: expected a refusal, got ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
  assert.deepEqual(problemsOf(answer).map((p) => p.code), [code], `${label}: the one refusal message`)
  assert.deepEqual(problemNamed(answer, code, label), params, `${label}: params`)
  assert.deepEqual(storedImports(w), [], `${label}: nothing stored`)
}

test('MGWF-C-041.1 an editor-format file is refused with the export-in-API-format message and nothing is stored', async (t) => {
  const w = await bootWorld(t)
  await assertRefusedImport(w, mgwfFixtureBytes('editor-format.json'), 'editor-format.json', 'mgwf.import.error.ui_format', {}, 'if-002')
})

test('MGWF-C-042.1 a truncated JSON file is refused with the not-JSON message and nothing is stored', async (t) => {
  const w = await bootWorld(t)
  await assertRefusedImport(w, mgwfFixtureBytes('truncated.json'), 'truncated.json', 'mgwf.import.error.not_json', {}, 'if-003')
})

test('MGWF-C-042.2 a file over 5 MiB is refused as too large naming the limit, sized before parsing: a broken file padded past the limit is too large, not not-JSON', async (t) => {
  const w = await bootWorld(t)
  const tooLarge = { max: MGWF_VALUES.importMaxBytes }
  const overLimit = readFileSync(join(largeFiles(), 'over-limit.json'))
  assert.equal(overLimit.length, MGWF_VALUES.importMaxBytes + 1, 'precondition: one byte over value:mgwf.import.max_bytes')
  await assertRefusedImport(w, overLimit, 'over-limit.json', 'mgwf.import.error.too_large', tooLarge, 'if-005')
  const truncated = mgwfFixtureBytes('truncated.json')
  const padded = Buffer.concat([truncated, Buffer.alloc(MGWF_VALUES.importMaxBytes + 1 - truncated.length, 0x20)])
  await assertRefusedImport(w, padded, 'truncated-padded.json', 'mgwf.import.error.too_large', tooLarge, 'if-007')
  const atLimit = await w.workflows.importFile(readFileSync(join(largeFiles(), 'at-limit.json')), 'at-limit.json')
  assert.equal(atLimit.status, 200, `if-006: exactly value:mgwf.import.max_bytes is accepted into the mapping step, got ${atLimit.status} ${JSON.stringify(atLimit.body).slice(0, 200)}`)
})

test('MGWF-C-042.3 a graph of 1001 nodes is refused with the too-many-nodes message naming 1000; 1000 nodes are accepted', async (t) => {
  const w = await bootWorld(t)
  const overLimit = readFileSync(join(largeFiles(), 'nodes-over-limit.json'))
  await assertRefusedImport(w, overLimit, 'nodes-over-limit.json', 'mgwf.import.error.too_many_nodes', { max: MGWF_VALUES.importMaxNodes }, 'if-008')
  const atLimit = await w.workflows.importFile(readFileSync(join(largeFiles(), 'nodes-at-limit.json')), 'nodes-at-limit.json')
  assert.equal(atLimit.status, 200, `if-009: exactly value:mgwf.import.max_nodes nodes is accepted, got ${atLimit.status} ${JSON.stringify(atLimit.body).slice(0, 200)}`)
})

test('MGWF-C-042.4 a node input referring to a missing node is refused naming node 3 and node 99', async (t) => {
  const w = await bootWorld(t)
  await assertRefusedImport(w, graphBytes('t2i-broken-link.json'), 't2i-broken-link.json', 'mgwf.import.error.broken_link', { node: '3', target: '99' }, 'if-010')
})

test('MGWF-C-042.5 a JSON object whose entries lack a node type is refused with the not-a-graph message', async (t) => {
  const w = await bootWorld(t)
  await assertRefusedImport(w, graphBytes('not-a-graph.json'), 'not-a-graph.json', 'mgwf.import.error.not_a_graph', {}, 'if-011')
})

const HOSTILE_ROUNDS = 5
const IMPORT_DEADLINE_MS = 5_000
const POLL_INTERVAL_MS = 100
const POLL_WAIT_LIMIT_MS = 1_000

/** A second client reading the daemon's status route every 100 ms, recording how long each read waited. */
/** Why a status read did not answer, or null when it answered 2xx. Judged by the rejection, not by
 *  `instanceof Response`, so a fetch result from another realm is not counted as a stall; a rejection names its cause
 *  so a reset, refusal or timeout is told apart. */
function statusReadFailure(result: unknown): string | null {
  if (result instanceof Error) {
    const cause = result.cause instanceof Error ? ` (cause ${result.cause.name}: ${result.cause.message})` : ''
    return `${result.name}: ${result.message}${cause}`
  }
  const status = (result as { status?: unknown }).status
  if (typeof status !== 'number') return `not an answer: ${Object.prototype.toString.call(result)}`
  return status >= 200 && status < 300 ? null : `answered ${status}`
}

function statusPoller(origin: string): { waits: number[]; failures: string[]; stop(): Promise<void> } {
  const waits: number[] = []
  const failures: string[] = []
  const running = { on: true }
  const loop = (async () => {
    while (running.on) {
      const started = performance.now()
      const res = await fetch(`${origin}/api/v1/status`, { signal: AbortSignal.timeout(10_000) }).catch((error: unknown) => error)
      waits.push(performance.now() - started)
      const failure = statusReadFailure(res)
      if (failure) failures.push(failure)
      else await (res as Response).arrayBuffer()
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    }
  })()
  return {
    waits,
    failures,
    async stop() {
      running.on = false
      await loop
    },
  }
}

test('MGWF-C-042.6 deep-nesting and long-string files at the size cap, imported five times each while a client polls status, answer within 5 s without stalling the daemon; the deep file is refused as no graph (SF-36) and a valid import still succeeds', async (t) => {
  const w = await bootWorld(t)
  const poller = statusPoller(w.daemon.origin)
  t.after(() => poller.stop())
  const files = { deep: readFileSync(join(largeFiles(), 'deep-nesting.json')), long: readFileSync(join(largeFiles(), 'long-string.json')) }
  for (let round = 1; round <= HOSTILE_ROUNDS; round++) {
    for (const [kind, bytes] of Object.entries(files)) {
      const started = performance.now()
      const answer = await w.workflows.importFile(bytes, `${kind}.json`)
      const took = performance.now() - started
      assert.ok(took <= IMPORT_DEADLINE_MS, `${kind} round ${round}: the import answered after ${Math.round(took)} ms`)
      assert.ok(answer.status === 200 || (answer.status >= 400 && answer.status < 500), `${kind} round ${round}: answered ${answer.status}`)
      if (kind === 'deep') {
        assert.deepEqual(problemsOf(answer).map((p) => p.code), ['mgwf.import.error.not_a_graph'], `deep round ${round}: never accepted, refused with the existing not-a-graph message (SF-36)`)
      }
    }
  }
  await poller.stop()
  assert.ok(poller.waits.length >= 2, `the status poller ran (${poller.waits.length} reads)`)
  assert.deepEqual(poller.failures, [], 'every status read answered')
  const longest = Math.max(...poller.waits)
  assert.ok(longest <= POLL_WAIT_LIMIT_MS, `the longest status read waited ${Math.round(longest)} ms`)
  const valid = await w.workflows.importFile(graphBytes('t2i-basic.json'), 't2i-basic.json')
  assert.equal(valid.status, 200, `the valid import after the hostile files answered ${valid.status} ${JSON.stringify(valid.body).slice(0, 200)}`)
  assert.deepEqual(storedImports(w), [], 'nothing stored')
})
