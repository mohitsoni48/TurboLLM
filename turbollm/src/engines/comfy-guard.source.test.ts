// inspect:gpgs-unit-files, contract:gpgs-caller-surface and inspect:gpgs-existing-suites-unchanged (gpu-guard-split
// GPGS-C-102.1, GPGS-C-102.2, GPGS-C-102.3, GPGS-C-102.6): a source probe over the split's files, the quality
// profile's checks on them, the operations every caller uses, and the assertions of the existing guard suites.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ComfyGuard, type ComfyStatus, type FetchImpl, type GpuHolder } from './comfy-guard'
import type { StartOpts } from './manager'

const REPO = join(import.meta.dirname, '../../..')
/** The commit the test author started from: the guard as it was before the split (plan section 5). */
const BEFORE_SPLIT = '884a1127'
const UNIT_FILES = [
  'turbollm/src/engines/comfy-guard.ts',
  'turbollm/src/engines/comfy-guard-holders.ts',
  'turbollm/src/engines/comfy-guard-reload.ts',
  'turbollm/src/engines/comfy-guard-reverse-gate.ts',
  'turbollm/src/engines/comfy-guard-prompt-cache.ts',
]
/** GPGS-SF-6 (accepted): a sixth, types-only file when the composing guard would pass 300 lines. */
const OPTIONAL_PORTS_FILE = 'turbollm/src/engines/comfy-guard-ports.ts'
const MAX_NON_BLANK_LINES = 300
/** Suppression comments of any tool (written in parts, so this file carries none of them itself). */
const SUPPRESSION = new RegExp(
  [['biome', 'ignore'], ['eslint', 'disable'], ['@ts', 'ignore'], ['@ts', 'nocheck'], ['@ts', 'expect-error'], ['ast-grep', 'ignore'], ['prettier', 'ignore']]
    .map(([tool, mark]) => `${tool}-${mark}`)
    .join('|'),
)

function splitFiles(): string[] {
  return existsSync(join(REPO, OPTIONAL_PORTS_FILE)) ? [...UNIT_FILES, OPTIONAL_PORTS_FILE] : UNIT_FILES
}

function nonBlankLines(file: string): number {
  return readFileSync(join(REPO, file), 'utf8').split('\n').filter((line) => line.trim() !== '').length
}

function run(command: string, args: string[], cwd = REPO): { status: number | null; output: string } {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 300_000 })
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

test('GPGS-C-102.1 the holder, reload, reverse-gate and prompt-cache units and the composing guard are separate files of at most 300 non-blank lines', () => {
  const missing = UNIT_FILES.filter((file) => !existsSync(join(REPO, file)))
  assert.deepEqual(missing, [], 'every unit has its own file')
  const tooLong = splitFiles()
    .map((file) => ({ file, lines: nonBlankLines(file) }))
    .filter((entry) => entry.lines > MAX_NON_BLANK_LINES)
  assert.deepEqual(tooLong, [], 'no file over 300 non-blank lines')
})

test("GPGS-C-102.2 the quality profile's biome and rules checks pass on the split's files with no suppression", () => {
  const files = splitFiles().filter((file) => existsSync(join(REPO, file)))
  assert.equal(files.length >= UNIT_FILES.length, true, `the split's files exist (${files.length} of ${UNIT_FILES.length})`)
  const suppressions = files.flatMap((file) =>
    readFileSync(join(REPO, file), 'utf8')
      .split('\n')
      .filter((line) => SUPPRESSION.test(line))
      .map((line) => `${file}: ${line.trim()}`),
  )
  assert.deepEqual(suppressions, [], 'no suppression comment of any tool')
  const biome = run('sh', ['.dexter/quality/web/biome.sh', ...files])
  assert.equal(biome.status, 0, `biome (function length 50, cognitive complexity, file length 300):\n${biome.output}`)
  const rules = run('turbollm/node_modules/.bin/ast-grep', ['scan', '--config', '.dexter/quality/web/sgconfig.yml', '--report-style', 'short', ...files])
  assert.equal(rules.status, 0, `project rules:\n${rules.output}`)
})

/** Every operation a caller uses (plan section 3), with its parameters and result, as today's guard has them. Assigned
 *  below, so the type check fails when one is renamed, removed or changes its parameters or result. */
interface CallerSurface {
  acquire: (holder?: GpuHolder) => Promise<void>
  release: (holder?: GpuHolder) => Promise<void>
  renew: (holder: GpuHolder) => void
  whenFree: (signal?: AbortSignal) => Promise<void>
  waitsForGpu: () => boolean
  gpuClaimed: () => boolean
  isBlocked: () => boolean
  holderList: () => GpuHolder[]
  onChange: (listener: () => void) => () => unknown
  deferLoad: (opts: StartOpts) => boolean
  deferredLoad: () => StartOpts | null
  freeComfyUIBeforeLoad: () => Promise<void>
  refuseLoadWhileHeld: () => void
  reloadOnReleaseInstead: (routineModelKey: string, opts: StartOpts) => boolean
  modelKeyLoadedOnRelease: () => string | null
  modelKeyReloading: () => string | null
  snapshot: () => ComfyStatus
  stop: () => void
}
const keepsCallerSurface = (guard: ComfyGuard): CallerSurface => guard
const keepsFetchType = (http: FetchImpl): ((url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number }>) => http

