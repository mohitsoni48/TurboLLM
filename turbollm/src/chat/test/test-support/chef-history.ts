// The branch history as inspect:chef-characterisation-commits and inspect:chef-suites-and-branch read it (CHEF-C-001.2
// to CHEF-C-001.6, CHEF-C-002.3, CHEF-C-002.5, CHEF-C-002.6). Read-only git queries on the repository holding this
// file, except the gated test runs, which use a detached worktree that is removed afterwards.
//
// Conventions the checks rely on (checks.md "history inspector", common.md CHEF-C-100):
// - The walk covers every commit reachable from HEAD through every parent of every merge, merges themselves left out
//   (a merge of another feature is not counted). A chat-engine-fixes commit is one whose message names
//   chat-engine-fixes or a CHEF ID.
// - A ref from before the author-identity rewrite (PRE_REWRITE_REFS) is read as the one commit reachable from HEAD with
//   the same tree, author date and message (its rewritten copy).
// - A change commit changes program source (a file under `turbollm/src/` or `turbollm/web/src/` that is not a test,
//   test support or test fixture). Its subject names its engineering criterion (CHEF-C-101 to CHEF-C-117). A test-only
//   commit changes only test files and test support; a commit that also changes any other file (program source, a
//   document, the spec) is not test-only.
// - A later revision's test-only commit says `Revision N (contract M)` in its message and names each change it serves
//   by its engineering ID (CHEF-C-114 ... CHEF-C-117, one by one; a range is not read).
// - A characterisation test is in a `*.characterisation.test.ts(x)` file, or has "characterisation" in its title, or
//   tests a criterion whose text or requirement is marked Characterisation or "as today".
// - A change's notes are its commit message's paragraphs and `- ` items; a note lists an altered test when it holds the
//   test's full title and a CHEF fix criterion ID.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = fileURLToPath(new URL('../../../../../', import.meta.url))
export const NSFW_BLUR_BRANCH = 'dexter/media-generation-nsfw-blur-web-typescript'
export const EARLIER_CANDIDATE = 'dexter/chat-engine-fixes-web-typescript'
export const PRE_REWRITE_REFS = [EARLIER_CANDIDATE, NSFW_BLUR_BRANCH] as const
export const MAIN_BRANCH = 'main'

/** CHEF-C-100's order of changes, each with the product criteria it serves (common.md, Engineering requirements). */
export const CHANGE_ORDER: readonly { criterion: string; serves: readonly string[] }[] = [
  { criterion: 'CHEF-C-111', serves: ['CHEF-C-002'] },
  { criterion: 'CHEF-C-110', serves: ['CHEF-C-095'] },
  { criterion: 'CHEF-C-105', serves: ['CHEF-C-050', 'CHEF-C-051', 'CHEF-C-052', 'CHEF-C-053', 'CHEF-C-054'] },
  { criterion: 'CHEF-C-102', serves: ['CHEF-C-020', 'CHEF-C-021'] },
  { criterion: 'CHEF-C-103', serves: ['CHEF-C-030', 'CHEF-C-031'] },
  { criterion: 'CHEF-C-112', serves: ['CHEF-C-032'] },
  { criterion: 'CHEF-C-101', serves: ['CHEF-C-010', 'CHEF-C-011'] },
  { criterion: 'CHEF-C-113', serves: ['CHEF-C-012'] },
  { criterion: 'CHEF-C-104', serves: ['CHEF-C-040', 'CHEF-C-041', 'CHEF-C-042', 'CHEF-C-043', 'CHEF-C-044'] },
  { criterion: 'CHEF-C-106', serves: ['CHEF-C-060', 'CHEF-C-061', 'CHEF-C-062', 'CHEF-C-063'] },
  { criterion: 'CHEF-C-107', serves: ['CHEF-C-070', 'CHEF-C-071'] },
  { criterion: 'CHEF-C-108', serves: ['CHEF-C-080', 'CHEF-C-081', 'CHEF-C-082'] },
  { criterion: 'CHEF-C-109', serves: ['CHEF-C-090', 'CHEF-C-091'] },
]

