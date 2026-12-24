// The branch history as inspect:chef-characterisation-commits and inspect:chef-suites-and-branch read it
// (CHEF-C-001.1, CHEF-C-001.2, CHEF-C-002.1, CHEF-C-002.3). Read-only git queries on the repository holding this file.
//
// Conventions the checks rely on (stated for the implementer, from CHEF-C-100 and the seam plan section 2):
// - The branch head is HEAD on the branch itself; on a tree that merged the branch (an integration branch), it is the
//   second parent of the merge on HEAD's first-parent line that brought the branch in (chefHead).
// - The nsfw-blur branch is read where the history holds it (nsfwBlurTip): the branch itself, or, after a rewrite of
//   author identity only (git filter-branch leaves the branch on the commit it had), its rewritten copy. Every check reads
//   the branch up to its head, so features merged beside it are not judged as its changes.
// - The base is the first-parent parent of the branch's first `test(chat-engine-fixes)` commit (CHEF_BASE overrides).
// - A change commit is a non-merge first-parent commit since the base that changes program source (a file under
//   `turbollm/src/` or `turbollm/web/src/` that is not a test, test support or test fixture). Its message names the
//   one engineering criterion of its change (`CHEF-C-1nn`); RP-35 may take up to three commits naming CHEF-C-104.
// - A test-only commit changes only tests and test support. Characterisation test files are named
//   `*.characterisation.test.ts` or `*.characterisation.test.tsx`.
// - A change's notes (its commit message) list each characterisation test it alters by the test's full name, with the
//   CHEF fix criterion ID (`CHEF-C-0nn.n` of a requirement not marked "Characterisation.") that names the new outcome.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = fileURLToPath(new URL('../../../../../', import.meta.url))
export const NSFW_BLUR_BRANCH = 'dexter/media-generation-nsfw-blur-web-typescript'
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

/** The two parent tests moved to the manifest seam (CHEF-C-107), which CHEF-C-002.1 allows to change. */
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
  subject: string
  message: string
  files: string[]
}

export function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim()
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

/** The non-merge first-parent commits from `from` (exclusive) to the branch head, oldest first. */
export function firstParentCommits(from: string): Commit[] {
  return lines(git('rev-list', '--first-parent', '--no-merges', '--reverse', `${from}..${chefHead()}`)).map((hash) => ({
    hash,
    subject: git('log', '-1', '--format=%s', hash),
    message: git('log', '-1', '--format=%B', hash),
    files: lines(git('diff-tree', '--no-commit-id', '--name-only', '-r', '--no-renames', hash)),
  }))
}

/** The chat-engine-fixes branch head (see the conventions above). */
export function chefHead(): string {
  if (firstChefTestCommit('HEAD')) return git('rev-parse', 'HEAD')
  const merges = lines(git('rev-list', '--first-parent', '--merges', `${nsfwBlurTip('HEAD')}..HEAD`))
  const merge = merges.find((hash) => firstChefTestCommit(`${hash}^2`) !== undefined)
  if (!merge) throw new Error('no test(chat-engine-fixes) commit since the nsfw-blur branch, on HEAD or on a branch it merged')
  return git('rev-parse', `${merge}^2`)
}

/** The nsfw-blur branch's tip as `head`'s history holds it: the branch when `head` descends from it, else the one
 *  ancestor of `head` with the tip's tree, author date and message, the copy an author-identity rewrite leaves (the
 *  repository's `refs/original` records such a filter-branch run). Throws when `head` holds neither. */
