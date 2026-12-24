// inspect:gpgs-unit-files, contract:gpgs-caller-surface and inspect:gpgs-existing-suites-unchanged (gpu-guard-split
// GPGS-C-102.1, GPGS-C-102.2, GPGS-C-102.3, GPGS-C-102.6): a source probe over the split's files, the quality
// profile's checks on them, the operations every caller uses, and the assertions of the existing guard suites.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import ts from 'typescript'
import { ComfyGuard, type ComfyStatus, type FetchImpl, type GpuHolder } from './comfy-guard'
import type { StartOpts } from './manager'

const REPO = join(import.meta.dirname, '../../..')
/** The guard before the split: e9c64de8, the rewritten copy of 884a1127 with the same tree (checks.md, Feasibility).
 *  No other commit stands in for it. */
const BEFORE_SPLIT = 'e9c64de8'
const ORIGINAL_BEFORE_SPLIT = '884a1127'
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

function git(...args: string[]): string {
  const result = run('git', args)
  assert.equal(result.status, 0, `git ${args.join(' ')}:\n${result.output}`)
  return result.output.trim()
}

test('GPGS-C-102.3 the base before the split is e9c64de8: a commit with the tree of 884a1127 and an ancestor of the candidate', () => {
  assert.equal(git('cat-file', '-t', BEFORE_SPLIT), 'commit')
  assert.equal(git('rev-parse', `${BEFORE_SPLIT}^{tree}`), git('rev-parse', `${ORIGINAL_BEFORE_SPLIT}^{tree}`), 'the same tree as 884a1127')
  assert.equal(run('git', ['merge-base', '--is-ancestor', BEFORE_SPLIT, 'HEAD']).status, 0, `${BEFORE_SPLIT} is an ancestor of the candidate`)
})

/** Callers change only where the guard is built: the guard's files, the boot wiring, tests and anything outside the
 *  daemon's source (contract:gpgs-caller-surface, step 3). */
function isAllowedChange(file: string): boolean {
  if (!file.startsWith('turbollm/src/')) return true
  if (/^turbollm\/src\/engines\/comfy-guard(-[a-z-]+)?\.ts$/.test(file)) return true
  if (file === 'turbollm/src/boot.ts') return true
  return /\.test\.ts$/.test(file) || /\/(test|test-support)\//.test(file)
}

interface ScopedCommit {
  hash: string
  subject: string
  scopes: string[]
}

/** The split's own commits: every non-merge commit after the base whose subject scope names gpu-guard-split. */
function splitCommits(): ScopedCommit[] {
  return git('log', '--no-merges', '--format=%H %s', `${BEFORE_SPLIT}..HEAD`)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash, ...words] = line.split(' ')
      const subject = words.join(' ')
      const scope = /^[a-z]+\(([^)]*)\)!?:/.exec(subject)?.[1] ?? ''
      return { hash, subject, scopes: scope.split(',').map((name) => name.trim()).filter(Boolean) }
    })
    .filter((commit) => commit.scopes.includes('gpu-guard-split'))
}

/** Commits shared with media-generation carry its reload outcome (MGEN-C-116); every other split commit, scoped only
 *  to the split, is held to the allowed files. */
const isSharedWithMediaGeneration = (commit: ScopedCommit): boolean => commit.scopes.includes('media-generation')

function changedSourceOutsideAllowed(commit: ScopedCommit): string[] {
  return git('diff-tree', '--no-commit-id', '--name-only', '-r', commit.hash)
    .split('\n')
    .filter((file) => file && !isAllowedChange(file))
}

test('GPGS-C-102.3 commits scoped only to gpu-guard-split change no source file outside the guard, the boot wiring and the tests', () => {
  const ownCommits = splitCommits().filter((commit) => !isSharedWithMediaGeneration(commit))
  assert.ok(ownCommits.length > 0, 'the split has commits of its own after the base')
  const outside = ownCommits.flatMap((commit) => changedSourceOutsideAllowed(commit).map((file) => `${commit.hash.slice(0, 8)} ${file}`))
  assert.deepEqual(outside, [], 'no other source file changed by a commit scoped only to the split')
})

/** A call of any operation the guard had before the split, as `.name(` or `?.name(`. */
const PRE_SPLIT_OPERATION_CALL = new RegExp(`\\??\\.(${SURFACE_BEFORE_SPLIT.map(([name]) => name).join('|')})\\??\\(`)