/** The revisions after the first whose changes CHEF-C-001.5 judges (common.md CHEF-C-001.5). */
export const LATER_REVISIONS: readonly { revision: number; changes: readonly string[] }[] = [
  { revision: 15, changes: ['CHEF-C-114', 'CHEF-C-115', 'CHEF-C-116'] },
  { revision: 18, changes: ['CHEF-C-114', 'CHEF-C-115', 'CHEF-C-116', 'CHEF-C-117'] },
]

/** The two parent tests moved to the manifest seam (CHEF-C-107), which CHEF-C-002.6 allows to change. */
export const MOVED_PARENT_TESTS = ['turbollm/src/media/test/jobs-lifecycle.test.ts', 'turbollm/src/chat/media/test/api-details.test.ts']

/** The tests moved off the boot-time workflow list onto a manifest workflow (CHEF-C-070.3, CHEF-C-107), by file and
 *  title: MGEN-C-013.4 (both of the media job lifecycle tests), MGCH-C-038.2 and the boot seam's restart test. */
export const MOVED_WORKFLOW_TESTS: readonly { path: string; title: string }[] = [
  { path: MOVED_PARENT_TESTS[0], title: 'MGEN-C-013.4 a done job records the workflow name and version that ran and the list of ignored fields' },
  { path: MOVED_PARENT_TESTS[0], title: 'MGEN-C-013.4 a done job run on comfy-stub records the workflow and version it ran and lists negative_prompt among ignored fields' },
  { path: MOVED_PARENT_TESTS[1], title: 'MGCH-C-038.2 Details lists the workflow name and version and negative_prompt among the ignored fields, as the job record does' },
  { path: 'turbollm/src/media/test/boot-seam.test.ts', title: 'TSUP-C-020.2 a restarted media test daemon keeps the gallery clock and the workflows of its first boot' },
]

export interface Commit {
  hash: string
  /** The first parent: the commit the change is read against. */
  parent: string
  subject: string
  message: string
  /** Files the commit adds, against its first parent. */
  added: string[]
  /** Files the commit modifies or deletes, against its first parent. */
  alteredOrRemoved: string[]
  files: string[]
}

export function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim()
}

function lines(text: string): string[] {
  return text === '' ? [] : text.split('\n')
}

/** Whether `path` (relative to the repository) is a test, test support or test fixture. */
export function isTestPath(path: string): boolean {
  return /(^|\/)(test|test-support|tests|__tests__|fixtures)\//.test(path) || /\.test\.tsx?$/.test(path)
}

/** Whether `path` is daemon or web program source. */
export function isProgramSource(path: string): boolean {
  return /^turbollm\/(src|web\/src)\//.test(path) && !isTestPath(path)
}

export function isTestFile(path: string): boolean {
  return /\.test\.tsx?$/.test(path)
}

export function isCharacterisationFile(path: string): boolean {
  return /\.characterisation\.test\.tsx?$/.test(path)
}

const CHEF_MESSAGE = /chat-engine-fixes|CHEF-/

/** Every chat-engine-fixes commit reachable from HEAD through every parent, merges left out, parents before children
 *  (author date breaking a tie between commits neither of which is an ancestor of the other). */
export function chefCommits(): Commit[] {
  const records = git('log', '--no-merges', '--reverse', '--topo-order', '--format=%H%x1f%P%x1f%B%x1e', 'HEAD').split('\x1e')
  return records
    .map((record) => record.trim().split('\x1f'))
    .filter(([hash, , message]) => hash && CHEF_MESSAGE.test(message ?? ''))
    .map(([hash, parents, message]) => commitOf(hash, parents.split(' ')[0], message.trim()))
}

function commitOf(hash: string, parent: string, message: string): Commit {
  const changes = lines(git('diff', '--name-status', '--no-renames', parent, hash)).map((line) => line.split('\t'))
  const pathsWith = (statuses: string) => changes.filter(([status]) => statuses.includes(status[0])).map(([, path]) => path)
  return { hash, parent, subject: message.split('\n')[0], message, added: pathsWith('A'), alteredOrRemoved: pathsWith('MD'), files: changes.map(([, path]) => path) }
}

