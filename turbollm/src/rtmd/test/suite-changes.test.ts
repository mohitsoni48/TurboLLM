// inspect:rtmd-suite-changes (RTMD-C-002.10 to RTMD-C-002.14): every change to the existing suites since the base
// commit (corpus/base.json), as the files stand in the worktree, is split into hunks and each is judged with rtmd_suite_change. Passing the existing suites
// on the candidate (the rest of RTMD-C-002.10) is their own run. Reads git history only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { corpusBase } from './test-support/corpus'
import { type SuiteChange, suiteChange, withoutPaths } from './test-support/judges'
import { REPO_ROOT } from './test-support/rtmd-spec'

/** The existing suites (Terms): the chat, Code and External Chat API test files and the chat-model hold ones. */
const SUITE = /^turbollm\/src\/(chat|code|ext)\/.*\.test\.ts$|^turbollm\/src\/(engines\/manager\.hold|media\/test\/gpu-model-hold[\w-]*|media\/api\/test\/held[\w-]*)\.test\.ts$/
const RETIRED_CHECK = 'const isCodeAuthorized = '
const MALFORMED_MESSAGE = 'The request body is not valid JSON.'

const git = (...args: string[]) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

function existingSuites(base: string): string[] {
  return git('ls-tree', '-r', '--name-only', base, '--', 'turbollm/src').split('\n').filter((file) => SUITE.test(file))
}

interface Hunk {
  removed: string[]
  added: string[]
}

function hunksOf(base: string, file: string): Hunk[] {
  const hunks: Hunk[] = []
  for (const line of git('diff', '-U0', base, '--', file).split('\n')) {
    if (line.startsWith('@@')) hunks.push({ removed: [], added: [] })
    else if (line.startsWith('-') && !line.startsWith('---')) hunks.at(-1)?.removed.push(line.slice(1))
    else if (line.startsWith('+') && !line.startsWith('+++')) hunks.at(-1)?.added.push(line.slice(1))
  }
  return hunks
}

const IMPORT = /^import\s.*\sfrom\s+'([^']+)'/

function importsAt(text: string): { module: string; names: string[] }[] {
  return text.split('\n').flatMap((line) => {
    const match = IMPORT.exec(line)
    if (!match) return []
    const names = (/\{([^}]*)\}/.exec(line)?.[1] ?? '').split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop() ?? '').filter(Boolean)
    const defaultName = /^import\s+(?:type\s+)?(\w+)/.exec(line)?.[1]
    return [{ module: match[1], names: defaultName && defaultName !== 'type' ? [defaultName, ...names] : names }]
  })
}

/** Names whose only uses at the base commit were inside the retired decision-counting check: its removal (RTMD-C-002.14)
 *  leaves their import unused, so their removal from the import goes with it. */
function namesOnlyInRetiredCheck(baseText: string, removedCheck: string): string[] {
  const rest = baseText.replace(removedCheck, '')
  return importsAt(baseText).flatMap((statement) => statement.names).filter((name) => {
    const uses = (text: string) => (text.match(new RegExp(`\\b${name}\\b`, 'g')) ?? []).length
    return uses(removedCheck) > 0 && uses(rest) === 1
  })
}

const isMalformedBody = (text: string) => /body:\s*'([^']*)'/.exec(text)?.[1] !== undefined && !parsesAsJson(/body:\s*'([^']*)'/.exec(text)?.[1] ?? '')

function parsesAsJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch (error) {
    if (error instanceof SyntaxError) return false
    throw error
  }
}

/** The judged change for one hunk of `file`, with the facts its kind needs. */
function changeOf(hunk: Hunk, ctx: { baseText: string; headText: string; retired: string[] }): SuiteChange {
  const lines = [...hunk.removed, ...hunk.added]
  if (lines.every((line) => IMPORT.test(line) || line.trim() === '')) {
    const drop = new Set(ctx.retired)
    const strip = (statements: { module: string; names: string[] }[]) => statements.map((s) => ({ module: s.module, names: s.names.filter((n) => !drop.has(n)) }))
    return { kind: 'import', before: strip(importsAt(ctx.baseText)), after: strip(importsAt(ctx.headText)) }
  }
  if (hunk.added.length === 0 && hunk.removed.some((line) => /^test\(/.test(line))) {
    const text = hunk.removed.join('\n')
    return { kind: 'removed_check', asserts: text.includes(RETIRED_CHECK) && /producers\.length, 2/.test(text) ? 'decision_call_line_count' : 'other' }
  }
  if (lines.some((line) => withoutPaths(line) !== line) && hunk.removed.length === hunk.added.length) {
    const before = hunk.removed.join('\n')
    const after = hunk.added.join('\n')
    return { kind: 'source_reading', before, after }
  }
  const before = hunk.removed.join('\n')
  const after = hunk.added.join('\n')
  const malformed = isMalformedBody(before) || /not json|readCappedJson/.test(before)
  return {
    kind: 'assertion',
    pinnedBefore: malformed ? 'old_malformed_reading' : 'other',
    changedBy: malformed ? ['RTMD-C-011'] : [],
    pinsAfter: /\b400\b|invalid_input/.test(after) || after.includes(MALFORMED_MESSAGE) ? 'malformed_answer' : /malformed/.test(after) ? 'capped_reader_malformed' : 'other',
  }
}

test('RTMD-C-002.10 RTMD-C-002.11 RTMD-C-002.12 RTMD-C-002.13 RTMD-C-002.14 inspect:rtmd-suite-changes: every change to the existing suites since the base commit is one the judge allows, none is deleted, and the decision-counting check is gone', () => {
  const base = corpusBase().baseCommit
  const suites = existingSuites(base)
  assert.ok(suites.length > 20, `the existing suites at ${base}: ${suites.length}`)
  const present = new Set(git('ls-files', '--', 'turbollm/src').split('\n'))
  assert.deepEqual(suites.filter((file) => !present.has(file)), [], 'existing suite files deleted or renamed away')
  const refused: string[] = []
  for (const file of suites) {
    const hunks = hunksOf(base, file)
    if (hunks.length === 0) continue
    const baseText = git('show', `${base}:${file}`)
    const headText = readFileSync(join(REPO_ROOT, file), 'utf8')
    const retiredHunk = hunks.find((hunk) => hunk.removed.join('\n').includes(RETIRED_CHECK))
    const retired = retiredHunk ? namesOnlyInRetiredCheck(baseText, retiredHunk.removed.join('\n')) : []
    let importJudged = false
    for (const hunk of hunks) {
      const change = changeOf(hunk, { baseText, headText, retired })
      if (change.kind === 'import') {
        if (importJudged) continue
        importJudged = true
      }
      const verdict = suiteChange(change)
      if (!verdict.allowed) refused.push(`${file}: ${verdict.reasons.join(',')}: -${hunk.removed.join(' / ')} +${hunk.added.join(' / ')}`.slice(0, 400))
    }
  }
  assert.deepEqual(refused, [])
  const routeSuite = readFileSync(join(REPO_ROOT, 'turbollm/src/chat/chat-routes.test.ts'), 'utf8')
  assert.ok(!routeSuite.includes(RETIRED_CHECK), 'the decision-counting check is still in the chat route suite (RTMD-C-002.14)')
})