export function nsfwBlurTip(head: string): string {
  const tip = git('rev-parse', NSFW_BLUR_BRANCH)
  if (isAncestor(tip, head)) return tip
  const identity = (commit: string) => git('log', '-1', '--format=%T %at%n%B', commit)
  const tipIdentity = identity(tip)
  const tree = git('rev-parse', `${tip}^{tree}`)
  const copies = lines(git('log', '--format=%H %T', head))
    .filter((line) => line.endsWith(` ${tree}`))
    .map((line) => line.slice(0, 40))
    .filter((commit) => identity(commit) === tipIdentity)
  if (copies.length !== 1) throw new Error(`${head} holds neither ${NSFW_BLUR_BRANCH} nor one rewritten copy of it (${copies.length} found)`)
  return copies[0]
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

/** The CHEF base commit (see the conventions above). */
export function chefBase(): string {
  if (process.env.CHEF_BASE) return git('rev-parse', process.env.CHEF_BASE)
  const first = firstChefTestCommit(chefHead())
  if (!first) throw new Error('no test(chat-engine-fixes) commit since the nsfw-blur branch')
  return git('rev-parse', `${first}^1`)
}

/** The oldest `test(chat-engine-fixes)` commit on `head`'s first-parent line since the nsfw-blur branch. */
function firstChefTestCommit(head: string): string | undefined {
  const firstParent = lines(git('log', '--first-parent', '--reverse', '--format=%H %s', `${nsfwBlurTip(head)}..${head}`))
  return firstParent.find((line) => line.slice(41).startsWith('test(chat-engine-fixes)'))?.slice(0, 40)
}

export function isChangeCommit(commit: Commit): boolean {
  return commit.files.some(isProgramSource)
}

export function isTestOnlyCommit(commit: Commit): boolean {
  return commit.files.length > 0 && commit.files.every(isTestPath)
}

/** The engineering criteria a commit message names, in CHEF-C-100's list. */
export function engineeringCriteria(message: string): string[] {
  const named = new Set(message.match(/CHEF-C-1\d\d\b/g) ?? [])
  return CHANGE_ORDER.map((c) => c.criterion).filter((id) => named.has(id))
}

/** Whether a test-only commit's message names one of `ids` (a product criterion prefix such as CHEF-C-050 matches
 *  CHEF-C-050 and CHEF-C-050.2). */
export function namesAny(message: string, ids: readonly string[]): boolean {
  return ids.some((id) => new RegExp(`${id.replace(/\./g, '\\.')}(\\b|\\.)`).test(message))
}

/** Product criteria of common.md whose requirement is marked "Characterisation." (their children pin today). */
export function characterisationRequirements(): Set<string> {
  const common = readFileSync(join(REPO, 'specs/chat-engine-fixes/common.md'), 'utf8')
  const out = new Set<string>()
  for (const match of common.matchAll(/^- \*\*(CHEF-C-0\d\d)\*\* [^\n]*Characterisation\./gm)) out.add(match[1])
  return out
}

/** The fix criteria a message names: `CHEF-C-0nn.n` whose requirement is not a characterisation one. */
export function fixCriteriaNamed(message: string): string[] {
  const characterisation = characterisationRequirements()
  return [...new Set(message.match(/CHEF-C-0\d\d\.\d+/g) ?? [])].filter((id) => !characterisation.has(id.replace(/\.\d+$/, '')))
}

/** The text of `path` at `rev`, or null when absent there. */
export function fileAt(rev: string, path: string): string | null {
  try {
    return execFileSync('git', ['show', `${rev}:${path}`], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}

/** Each `it(...)` or `test(...)` of a test file by its title, with the text of its block up to the next one. */
export function testBlocks(text: string): Map<string, string> {
  const blocks = new Map<string, string>()
  const starts = [...text.matchAll(/^\s*(?:it|test)\(\s*(['"`])(.+?)\1/gm)]
  starts.forEach((start, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index : text.length
    blocks.set(start[2], text.slice(start.index, end))
  })
  return blocks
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

/** Test files that existed at `base` and differ or are gone at the branch head. */
export function alteredExistingTestFiles(base: string): string[] {
  return lines(git('diff', '--name-only', '--no-renames', '--diff-filter=MD', base, chefHead())).filter(isTestFile)
}

/** Test files changed between `base` and `commit`, as of `commit`. */
export function testPathsUpTo(base: string, commit: string): string[] {
  return lines(git('diff', '--name-only', '--no-renames', '--diff-filter=AM', base, commit)).filter(isTestPath)
}

/** Runs `testFiles` on a detached worktree of `base` with every test path of `commit` laid over it; resolves with the
 *  failures (empty when all pass). Node modules are linked from this checkout; the worktree is removed afterwards. */
export function runOnBase(base: string, commit: string, testFiles: string[]): string[] {
  const dir = execFileSync('mktemp', ['-d', join(process.env.TMPDIR ?? '/tmp', 'chef-base-XXXXXX')], { encoding: 'utf8' }).trim()
  execFileSync('git', ['worktree', 'add', '--detach', dir, base], { cwd: REPO, stdio: 'pipe' })
  try {
    const tip = git('rev-parse', commit)
    const paths = testPathsUpTo(base, tip)
    if (paths.length > 0) execFileSync('git', ['checkout', tip, '--', ...paths], { cwd: dir, stdio: 'pipe' })
    for (const modules of ['turbollm/node_modules', 'turbollm/web/node_modules']) execFileSync('ln', ['-s', join(REPO, modules), join(dir, modules)])
    const failures: string[] = []
    const daemon = testFiles.filter((f) => !f.startsWith('turbollm/web/')).map((f) => f.replace(/^turbollm\//, ''))
    const web = testFiles.filter((f) => f.startsWith('turbollm/web/')).map((f) => f.replace(/^turbollm\/web\//, ''))
    const run = (cwd: string, args: string[], files: string[]) => {
      if (files.length === 0) return
      try {
        execFileSync('npx', [...args, ...files], { cwd, stdio: 'pipe', env: process.env, maxBuffer: 256 * 1024 * 1024 })
      } catch (error) {
        const output = String((error as { stdout?: Buffer }).stdout ?? '')
        failures.push(`${files.join(', ')}: ${output.split('\n').filter((l) => /✖|FAIL|AssertionError/.test(l)).slice(0, 20).join('\n')}`)
      }
    }
    run(join(dir, 'turbollm'), ['tsx', '--test', '--test-concurrency=1'], daemon)
    run(join(dir, 'turbollm/web'), ['vitest', 'run'], web)
    return failures
  } finally {
    git('worktree', 'remove', '--force', dir)
  }
}