export function isChangeCommit(commit: Commit): boolean {
  return commit.files.some(isProgramSource)
}

export function isTestOnlyCommit(commit: Commit): boolean {
  return commit.files.length > 0 && commit.files.every(isTestPath)
}

/** Whether `ancestor` is reachable from `descendant`; any git failure other than "not an ancestor" propagates. */
export function isAncestor(ancestor: string, descendant: string): boolean {
  try {
    git('merge-base', '--is-ancestor', ancestor, descendant)
    return true
  } catch (error) {
    if ((error as { status?: number }).status === 1) return false
    throw error
  }
}

/** The commits reachable from HEAD with `ref`'s tree, author date and message: its copies after an identity rewrite
 *  (the ref itself when HEAD reaches it). */
export function rewrittenCopies(ref: string): string[] {
  const identity = (commit: string) => git('log', '-1', '--format=%T %at%n%B', commit)
  const wanted = identity(ref)
  const tree = git('rev-parse', `${ref}^{tree}`)
  return lines(git('log', '--format=%H %T', 'HEAD'))
    .filter((line) => line.endsWith(` ${tree}`))
    .map((line) => line.slice(0, 40))
    .filter((commit) => identity(commit) === wanted)
}

/** The one copy of `ref` reachable from HEAD (CHEF-C-001.6); throws when there is none or more than one. */
export function rewrittenCopy(ref: string): string {
  const copies = rewrittenCopies(ref)
  if (copies.length !== 1) throw new Error(`HEAD reaches ${copies.length} copies of ${ref} with its tree, author date and message, not one`)
  return copies[0]
}

/** The engineering criteria a commit's subject names, in CHEF-C-100's list. */
export function engineeringCriteria(subject: string): string[] {
  const named = new Set(subject.match(/CHEF-C-1\d\d\b/g) ?? [])
  return CHANGE_ORDER.map((c) => c.criterion).filter((id) => named.has(id))
}

/** Whether a message names one of `ids` (a product criterion prefix such as CHEF-C-050 matches CHEF-C-050 and
 *  CHEF-C-050.2). */
export function namesAny(message: string, ids: readonly string[]): boolean {
  return ids.some((id) => new RegExp(`${id.replace(/\./g, '\\.')}(\\b|\\.)`).test(message))
}

/** One change of CHEF-C-100's list as the history holds it. */
export interface ListedChange {
  criterion: string
  /** Its change commits, parents first; the first is its first change commit. */
  commits: Commit[]
  /** Test-only commits naming it, or a criterion it serves, that are ancestors of its first change commit. */
  testOnly: Commit[]
}

/** The changes of CHEF-C-100's list found in `history`, in CHEF-C-100's order (absent ones left out). */
export function listedChanges(history: Commit[]): ListedChange[] {
  return CHANGE_ORDER.flatMap(({ criterion, serves }) => {
    const commits = history.filter((c) => isChangeCommit(c) && engineeringCriteria(c.subject)[0] === criterion)
    if (commits.length === 0) return []
    const first = commits[0]
    const testOnly = history.filter((c) => isTestOnlyCommit(c) && namesAny(c.message, [criterion, ...serves]) && isAncestor(c.hash, first.hash))
    return [{ criterion, commits, testOnly }]
  })
}

/** The revision a test-only commit's message says it belongs to (`Revision 18 (contract 21)`), if any. */
export function revisionOf(message: string): number | undefined {
  const match = /\bRevision (\d+) \(contract \d+\)/i.exec(message)
  return match ? Number(match[1]) : undefined
}

/** A later revision's change: its test-only commits of that revision naming it, and its change commits that descend
 *  from one of them. */
export function revisionChange(history: Commit[], revision: number, criterion: string): { testOnly: Commit[]; commits: Commit[] } {
  const named = new RegExp(`${criterion}\\b`)
  const testOnly = history.filter((c) => isTestOnlyCommit(c) && revisionOf(c.message) === revision && named.test(c.message))
  const commits = history.filter((c) => isChangeCommit(c) && named.test(c.subject) && testOnly.some((t) => isAncestor(t.hash, c.hash)))
  return { testOnly, commits }
}