/** Name and declared parameter count of every public operation, captured from the guard before the split. */
const SURFACE_BEFORE_SPLIT: Array<[string, number]> = [
  ['acquire', 0], ['release', 0], ['renew', 1], ['whenFree', 1], ['waitsForGpu', 0], ['gpuClaimed', 0], ['isBlocked', 0],
  ['holderList', 0], ['onChange', 1], ['deferLoad', 1], ['deferredLoad', 0], ['freeComfyUIBeforeLoad', 0],
  ['refuseLoadWhileHeld', 0], ['reloadOnReleaseInstead', 2], ['modelKeyLoadedOnRelease', 0], ['modelKeyReloading', 0],
  ['snapshot', 0], ['stop', 0],
]

test('GPGS-C-102.3 every operation callers use keeps its name, parameters and result, and the type check passes', () => {
  assert.equal(typeof keepsCallerSurface, 'function')
  assert.equal(typeof keepsFetchType, 'function')
  const prototype = ComfyGuard.prototype as unknown as Record<string, unknown>
  const surface = SURFACE_BEFORE_SPLIT.map(([name]) => [name, typeof prototype[name] === 'function' ? (prototype[name] as (...args: unknown[]) => unknown).length : -1])
  assert.deepEqual(surface, SURFACE_BEFORE_SPLIT)
  const typecheck = run('npx', ['tsc', '--noEmit', '-p', '.'], join(REPO, 'turbollm'))
  assert.equal(typecheck.status, 0, `typecheck:\n${typecheck.output}`)
})

/** Callers change only where the guard is built: boot wiring and the tests and test doubles that build it. */
function isAllowedChange(file: string): boolean {
  if (!file.startsWith('turbollm/src/')) return true
  if (/^turbollm\/src\/engines\/comfy-guard(-[a-z-]+)?\.ts$/.test(file)) return true
  if (file === 'turbollm/src/boot.ts') return true
  return /\.test\.ts$/.test(file) || /\/(test|test-support)\//.test(file)
}

function isAncestor(ancestor: string, commit: string): boolean {
  return run('git', ['merge-base', '--is-ancestor', ancestor, commit]).status === 0
}

/** The split's own end, so later features merged beside it are not counted as its changes: on the split's branch
 *  (BEFORE_SPLIT on HEAD's first-parent line) the working tree, as before; on a tree that merged that branch, the
 *  merge's second parent, the branch tip it brought in. */
function splitEnd(): string[] {
  const firstParents = run('git', ['rev-list', '--first-parent', 'HEAD'])
  assert.equal(firstParents.status, 0, firstParents.output)
  const line = firstParents.output.split('\n').filter(Boolean)
  const before = run('git', ['rev-parse', `${BEFORE_SPLIT}^{commit}`]).output.trim()
  if (line.includes(before)) return []
  const merge = line.find((commit) => !isAncestor(BEFORE_SPLIT, `${commit}^1`))
  assert.ok(merge && isAncestor(BEFORE_SPLIT, `${merge}^2`), `HEAD neither follows ${BEFORE_SPLIT} nor merges a branch that does`)
  return [`${merge}^2`]
}

test('GPGS-C-102.3 the split changes no caller outside the guard, the boot wiring and the tests that build it', () => {
  const diff = run('git', ['diff', '--name-only', BEFORE_SPLIT, ...splitEnd(), '--', 'turbollm/src'])
  assert.equal(diff.status, 0, diff.output)
  const outside = diff.output.split('\n').filter((file) => file && !isAllowedChange(file))
  assert.deepEqual(outside, [], 'no other source file changed')
})

/** The suites GPGS-C-102.6 names (checks.md, Feasibility). */
const EXISTING_SUITES = [
  'turbollm/src/engines/comfy-guard.test.ts',
  'turbollm/src/engines/comfy-guard.swap.test.ts',
  'turbollm/src/gateway/model-router.comfy-reload.test.ts',
  'turbollm/src/media/test/gpu-gate-node.test.ts',
  'turbollm/src/media/test/gpu-hold-time-limit.test.ts',
  'turbollm/src/media/test/gpu-lease.test.ts',
  'turbollm/src/media/test/gpu-model-hold-requests.test.ts',
  'turbollm/src/media/test/gpu-model-hold.test.ts',
  'turbollm/src/media/test/gpu-queue-phase.test.ts',
  'turbollm/src/media/test/gpu-start-paths.test.ts',
  'turbollm/src/media/test/gpu-swap.test.ts',
  'turbollm/src/media/test/vectors-gpu-hold.test.ts',
]

/** Every assertion line and every test declaration (with any skip or todo mark) of a suite. */
function assertionsOf(source: string): string[] {
  return source
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /\bassert\b|\bassert\.|^test\(|\.(skip|todo|only)\(|\{ ?(skip|todo|only):/.test(line))
}

for (const suite of EXISTING_SUITES) {
  test(`GPGS-C-102.6 ${suite.split('/').pop()} keeps every assertion and test of the guard before the split`, () => {
    const before = run('git', ['show', `${BEFORE_SPLIT}:${suite}`])
    assert.equal(before.status, 0, before.output)
    const now = readFileSync(join(REPO, suite), 'utf8')
    assert.deepEqual(assertionsOf(now), assertionsOf(before.output))
  })
}
