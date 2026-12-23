// media-store-integrity: the characterisation suite came first, is unchanged since, and reaches the daemon only through
// its public surface (MSTI-C-001.1, MSTI-C-001.2, MSTI-C-107). inspect:msti-characterisation-first,
// inspect:msti-characterisation-unchanged and inspect:msti-characterisation-public (checks.md), read from git and the
// suite's files. Step 3 of the first method (running the suite on base with only the pinned checks added) is a run,
// not a reading: `git worktree add <dir> <base>`, copy the files listed in msti-char-suite.ts from pinned, and run the
// commands in its header.
//
// Run: npx tsx --test src/media/test/integrity/msti-characterisation.test.ts
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CHARACTERISATION_BASE, CHARACTERISATION_CHECK_FILES, CHARACTERISATION_FILES } from '../characterisation/msti-char-suite'

const TURBOLLM = fileURLToPath(new URL('../../../../', import.meta.url))
const SUITE_FILE = 'src/media/test/characterisation/msti-char-suite.ts'
const TEST_IDS = fileURLToPath(new URL('../../../../../specs/media-store-integrity/validation/test-ids.json', import.meta.url))

/** The criterion IDs inspect:msti-characterisation-first lists (checks.md, step 2). */
const PINNED_IDS = [
  ...['050.1', '050.2', '050.3', '050.4', '051.1', '051.2', '052.1', '053.1', '053.2', '053.3', '053.4', '053.6', '054.1', '054.2', '054.3', '055.1', '055.2', '055.3', '056.1', '057.1', '057.2', '057.3', '057.4', '057.6', '058.1', '058.2', '060.4', '071.1'].map((n) => `MGEN-C-${n}`),
  ...['042.1', '042.2', '042.3', '044.1', '044.2', '044.3', '044.4', '046.1', '046.2', '046.3', '046.4'].map((n) => `MGAP-C-${n}`),
  ...['006.2', '008.6', '020.1', '020.4', '020.5'].map((n) => `MGGL-C-${n}`),
  ...['037.1', '037.2', '037.3', '037.4'].map((n) => `MGCH-C-${n}`),
  ...['003.1', '003.3', '003.5', '003.7', '003.8', '003.9', '004.1', '004.2', '004.3', '004.4', '004.5', '004.6', '004.7', '004.8', '004.11', '004.12', '004.14', '005.1', '005.2', '005.3', '006.4', '006.5'].map((n) => `MSTI-C-${n}`),
]

/** Production source: anything under the daemon's or the web UI's source that is not a test or test support. */
const PRODUCTION = /^turbollm\/(src|web\/src)\//
const TEST_PATH = /(^|\/)(test|tests|e2e)\/|\.(test|spec|measure|e2e)\.tsx?$/
/** Modules a characterisation check must not import: the store and its parts, the serve, delete and access code, the
 *  media module's build. */
const PRIVATE_IMPORT = /from '[^']*\/(store\/|domain\/access|media-module|http\/|transfer\/|api\/videos|api\/http\/)[^']*'/

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: TURBOLLM, encoding: 'utf8' }).trim()
}

function pinned(): string {
  const added = git('log', '--diff-filter=A', '--format=%H', '--', SUITE_FILE).split('\n').filter(Boolean)
  assert.equal(added.length, 1, `${SUITE_FILE} was added by exactly one commit: ${added.join(', ')}`)
  return added[0] as string
}

function source(file: string): string {
  return readFileSync(join(TURBOLLM, file), 'utf8')
}

test('MSTI-C-001.1 inspect:msti-characterisation-first the suite was pinned on a descendant of base by commits that change tests only', () => {
  const pin = pinned()
  assert.doesNotThrow(() => git('merge-base', '--is-ancestor', CHARACTERISATION_BASE, pin), `pinned ${pin} descends from base ${CHARACTERISATION_BASE}`)
  const changed = git('diff', '--name-only', CHARACTERISATION_BASE, pin).split('\n').filter(Boolean)
  assert.deepEqual(changed.filter((path) => PRODUCTION.test(path) && !TEST_PATH.test(path)), [], 'no commit from base to pinned changes production source')
  const added = git('show', '--name-only', '--format=', pin).split('\n').filter(Boolean)
  assert.deepEqual(CHARACTERISATION_FILES.filter((file) => !added.includes(`turbollm/${file}`)), [], 'every file of the suite was added in the pinned commit')
})

test('MSTI-C-001.1 inspect:msti-characterisation-first every listed criterion is named by a characterisation check', () => {
  const names = CHARACTERISATION_CHECK_FILES.map((file) => source(file)).join('\n')
  const testNames = [...names.matchAll(/\btest\(\s*[`'"]([^`'"]+)/g)].map((match) => match[1]).join('\n')
  assert.deepEqual(PINNED_IDS.filter((id) => !new RegExp(`\\b${id.replace(/\./g, '\\.')}\\b`).test(testNames)), [], 'IDs no characterisation test name carries')
})

test('MSTI-C-001.1 inspect:msti-characterisation-first every test ID a browser check selects is declared in test-ids.json (MSTI-SF-6)', () => {
  const declared = new Set((JSON.parse(readFileSync(TEST_IDS, 'utf8')) as { ids: string[] }).ids)
  const browser = CHARACTERISATION_CHECK_FILES.filter((file) => file.endsWith('.e2e.ts'))
  const selected = browser.flatMap((file) => [...source(file).matchAll(/(?:getByTestId\(\s*'|data-testid=")([a-z][\w.]+)/g)].map((match) => match[1] as string))
  assert.ok(selected.length > 0, 'the browser checks select by test ID')
  assert.deepEqual([...new Set(selected)].filter((id) => !declared.has(id)), [], 'test IDs selected but not declared')
})

test('MSTI-C-001.2 inspect:msti-characterisation-unchanged no characterisation file changed after the pinned commit', () => {
  const pin = pinned()
  const changed = git('diff', '--name-only', pin, '--', ...CHARACTERISATION_FILES)
  assert.equal(changed, '', 'characterisation files changed since pinned (committed or in the working tree)')
})

test('MSTI-C-001.1 MSTI-C-001.2 inspect:msti-characterisation-public no characterisation check imports the store, its parts, the serve, delete or access code, or the media module’s build', () => {
  const offending = CHARACTERISATION_CHECK_FILES.flatMap((file) => source(file).split('\n').filter((line) => line.startsWith('import') && PRIVATE_IMPORT.test(line)).map((line) => `${file}: ${line}`))
  assert.deepEqual(offending, [], 'imports of private modules')
})