/** The base of the latest revision's work: the parent of its first test-only commit (CHEF-C-002.5). */
export function latestRevisionBase(history: Commit[]): string {
  const latest = Math.max(...LATER_REVISIONS.map((r) => r.revision))
  const first = history.find((c) => isTestOnlyCommit(c) && revisionOf(c.message) === latest)
  if (!first) throw new Error(`no test-only commit of revision ${latest} in the history`)
  return first.parent
}

function commonMd(): string {
  return readFileSync(join(REPO, 'specs/chat-engine-fixes/common.md'), 'utf8')
}

/** Product criteria of common.md whose requirement is marked "Characterisation." (their children pin today). */
export function characterisationRequirements(): Set<string> {
  const out = new Set<string>()
  for (const match of commonMd().matchAll(/^- \*\*(CHEF-C-0\d\d)\*\* [^\n]*Characterisation\./gm)) out.add(match[1])
  return out
}

/** Criteria (`CHEF-C-0nn.n`) that pin today: marked Characterisation or "as today", or under such a requirement. */
export function characterisationCriteria(): Set<string> {
  const requirements = characterisationRequirements()
  const out = new Set<string>()
  for (const match of commonMd().matchAll(/^ {2}- \*\*(CHEF-C-0\d\d\.\d+)\*\* (.*)$/gm)) {
    const [, id, text] = match
    if (/Characterisation|as today/.test(text) || requirements.has(id.replace(/\.\d+$/, ''))) out.add(id)
  }
  return out
}

/** Retired criteria and the IDs that replaced them, from common.md's "Retired ... Replaced by ..." lines. */
export function retiredCriteria(): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const match of commonMd().matchAll(/^ {2}- \*\*(CHEF-C-0\d\d\.\d+)\*\* Retired[^\n]*?Replaced by ([^\n]*)$/gm)) {
    out.set(match[1], expandIds(match[2]))
  }
  return out
}

/** `CHEF-C-097.10 and .12` as both full IDs. */
function expandIds(text: string): string[] {
  const ids: string[] = []
  let requirement = ''
  for (const match of text.matchAll(/(CHEF-C-0\d\d)?\.(\d+)/g)) {
    if (match[1]) requirement = match[1]
    if (requirement) ids.push(`${requirement}.${match[2]}`)
  }
  return ids
}

/** The fix criteria a text names: `CHEF-C-0nn.n` that do not pin today. */
export function fixCriteriaNamed(text: string): string[] {
  const characterisation = characterisationCriteria()
  return [...new Set(text.match(/CHEF-C-0\d\d\.\d+/g) ?? [])].filter((id) => !characterisation.has(id))
}

/** Whether a test is a characterisation test (see the conventions above). */
export function isCharacterisationTest(path: string, title: string): boolean {
  if (isCharacterisationFile(path) || /characteri[sz]ation/i.test(title)) return true
  const id = /CHEF-C-0\d\d\.\d+/.exec(title)?.[0]
  return id !== undefined && characterisationCriteria().has(id)
}