test('GPGS-C-102.3 commits shared with media-generation remove or change no call of a guard operation outside the allowed files', () => {
  const shared = splitCommits().filter(isSharedWithMediaGeneration)
  assert.deepEqual(
    ['86abbcd6', 'c8abbfe8'].filter((hash) => !shared.some((commit) => commit.hash.startsWith(hash))),
    [],
    'the two commits that add the reload outcome are among the shared commits',
  )
  const changedCalls = shared.flatMap((commit) => {
    const files = changedSourceOutsideAllowed(commit)
    if (files.length === 0) return []
    return git('show', '-U0', '--format=', commit.hash, '--', ...files)
      .split('\n')
      .filter((line) => line.startsWith('-') && !line.startsWith('---') && PRE_SPLIT_OPERATION_CALL.test(line))
      .map((line) => `${commit.hash.slice(0, 8)} ${line}`)
  })
  assert.deepEqual(changedCalls, [], 'no removed or changed line calls an operation the guard had before the split')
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
const SWAP_SUITE = 'turbollm/src/engines/comfy-guard.swap.test.ts'
const START_PATHS_SUITE = 'turbollm/src/media/test/gpu-start-paths.test.ts'

/** A suite's assertions and test declarations, as written: per scope (a test's name, a function's name, or the file),
 *  in order; calls of the file's own functions that assert are listed as `check <name>`. */
interface SuiteAssertions {
  tests: string[]
  byScope: Map<string, string[]>
  checkCalls: Array<{ scope: string; name: string; args: ts.Expression[] }>
  checks: Map<string, ts.FunctionLikeDeclaration>
}

const FILE_SCOPE = '<file>'
const TEST_CALLEES = new Set(['test', 'test.skip', 'test.only', 'test.todo'])
const MARK_CALL = /\.(skip|todo|only)$/

/** Source text with layout removed, so a reformatted line reads the same. */
function normalized(node: ts.Node): string {
  return node
    .getText()
    .replace(/\s+/g, ' ')
    .replace(/,\s*([)\]}])/g, '$1')
    .replace(/([([{])\s+/g, '$1')
    .replace(/\s+([)\]}])/g, '$1')
}

function isAssertion(call: ts.CallExpression): boolean {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return callee.text === 'assert'
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'assert'
}

function testName(call: ts.CallExpression): string {
  const [name] = call.arguments
  return name && (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) ? name.text : normalized(name)
}

function functionNameOf(node: ts.Node): string | null {
  if (ts.isFunctionDeclaration(node) && node.name) return node.name.text
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) return node.name.text
  return null
}

function functionBodyOf(node: ts.Node): ts.FunctionLikeDeclaration | null {
  if (ts.isFunctionDeclaration(node)) return node
  if (ts.isVariableDeclaration(node) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) return node.initializer
  return null
}

function containsAssertion(node: ts.Node): boolean {
  if (ts.isCallExpression(node) && isAssertion(node)) return true
  return ts.forEachChild(node, containsAssertion) ?? false
}

function assertionsOf(source: string): SuiteAssertions {
  const file = ts.createSourceFile('suite.ts', source, ts.ScriptTarget.Latest, true)
  const checks = new Map<string, ts.FunctionLikeDeclaration>()
  for (const statement of file.statements) {
    const declarations = ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : [statement]
    for (const declaration of declarations) {
      const name = functionNameOf(declaration)
      const body = functionBodyOf(declaration)
      if (name && body && containsAssertion(body)) checks.set(name, body)
    }
  }
  const result: SuiteAssertions = { tests: [], byScope: new Map(), checkCalls: [], checks }
  const record = (scope: string, entry: string) => result.byScope.set(scope, [...(result.byScope.get(scope) ?? []), entry])
  const visit = (node: ts.Node, scope: string): void => {
    const functionName = functionNameOf(node)
    if (functionName) scope = functionName
    if (ts.isCallExpression(node)) {
      const callee = normalized(node.expression)
      if (TEST_CALLEES.has(callee)) {
        const options = node.arguments[1] && ts.isObjectLiteralExpression(node.arguments[1]) ? ` ${normalized(node.arguments[1])}` : ''
        result.tests.push(`${callee} ${testName(node)}${options}`)
        scope = testName(node)
      } else if (isAssertion(node) || MARK_CALL.test(callee)) {
        record(scope, normalized(node))
      } else if (ts.isIdentifier(node.expression) && checks.has(node.expression.text)) {
        result.checkCalls.push({ scope, name: node.expression.text, args: [...node.arguments] })
      }
    }
    ts.forEachChild(node, (child) => visit(child, scope))
  }
  visit(file, FILE_SCOPE)
  return result
}

/** One assertion of the candidate where the base had another: a written line, or a rule the line must meet. */
type ExpectedAssertion = string | { means: string; matches: (entry: string) => boolean }