/** A change's notes: its message's paragraphs and `- ` items, each with its line breaks folded. */
function notes(message: string): string[] {
  return message
    .split(/\n\s*\n|\n(?=\s*- )/)
    .map((note) => note.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

/** The note of `message` that lists `title` with a CHEF fix criterion ID, if any. */
export function noteListing(message: string, title: string): string | undefined {
  const folded = title.replace(/\s+/g, ' ')
  return notes(message).find((note) => note.includes(folded) && fixCriteriaNamed(note.replace(folded, '')).length > 0)
}

/** Whether `title` tests a retired criterion and `message` names it and one of the IDs that replaced it. */
export function replacedByOwnersRevise(message: string, title: string): boolean {
  const id = /CHEF-C-0\d\d\.\d+/.exec(title)?.[0]
  const replacements = id ? retiredCriteria().get(id) : undefined
  return id !== undefined && replacements !== undefined && message.includes(id) && replacements.some((r) => message.includes(r))
}

/** The text of `path` at `rev`, or null when the file does not exist there. */
export function fileAt(rev: string, path: string): string | null {
  try {
    return execFileSync('git', ['show', `${rev}:${path}`], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    if ((error as { status?: number }).status === 128) return null
    throw error
  }
}

/** Each `it(...)` or `test(...)` of a test file by its title (escaped quotes read as the quotes they stand for), with
 *  the text of its block up to the next one, less the comments and blank lines that lead into the next. */
export function testBlocks(text: string): Map<string, string> {
  const blocks = new Map<string, string>()
  const starts = [...text.matchAll(/^[ \t]*(?:it|test)\(\s*(['"`])((?:\\.|(?!\1)[^\\])+)\1/gm)]
  starts.forEach((start, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index : text.length
    blocks.set(start[2].replace(/\\(.)/g, '$1'), withoutTrailingComments(text.slice(start.index, end)))
  })
  return blocks
}

function withoutTrailingComments(block: string): string {
  const blockLines = block.split('\n')
  while (blockLines.length > 1 && /^\s*(\/\/.*)?$/.test(blockLines[blockLines.length - 1])) blockLines.pop()
  return blockLines.join('\n')
}

/** The assertion statements of a test block, each from the line that calls `assert` to the line closing its call. */
export function assertionStatements(block: string): string[] {
  const statements: string[] = []
  let open: { lines: string[]; depth: number } | null = null
  for (const line of block.split('\n')) {
    if (!open && /\bassert(\.\w+)?\(/.test(line)) open = { lines: [], depth: 0 }
    if (!open) continue
    open.lines.push(line)
    open.depth += (line.match(/\(/g) ?? []).length - (line.match(/\)/g) ?? []).length
    if (open.depth <= 0) {
      statements.push(open.lines.join('\n'))
      open = null
    }
  }
  return statements
}

/** Titles of the tests of `path` that differ, or are gone, between `before` and `after`. */
export function alteredTests(path: string, before: string, after: string): string[] {
  const was = fileAt(before, path)
  if (was === null) return []
  const now = testBlocks(fileAt(after, path) ?? '')
  return [...testBlocks(was)].filter(([title, block]) => now.get(title) !== block).map(([title]) => title)
}

/** Titles of the tests of `path` that `commit` adds or changes. */
export function newTests(path: string, commit: Commit): string[] {
  const was = testBlocks(fileAt(commit.parent, path) ?? '')
  return [...testBlocks(fileAt(commit.hash, path) ?? '')].filter(([title, block]) => was.get(title) !== block).map(([title]) => title)
}

/** One test's result in a run. */
export interface TestOutcome {
  file: string
  title: string
  passed: boolean
}

/** Whether an outcome is a CHEF test: its file or title names a CHEF ID or chat-engine-fixes (CHEF-C-002.5). */
export function isChefTest(outcome: TestOutcome): boolean {
  return /CHEF-|chat-engine-fixes/.test(`${outcome.file} ${outcome.title}`) || /(^|\/)chef-[^/]*$/.test(outcome.file)
}

/** Runs the daemon and web suites (or `testFiles` of them) at `rev`, with `overlay`'s test paths laid over it when
 *  given, in a detached worktree that is removed afterwards. `rev` HEAD runs in this checkout. */
export function outcomesAt(rev: string, options: { overlay?: Commit; testFiles?: string[] } = {}): TestOutcome[] {
  if (rev === 'HEAD' && !options.overlay) return outcomesIn(REPO, options.testFiles)
  const dir = mkdtempSync(join(tmpdir(), 'chef-history-'))
  git('worktree', 'add', '--detach', dir, rev)
  try {
    const overlay = options.overlay
    if (overlay) {
      const paths = overlay.files.filter((path) => isTestPath(path) && fileAt(overlay.hash, path) !== null)
      if (paths.length > 0) execFileSync('git', ['checkout', overlay.hash, '--', ...paths], { cwd: dir, stdio: 'pipe' })
    }
    for (const modules of ['turbollm/node_modules', 'turbollm/web/node_modules']) symlinkSync(join(REPO, modules), join(dir, modules))
    return outcomesIn(dir, options.testFiles)
  } finally {
    git('worktree', 'remove', '--force', dir)
  }
}

function outcomesIn(root: string, testFiles?: string[]): TestOutcome[] {
  const daemonFiles = testFiles?.filter((f) => !f.startsWith('turbollm/web/')).map((f) => f.replace(/^turbollm\//, ''))
  const webFiles = testFiles?.filter((f) => f.startsWith('turbollm/web/')).map((f) => f.replace(/^turbollm\/web\//, ''))
  return [...daemonOutcomes(join(root, 'turbollm'), daemonFiles), ...webOutcomes(join(root, 'turbollm/web'), webFiles)]
}

/** The daemon suite through node:test's TAP reporter; with no files, the globs of package.json's `test` script. */
function daemonOutcomes(cwd: string, files: string[] | undefined): TestOutcome[] {
  if (files?.length === 0) return []
  return withReportFile('daemon.tap', (report) => {
    runAllowingFailures(cwd, ['tsx', '--test', '--test-timeout=60000', '--test-concurrency=1', '--test-reporter=tap', `--test-reporter-destination=${report}`, ...(files ?? daemonTestGlobs(cwd))])
    return parseTap(readFileSync(report, 'utf8'))
  })
}

/** Runs `read` with a report file path in a scratch folder that is removed afterwards. */
function withReportFile<T>(name: string, read: (report: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'chef-report-'))
  try {
    return read(join(dir, name))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function daemonTestGlobs(cwd: string): string[] {
  const script = (JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as { scripts: { test: string } }).scripts.test
  return [...script.matchAll(/"([^"]+)"/g)].map((m) => m[1])
}

/** The web suite through vitest's JSON reporter. */
function webOutcomes(cwd: string, files: string[] | undefined): TestOutcome[] {
  if (files?.length === 0) return []
  const json = withReportFile('web.json', (report) => {
    runAllowingFailures(cwd, ['vitest', 'run', '--reporter=json', `--outputFile=${report}`, ...(files ?? [])])
    return JSON.parse(readFileSync(report, 'utf8')) as { testResults: { name: string; assertionResults: { title: string; status: string }[] }[] }
  })
  return json.testResults.flatMap((file) =>
    file.assertionResults.filter((a) => a.status === 'passed' || a.status === 'failed').map((a) => ({ file: file.name.replace(`${cwd}/`, 'turbollm/web/'), title: a.title, passed: a.status === 'passed' })),
  )
}

/** Runs `npx <args>` in `cwd`; a non-zero exit is failing tests, which the report holds; a run killed by a signal is
 *  an error. */
function runAllowingFailures(cwd: string, args: string[]): void {
  try {
    execFileSync('npx', args, { cwd, stdio: 'pipe', env: process.env, maxBuffer: 512 * 1024 * 1024 })
  } catch (error) {
    const signal = (error as { signal?: string | null }).signal
    if (signal) throw new Error(`npx ${args.slice(0, 2).join(' ')} in ${cwd} was killed by ${signal}`)
  }
}

/** Test results of a node:test TAP report: `ok` and `not ok` lines that are tests, not suites, with their file. */
function parseTap(tap: string): TestOutcome[] {
  const out: TestOutcome[] = []
  const tapLines = tap.split('\n')
  tapLines.forEach((line, index) => {
    const result = /^\s*(not ok|ok) \d+ - (.*)$/.exec(line)
    if (!result) return
    const block = tapLines.slice(index + 1, index + 12).join('\n')
    if (/type: 'suite'/.test(block.split(/\n\s*\.\.\./)[0])) return
    const file = /location: '([^']+?):\d+:\d+'/.exec(block)?.[1] ?? ''
    out.push({ file: file.replace(/^.*?\/turbollm\//, 'turbollm/'), title: result[2].replace(/ # .*$/, ''), passed: result[1] === 'ok' })
  })
  return out
}