function replaceOnce(entries: ExpectedAssertion[], base: string, by: ExpectedAssertion[]): ExpectedAssertion[] {
  const at = entries.indexOf(base)
  assert.notEqual(at, -1, `the base suite has the assertion ${base}`)
  assert.equal(entries.lastIndexOf(base), at, `the base suite has the assertion ${base} once`)
  return [...entries.slice(0, at), ...by, ...entries.slice(at + 1)]
}

function assertMatches(scope: string, actual: string[], expected: ExpectedAssertion[]): void {
  const shown = expected.map((entry, i) => (typeof entry === 'string' ? entry : entry.matches(actual[i] ?? '') ? actual[i] : `<${entry.means}>`))
  assert.deepEqual(actual, shown, `GPGS-C-102.6 ${scope}`)
}

const ENGINE_GONE = 'Fake llama.cpp was updated or removed while ComfyUI was rendering, so the model was not loaded again. Load it from Models.'
const PURGED = {
  before: 'an engine purged during a render: release does not start its missing binary, and the model stays unloaded',
  after: 'MGEN-C-116 GPGS-C-010.7 an engine purged during a render: release does not start its missing binary, and reports a failed reload with the engine gone text',
  spawns: "assert.equal(e.spawns(), 2)",
  spawnsWithMessage: "assert.equal(e.spawns(), 2, 'GPGS-C-010.7: the missing binary was not started')",
}
const MOVED_MISSING = {
  before: 'an engine moved to a binary that is missing during a render: release does not start the old, deleted binary',
  after: 'MGEN-C-116 GPGS-C-010.7 an engine moved to a binary that is missing during a render: release does not start the old, deleted binary, and reports a failed reload with the engine gone text',
  spawns: "assert.equal(e.spawns(), 1)",
  spawnsWithMessage: "assert.equal(e.spawns(), 1, 'GPGS-C-010.7: neither the old, deleted binary nor the missing new one was started')",
}
const LOG_ONLY_OUTCOME = ["assert.equal(manager.status().state, 'stopped', 'nothing was started')", 'assert.equal(manager.status().err, null)']
const RESTART_HELD = 'MGEN-C-035.4 a same-engine restart that fails, with no hold or after being held, shows the failed-load state and never success'

/** Items 1 to 8: the two engine gone tests renamed, the log-only outcome removed, the spawn counts given a message. */
function expectedSwapSuite(base: SuiteAssertions): { tests: string[]; byScope: Map<string, ExpectedAssertion[]> } {
  const byScope = new Map<string, ExpectedAssertion[]>(base.byScope)
  let tests = base.tests
  for (const change of [PURGED, MOVED_MISSING]) {
    const entries = base.byScope.get(change.before)
    assert.ok(entries, `the base suite has the test "${change.before}"`)
    const at = entries.indexOf(LOG_ONLY_OUTCOME[0])
    assert.deepEqual(entries.slice(at, at + 3), [...LOG_ONLY_OUTCOME, change.spawns], `the base test "${change.before}" ends on the log-only outcome`)
    byScope.delete(change.before)
    byScope.set(change.after, [...entries.slice(0, at), change.spawnsWithMessage, ...entries.slice(at + 3)])
    tests = tests.map((declaration) => declaration.replace(` ${change.before}`, ` ${change.after}`))
  }
  return { tests, byScope }
}

/** Item 10: the held status reads reload pending with no failed load, as one assertion on `{state, error}`. */
function expectedStartPathsSuite(base: SuiteAssertions): { tests: string[]; byScope: Map<string, ExpectedAssertion[]> } {
  const byScope = new Map<string, ExpectedAssertion[]>(base.byScope)
  const entries = base.byScope.get(RESTART_HELD)
  assert.ok(entries, `the base suite has the test "${RESTART_HELD}"`)
  const stopped = entries.find((entry) => entry.startsWith("assert.equal(whileHeld.state, 'stopped'"))
  assert.ok(stopped, 'the base test asserts the held status reads stopped')
  const reloadPending: ExpectedAssertion = {
    means: "assert.deepEqual({state: whileHeld.state, error: whileHeld.error…}, {state: 'reload_pending', error: null}, …)",
    matches: (entry) => /^assert\.deepEqual\(\{ ?state: whileHeld\.state, error: whileHeld\.error[^}]*\}, \{ ?state: 'reload_pending', error: null ?\}(, |\))/.test(entry),
  }
  byScope.set(RESTART_HELD, replaceOnce(entries, stopped, [reloadPending]))
  return { tests: base.tests, byScope }
}

function stringValue(expression: ts.Expression | undefined, check: ts.FunctionLikeDeclaration, callArgs: readonly ts.Expression[]): string | undefined {
  if (!expression) return undefined
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return expression.text
  if (!ts.isIdentifier(expression)) return undefined
  const parameter = check.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === expression.text)
  if (parameter >= 0) return stringValue(callArgs[parameter], check, [])
  let value: string | undefined
  const find = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === expression.text) value = stringValue(node.initializer, check, [])
    ts.forEachChild(node, find)
  }
  if (check.body) find(check.body)
  return value
}

function propertyOf(literal: ts.Expression | undefined, name: string): ts.Expression | undefined {
  if (!literal || !ts.isObjectLiteralExpression(literal)) return undefined
  const property = literal.properties.find((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === name)
  return property && ts.isPropertyAssignment(property) ? property.initializer : undefined
}

function assertionCallsIn(check: ts.FunctionLikeDeclaration): ts.CallExpression[] {
  const calls: ts.CallExpression[] = []
  const find = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isAssertion(node)) calls.push(node)
    ts.forEachChild(node, find)
  }
  if (check.body) find(check.body)
  return calls
}

/** Items 4, 8 and 9: one shared check, called by the two engine gone tests only, with exactly two assertions: the
 *  failed-load state with the engine gone text, and exactly one reported reload failure of model A with that text. */
function assertSharedEngineGoneCheck(candidate: SuiteAssertions): void {
  const calls = candidate.checkCalls
  assert.deepEqual(calls.map((call) => call.scope).sort(), [MOVED_MISSING.after, PURGED.after].sort(), 'GPGS-C-102.6 items 4 and 8: the shared check is called once by each engine gone test, and by nothing else')
  const names = [...new Set(calls.map((call) => call.name))]
  assert.equal(names.length, 1, `GPGS-C-102.6 item 9: one shared check (${names.join(', ')})`)
  const check = candidate.checks.get(names[0])
  assert.ok(check)
  const assertions = assertionCallsIn(check)
  assert.equal(assertions.length, 2, 'GPGS-C-102.6 item 9: exactly two assertions in the shared check')
  const [state, failures] = assertions
  for (const call of calls) {
    const value = (expression: ts.Expression | undefined): string | undefined => stringValue(expression, check, call.args)
    assert.deepEqual(
      { callee: normalized(state.expression), state: value(propertyOf(state.arguments[1], 'state')), reason: value(propertyOf(state.arguments[1], 'reason')) },
      { callee: 'assert.deepEqual', state: 'error', reason: ENGINE_GONE },
      'GPGS-C-102.6 item 9: the engine status {state, reason} equals the failed-load state with the engine gone text',
    )
    const expected = failures.arguments[1]
    const entries = expected && ts.isArrayLiteralExpression(expected) ? expected.elements : []
    assert.deepEqual(
      { callee: normalized(failures.expression), entries: entries.map((entry) => ({ model: value(propertyOf(entry, 'model')), reason: value(propertyOf(entry, 'reason')) })) },
      { callee: 'assert.deepEqual', entries: [{ model: 'A', reason: ENGINE_GONE }] },
      'GPGS-C-102.6 item 9: the reported reload failures {model, reason} are exactly one, model A with the engine gone text',
    )
  }
}

function compareSuite(suite: string, base: SuiteAssertions, candidate: SuiteAssertions): void {
  const expected =
    suite === SWAP_SUITE ? expectedSwapSuite(base) : suite === START_PATHS_SUITE ? expectedStartPathsSuite(base) : { tests: base.tests, byScope: new Map<string, ExpectedAssertion[]>(base.byScope) }
  assert.deepEqual(candidate.tests, expected.tests, `GPGS-C-102.6 ${suite}: test declarations, names and marks`)
  const sharedChecks = suite === SWAP_SUITE ? new Set(candidate.checkCalls.map((call) => call.name)) : new Set<string>()
  const scopes = [...candidate.byScope.keys()].filter((scope) => !sharedChecks.has(scope))
  assert.deepEqual(scopes.sort(), [...expected.byScope.keys()].sort(), `GPGS-C-102.6 ${suite}: the scopes that assert`)
  for (const [scope, entries] of expected.byScope) assertMatches(`${suite} "${scope}"`, candidate.byScope.get(scope) ?? [], entries)
  if (suite === SWAP_SUITE) assertSharedEngineGoneCheck(candidate)
}

for (const suite of EXISTING_SUITES) {
  test(`GPGS-C-102.6 ${suite.split('/').pop()} keeps every assertion and test of the guard before the split, apart from the listed changes`, () => {
    const before = run('git', ['show', `${BEFORE_SPLIT}:${suite}`])
    assert.equal(before.status, 0, before.output)
    compareSuite(suite, assertionsOf(before.output), assertionsOf(readFileSync(join(REPO, suite), 'utf8')))
  })
}
