// Unit tests for git-actions.ts — real git subprocesses against real throwaway repos (no mocking
// of child_process or the filesystem), matching this codebase's own testing discipline for
// process-lifecycle/exec code (see robust-bash.test.ts, revert.test.ts). Pushes are tested against
// a real local bare repo used as the "remote" — a plain filesystem path is a completely valid git
// remote, so this exercises the real push/rejection code paths without touching the network.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { writeFileSync, appendFileSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildGithubCompareUrl,
  commitGitChanges,
  getGithubCompareUrl,
  getGitStatus,
  GitError,
  pushGitBranch,
} from './git-actions'
import { tmpGitRepo } from '../test-support/git-repo'
import { tmpDir } from '../test-support/tmp'

function gitSync(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', windowsHide: true }).trim()
}

/** A real repo, one commit in, on `main`, with a repo-local identity (see git-repo.ts). */
function initRepo(): string {
  return tmpGitRepo('tllm-git-actions-')
}

/** A real bare repo (a valid git remote — just a filesystem path) to push/pull against, so the
 *  push/diverged-push tests exercise the real network-shaped code path locally. HEAD is pointed
 *  at 'main' explicitly — a fresh bare repo's HEAD otherwise defaults to whatever
 *  init.defaultBranch resolves to locally (often 'master'), which doesn't exist once a push only
 *  ever creates 'main', so a later `git clone` of it fails to check anything out. */
function initBareRemote(): string {
  const dir = tmpDir('tllm-git-actions-remote-')
  gitSync(['init', '--bare', '-q'], dir)
  gitSync(['symbolic-ref', 'HEAD', 'refs/heads/main'], dir)
  return dir
}

test('getGitStatus: a plain non-repo folder reports isRepo:false', async () => {
  const dir = tmpDir('tllm-git-actions-notrepo-')
  const status = await getGitStatus(dir)
  assert.equal(status.isRepo, false)
  assert.deepEqual(status.files, [])
})

test('getGitStatus: a brand-new repo with no commits (unborn HEAD) is still isRepo:true, with an empty branch', async () => {
  const dir = tmpDir('tllm-git-actions-unborn-')
  gitSync(['init', '-b', 'main', '-q'], dir)
  const status = await getGitStatus(dir)
  assert.equal(status.isRepo, true)
  assert.equal(status.branch, '')
  assert.equal(status.detached, false)
})

test('getGitStatus: a clean tree after a commit reports no files, and the real branch name', async () => {
  const dir = initRepo()
  const status = await getGitStatus(dir)
  assert.equal(status.isRepo, true)
  assert.equal(status.branch, 'main')
  assert.deepEqual(status.files, [])
  assert.equal(status.hasRemote, false)
})

test('getGitStatus: an untracked new file shows up with the real porcelain code', async () => {
  const dir = initRepo()
  writeFileSync(join(dir, 'new.txt'), 'new\n')
  const status = await getGitStatus(dir)
  assert.deepEqual(status.files, [{ code: '??', path: 'new.txt' }])
})

test('REGRESSION: getGitStatus keeps the leading space of the FIRST entry (an unstaged modification)', async () => {
  const dir = initRepo()
  appendFileSync(join(dir, 'README.md'), 'more\n')
  const status = await getGitStatus(dir)
  // Trimming the whole porcelain output used to turn ' M README.md' into code 'M ', path 'EADME.md'.
  assert.deepEqual(status.files, [{ code: ' M', path: 'README.md' }])
  // The listed path is what the Git dialog sends back for a selective commit — git must accept it.
  const result = await commitGitChanges(dir, 'update readme', status.files.map((f) => f.path))
  assert.equal(result.filesCommitted, 1)
})

// The Git dialog sends the listed paths back for a selective commit. Plain `--porcelain=v1`
// C-quoted these ('"my notes.txt"', '"caf\303\251.txt"') and printed a rename as 'old -> new',
// none of which `git add` accepts.
test('REGRESSION: paths with spaces or non-ASCII characters are listed as-is, and a selective commit of them works', async () => {
  const dir = initRepo()
  writeFileSync(join(dir, 'my notes.txt'), 'n\n')
  writeFileSync(join(dir, 'café.txt'), 'c\n')
  writeFileSync(join(dir, 'other.txt'), 'o\n')
  const status = await getGitStatus(dir)
  assert.deepEqual(status.files.map((f) => f.path).sort(), ['café.txt', 'my notes.txt', 'other.txt'])
  const result = await commitGitChanges(dir, 'add two', status.files.map((f) => f.path).filter((p) => p !== 'other.txt'))
  assert.equal(result.filesCommitted, 2)
  assert.deepEqual((await getGitStatus(dir)).files, [{ code: '??', path: 'other.txt' }])
})

test('REGRESSION: a staged rename is listed under its new path, and a selective commit of it works', async () => {
  const dir = initRepo()
  gitSync(['mv', 'README.md', 'GUIDE.md'], dir)
  writeFileSync(join(dir, 'other.txt'), 'o\n')
  const status = await getGitStatus(dir)
  assert.deepEqual(status.files, [{ code: 'R ', path: 'GUIDE.md' }, { code: '??', path: 'other.txt' }])
  await commitGitChanges(dir, 'rename the readme', ['GUIDE.md'])
  assert.equal(gitSync(['ls-files'], dir), 'GUIDE.md')
  assert.deepEqual((await getGitStatus(dir)).files, [{ code: '??', path: 'other.txt' }])
})

test('REGRESSION: a selective commit takes each path literally, not as a glob', async () => {
  const dir = initRepo()
  writeFileSync(join(dir, '[ab].txt'), 'g\n')
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  gitSync(['add', '-A'], dir)
  gitSync(['commit', '-q', '-m', 'two files'], dir)
  rmSync(join(dir, '[ab].txt'))
  appendFileSync(join(dir, 'a.txt'), 'more\n')
  await commitGitChanges(dir, 'remove the bracket file', ['[ab].txt'])
  // As a glob, '[ab].txt' also matched a.txt and committed a change that was never selected.
  assert.deepEqual((await getGitStatus(dir)).files, [{ code: ' M', path: 'a.txt' }])
})

test('getGitStatus: a configured remote is reflected in hasRemote', async () => {
  const dir = initRepo()
  const remote = initBareRemote()
  gitSync(['remote', 'add', 'origin', remote], dir)
  const status = await getGitStatus(dir)
  assert.equal(status.hasRemote, true)
})

test('getGitStatus: after pushing with tracking, ahead/behind reflects an un-pushed local commit', async () => {
  const dir = initRepo()
  const remote = initBareRemote()
  gitSync(['remote', 'add', 'origin', remote], dir)
  gitSync(['push', '-u', 'origin', 'main'], dir)
  let status = await getGitStatus(dir)
  assert.equal(status.hasUpstream, true)
  assert.equal(status.ahead, 0)
  assert.equal(status.behind, 0)

  appendFileSync(join(dir, 'README.md'), 'more\n')
  gitSync(['commit', '-aq', '-m', 'second'], dir)
  status = await getGitStatus(dir)
  assert.equal(status.ahead, 1)
  assert.equal(status.behind, 0)
})

test('commitGitChanges: rejects an empty/whitespace-only message without touching git', async () => {
  const dir = initRepo()
  writeFileSync(join(dir, 'new.txt'), 'x\n')
  await assert.rejects(() => commitGitChanges(dir, '   '), GitError)
  // Nothing was staged/committed by the rejected call.
  const status = await getGitStatus(dir)
  assert.deepEqual(status.files, [{ code: '??', path: 'new.txt' }])
})

test('commitGitChanges: rejects when the working tree is clean (nothing to commit)', async () => {
  const dir = initRepo()
  await assert.rejects(() => commitGitChanges(dir, 'a message'), /Nothing to commit/)
})

test('commitGitChanges: default (no files given) stages and commits everything', async () => {
  const dir = initRepo()
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  writeFileSync(join(dir, 'b.txt'), 'b\n')
  const result = await commitGitChanges(dir, 'add a and b')
  assert.equal(result.filesCommitted, 2)
  assert.match(result.hash, /^[0-9a-f]{40}$/)
  const status = await getGitStatus(dir)
  assert.deepEqual(status.files, [])
})

// The staged list was read with execFile's default 1 MiB stdout buffer and any failure taken for
// an empty list: committing a new folder of generated files (a build output, a vendored tree)
// answered "Nothing staged" with every file staged, and no commit made.
// 14,000 files is slow on a Windows CI runner (every file is scanned, and with Git for Windows' default autocrlf each
// one also prints a line-ending warning), so this repo converts nothing and the test gets headroom: what it pins is the
// size of the list, not the speed of the runner.
// Not on a hosted Windows runner: there `git add` of 14,000 files took over 2 minutes, which says nothing about the
// 1 MiB output limit this pins (execFile's maxBuffer, the same on every platform). It runs on Linux CI and on a
// Windows dev machine.
// Commit-all of a new folder of `count` files, then the count and a clean tree. 14000 lines of `gen/<80 characters>` is
// about 1.19 MB. Many short names rather than fewer long ones: the full path stays well under Windows' 260-character
// limit, past which `git add` fails with "Filename too long" unless core.longpaths is set.
async function commitGeneratedFolder(count: number): Promise<void> {
  const dir = initRepo()
  gitSync(['config', 'core.autocrlf', 'false'], dir)
  mkdirSync(join(dir, 'gen'))
  for (let i = 0; i < count; i++) writeFileSync(join(dir, 'gen', `${String(i).padStart(5, '0')}-${'x'.repeat(70)}.txt`), `${i}\n`)
  const result = await commitGitChanges(dir, 'add the generated files')
  assert.equal(result.filesCommitted, count)
  assert.deepEqual((await getGitStatus(dir)).files, [])
}

test('REGRESSION: committing everything works when the staged file list is over 1 MiB', {
  timeout: 300_000,
  skip: process.platform === 'win32' && process.env.CI === 'true' && '14,000 files is too slow on a hosted Windows runner',
}, async () => {
  await commitGeneratedFolder(14_000)
})

// The same code path (status, `git add`, the staged-list read, the commit, the count) at a tenth of the size, so the
// Windows CI job covers it too. Its list is under 1 MiB, so it does not pin the buffer limit: the full case above does.
test('REGRESSION: committing everything works for a large new folder (scaled down)', { timeout: 300_000 }, async () => {
  await commitGeneratedFolder(1_400)
})

test('commitGitChanges: an explicit file list stages ONLY those paths, leaving the rest untouched', async () => {
  const dir = initRepo()
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  writeFileSync(join(dir, 'b.txt'), 'b\n')
  const result = await commitGitChanges(dir, 'add only a', ['a.txt'])
  assert.equal(result.filesCommitted, 1)
  const status = await getGitStatus(dir)
  assert.deepEqual(status.files, [{ code: '??', path: 'b.txt' }])
})

// The Git dialog sends every path but the ones unticked, and they all went to one `git add`. Past
// the OS limit on a command line the spawn failed before git ran, and nothing was committed:
// ENAMETOOLONG on Windows at 32,767 characters (a few hundred paths, here 399 of 83 characters),
// E2BIG on Linux at about 2 MB. GIT_TRACE logs each git call the commit makes, on any platform.
test('REGRESSION: a selection longer than one command line holds is staged in several git add calls and committed', async () => {
  const dir = initRepo()
  mkdirSync(join(dir, 'src'))
  const files = Array.from({ length: 400 }, (_, i) => `src/${String(i).padStart(5, '0')}-${'x'.repeat(70)}.ts`)
  for (const f of files) writeFileSync(join(dir, f), 'let a\n')
  gitSync(['add', '-A'], dir)
  gitSync(['commit', '-q', '-m', 'the sources'], dir)
  for (const f of files) writeFileSync(join(dir, f), 'let a = 1\n') // a formatter run over all of them
  const [unticked, ...selected] = files
  assert.ok(selected.join(' ').length > 32_767, 'one git add of the selection is past Windows\' limit')

  const trace = join(tmpDir('tllm-git-actions-trace-'), 'trace.log')
  const before = process.env.GIT_TRACE
  process.env.GIT_TRACE = trace
  let result: Awaited<ReturnType<typeof commitGitChanges>>
  try {
    result = await commitGitChanges(dir, 'format', selected)
  } finally {
    if (before === undefined) delete process.env.GIT_TRACE
    else process.env.GIT_TRACE = before
  }
  const adds = readFileSync(trace, 'utf-8').split('\n').filter((l) => l.includes('trace: built-in: git add -- '))
  assert.ok(adds.length > 1, `staged in ${adds.length} git add call(s)`)
  for (const l of adds) assert.ok(l.length < 32_767, 'each one fits on a Windows command line')
  assert.equal(result.filesCommitted, selected.length)
  assert.deepEqual((await getGitStatus(dir)).files, [{ code: ' M', path: unticked }])
})

test('commitGitChanges: refuses a path outside the repo root (containment), without staging anything', async () => {
  const dir = initRepo()
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  const outside = join(tmpDir('tllm-git-actions-outside-'), 'not-in-repo.txt')
  await assert.rejects(
    () => commitGitChanges(dir, 'escape attempt', [outside]),
    /outside the repo/,
  )
  const status = await getGitStatus(dir)
  // a.txt is still untracked — the rejected call never ran `git add`.
  assert.deepEqual(status.files, [{ code: '??', path: 'a.txt' }])
})

// git stages a symlink as a link and reads '~/x' as a literal in-repo path, so neither is "outside
// the repo". The write-tool guard (which follows links and applies pi's '~' expansion) refused both.
test('REGRESSION: a selective commit of an in-repo symlink to an outside or missing target, or of a path under a directory named "~", works', async () => {
  const dir = initRepo()
  mkdirSync(join(dir, '~'))
  writeFileSync(join(dir, '~', 'notes.md'), 'n\n')
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  const links = process.platform !== 'win32' // creating symlinks needs a privilege on Windows
  if (links) {
    symlinkSync(join('..', 'shared', 'config.json'), join(dir, 'shared.json')) // dangling
    symlinkSync(tmpDir('tllm-git-actions-outside-'), join(dir, 'outside-dir')) // existing, outside
  }
  const status = await getGitStatus(dir)
  assert.ok(status.files.some((f) => f.path === '~/'), JSON.stringify(status.files))
  await commitGitChanges(dir, 'the tilde dir', ['~/'])
  assert.equal(gitSync(['ls-files', '--', '~'], dir), '~/notes.md')
  if (links) {
    await commitGitChanges(dir, 'the links', ['shared.json', 'outside-dir'])
    assert.equal(gitSync(['ls-files', '-s', '--', 'shared.json'], dir).split(' ')[0], '120000', 'staged as a link')
  }
  assert.deepEqual((await getGitStatus(dir)).files, [{ code: '??', path: 'a.txt' }])
})

// Porcelain prints paths relative to the repository's top level whatever the cwd, while `git add`
// reads them relative to the cwd. A session opened at a repo subfolder (a monorepo package) could
// not commit selectively at all, and commit-all committed the whole repository.
test('REGRESSION: a session at a repo subfolder lists, stages and commits only that folder', async () => {
  const dir = initRepo()
  const sub = join(dir, 'packages', 'web')
  mkdirSync(sub, { recursive: true })
  mkdirSync(join(dir, 'secret'))
  writeFileSync(join(sub, 'a.ts'), 'a\n')
  writeFileSync(join(sub, 'c.ts'), 'c\n')
  writeFileSync(join(dir, 'secret', 'b.txt'), 'b\n')
  gitSync(['add', '-A'], dir)
  gitSync(['commit', '-q', '-m', 'files'], dir)
  for (const f of [join(sub, 'a.ts'), join(sub, 'c.ts'), join(dir, 'secret', 'b.txt')]) appendFileSync(f, 'more\n')

  const status = await getGitStatus(sub)
  assert.deepEqual(status.files, [{ code: ' M', path: 'a.ts' }, { code: ' M', path: 'c.ts' }])
  // A path in the repo but outside the session's folder is still refused.
  await assert.rejects(() => commitGitChanges(sub, 'escape', [join('..', '..', 'secret', 'b.txt')]), /outside the repo/)

  const selective = await commitGitChanges(sub, 'only a', ['a.ts'])
  assert.equal(selective.filesCommitted, 1)
  assert.equal(gitSync(['show', '--name-only', '--format=', 'HEAD'], dir), 'packages/web/a.ts')

  const all = await commitGitChanges(sub, 'the rest of the package')
  assert.equal(all.filesCommitted, 1)
  assert.equal(gitSync(['show', '--name-only', '--format=', 'HEAD'], dir), 'packages/web/c.ts')
  assert.deepEqual((await getGitStatus(dir)).files, [{ code: ' M', path: 'secret/b.txt' }], 'outside the folder: untouched')
})

test('REGRESSION: a session at a repo subfolder refuses to commit while changes outside the folder are staged', async () => {
  const dir = initRepo()
  const sub = join(dir, 'packages', 'web')
  mkdirSync(sub, { recursive: true })
  mkdirSync(join(dir, 'secret'))
  writeFileSync(join(sub, 'a.ts'), 'a\n')
  writeFileSync(join(dir, 'secret', 'b.txt'), 'b\n')
  writeFileSync(join(dir, 'secret', 'moved.txt'), 'moved\n')
  gitSync(['add', '-A'], dir)
  gitSync(['commit', '-q', '-m', 'files'], dir)
  const head = gitSync(['rev-parse', 'HEAD'], dir)
  appendFileSync(join(sub, 'a.ts'), 'more\n')
  appendFileSync(join(dir, 'secret', 'b.txt'), 'more\n')
  gitSync(['add', '-A'], sub) // what an agent's `git add -A` in the package does: stages the whole repo

  assert.deepEqual((await getGitStatus(sub)).files, [{ code: 'M ', path: 'a.ts' }], 'the dialog lists only the folder')
  await assert.rejects(() => commitGitChanges(sub, 'all'), /outside this folder are already staged \(secret\/b\.txt\)/)
  await assert.rejects(() => commitGitChanges(sub, 'only a', ['a.ts']), /secret\/b\.txt/)
  assert.equal(gitSync(['rev-parse', 'HEAD'], dir), head, 'nothing committed')

  // A staged move into the folder takes a file away from outside it: refused by its old path.
  gitSync(['reset', '-q', '--', join(dir, 'secret', 'b.txt')], dir)
  gitSync(['mv', join(dir, 'secret', 'moved.txt'), join(sub, 'moved.txt')], dir)
  await assert.rejects(() => commitGitChanges(sub, 'all'), /\(secret\/moved\.txt\)/)
  gitSync(['mv', join(sub, 'moved.txt'), join(dir, 'secret', 'moved.txt')], dir)

  const result = await commitGitChanges(sub, 'only the package')
  assert.equal(result.filesCommitted, 1)
  assert.equal(gitSync(['show', '--name-only', '--format=', 'HEAD'], dir), 'packages/web/a.ts')
  assert.deepEqual((await getGitStatus(dir)).files, [{ code: ' M', path: 'secret/b.txt' }])
})

test('REGRESSION: a subfolder session in a merge with changes staged outside the folder is told to finish it from the top level, not to unstage them', async () => {
  const dir = initRepo()
  const sub = join(dir, 'packages', 'web')
  mkdirSync(sub, { recursive: true })
  mkdirSync(join(dir, 'secret'))
  writeFileSync(join(sub, 'a.ts'), 'a\n')
  writeFileSync(join(dir, 'secret', 'b.txt'), 'b\n')
  gitSync(['add', '-A'], dir)
  gitSync(['commit', '-q', '-m', 'files'], dir)
  gitSync(['checkout', '-q', '-b', 'other'], dir)
  appendFileSync(join(sub, 'a.ts'), 'other\n')
  appendFileSync(join(dir, 'secret', 'b.txt'), 'other-b\n')
  gitSync(['commit', '-q', '-a', '-m', 'other'], dir)
  gitSync(['checkout', '-q', 'main'], dir)
  appendFileSync(join(sub, 'a.ts'), 'main\n')
  gitSync(['commit', '-q', '-a', '-m', 'main'], dir)
  const head = gitSync(['rev-parse', 'HEAD'], dir)
  // The agent merges from its package and hits a conflict there; the change outside merges cleanly
  // and is staged by the merge itself.
  assert.throws(() => gitSync(['merge', 'other'], sub)) // exit 1: conflict in a.ts
  assert.equal(gitSync(['status', '--porcelain', '--', 'secret'], dir), 'M  secret/b.txt')
  writeFileSync(join(sub, 'a.ts'), 'a\nresolved\n')

  for (const files of [undefined, ['a.ts']]) {
    const e = await commitGitChanges(sub, 'merge', files).then(() => null, (err: Error) => err)
    assert.match(e?.message ?? '', /^A merge is in progress, .*\(secret\/b\.txt\)\. .*top level/)
    assert.doesNotMatch(e?.message ?? '', /[Uu]nstage|reset|restore/)
    assert.match(e?.message ?? '', /outside this folder are already staged/, 'POST /git/commit maps this to 409')
  }
  assert.equal(gitSync(['rev-parse', 'HEAD'], dir), head, 'nothing committed')
  assert.equal(gitSync(['diff', '--cached', '--name-only', '--', 'secret'], dir), 'secret/b.txt', 'the merge result is left staged')
})

test('REGRESSION: a subfolder session is told about a rebase only while one is stopped, not after its conflicted last pick was continued', async () => {
  for (const backend of ['--merge', '--apply']) {
    const dir = initRepo()
    const sub = join(dir, 'packages', 'web')
    mkdirSync(sub, { recursive: true })
    mkdirSync(join(dir, 'secret'))
    writeFileSync(join(sub, 'a.ts'), 'a\n')
    writeFileSync(join(dir, 'secret', 'b.txt'), 'b\n')
    gitSync(['add', '-A'], dir)
    gitSync(['commit', '-q', '-m', 'files'], dir)
    gitSync(['checkout', '-q', '-b', 'upstream'], dir)
    appendFileSync(join(sub, 'a.ts'), 'upstream\n')
    gitSync(['commit', '-q', '-a', '-m', 'upstream'], dir)
    gitSync(['checkout', '-q', 'main'], dir)
    appendFileSync(join(sub, 'a.ts'), 'main\n')
    appendFileSync(join(dir, 'secret', 'b.txt'), 'main\n')
    gitSync(['commit', '-q', '-a', '-m', 'main'], dir)
    gitSync(['format-patch', '-q', '-1', '-o', join(dir, '.git', 'patches')], dir)
    // The same package opened through a symlink: git prints '../../.git/...' counted from the real folder.
    const sessions = [sub]
    if (process.platform !== 'win32') { // creating symlinks needs a privilege on Windows
      sessions.push(join(tmpDir('tllm-git-actions-link-'), 'proj'))
      symlinkSync(sub, sessions[1])
    }

    // A `pull --rebase` whose one local commit conflicts in the package; its change outside the
    // package applies cleanly and is staged by the rebase.
    assert.throws(() => gitSync(['rebase', backend, 'upstream'], sub))
    const head = gitSync(['rev-parse', 'HEAD'], dir)
    writeFileSync(join(sub, 'a.ts'), 'a\nresolved\n')
    for (const session of sessions) {
      const stopped = await commitGitChanges(session, 'x').then(() => null, (err: Error) => err)
      assert.match(stopped?.message ?? '', /^A rebase is in progress, .*\(secret\/b\.txt\)\. .*top level/, `${backend} ${session}`)
    }
    assert.equal(gitSync(['rev-parse', 'HEAD'], dir), head, 'nothing committed')

    // Continued to the end: git keeps REBASE_HEAD, but no rebase is in progress any more.
    gitSync(['add', 'a.ts'], sub)
    execFileSync('git', ['rebase', '--continue'], { cwd: sub, stdio: 'pipe', windowsHide: true, env: { ...process.env, GIT_EDITOR: ':' } })
    appendFileSync(join(sub, 'a.ts'), 'agent\n')
    appendFileSync(join(dir, 'secret', 'b.txt'), 'agent\n')
    gitSync(['add', '-A'], sub)
    const plain = /^Changes outside this folder are already staged \(secret\/b\.txt\) .*git reset --/
    const after = await commitGitChanges(sub, 'x').then(() => null, (err: Error) => err)
    assert.match(after?.message ?? '', plain, backend)

    // A stopped `git am` also uses rebase-apply; it is not a rebase, but its patch's change outside
    // the package is staged the same way, so unstaging it is not advised either.
    gitSync(['reset', '-q', '--hard', 'upstream'], dir)
    assert.throws(() => gitSync(['am', '-q', '--3way', join(dir, '.git', 'patches', '0001-main.patch')], sub))
    writeFileSync(join(sub, 'a.ts'), 'a\nresolved\n')
    for (const session of sessions) {
      const am = await commitGitChanges(session, 'x').then(() => null, (err: Error) => err)
      assert.match(am?.message ?? '', /^A patch application \(git am\) is in progress, .*\(secret\/b\.txt\)\. .*top level/, `${backend} ${session}, git am`)
      assert.doesNotMatch(am?.message ?? '', /rebase|[Uu]nstage|reset|restore/, `${backend} ${session}, git am`)
    }
  }
})

test('REGRESSION: the advice for changes staged outside a subfolder session works before the first commit', async () => {
  const dir = tmpDir('tllm-git-actions-unborn-')
  gitSync(['init', '-q', '-b', 'main'], dir)
  gitSync(['config', 'user.email', 'test@example.com'], dir)
  gitSync(['config', 'user.name', 'Test'], dir)
  const sub = join(dir, 'packages', 'web')
  mkdirSync(sub, { recursive: true })
  mkdirSync(join(dir, 'secret'))
  writeFileSync(join(sub, 'a.ts'), 'a\n')
  writeFileSync(join(dir, 'secret', 'b.txt'), 'b\n')
  gitSync(['add', '-A'], sub)

  const e = await commitGitChanges(sub, 'first', ['a.ts']).then(() => null, (err: Error) => err)
  const advised = /\((git [^)<]*?)(?: -- <path>)?\)/.exec(e?.message ?? '')
  assert.ok(advised, `names an unstage command: ${e?.message}`)
  gitSync([...advised[1].split(' ').slice(1), '-q', '--', join('..', '..', 'secret', 'b.txt')], sub) // as advised
  const result = await commitGitChanges(sub, 'first', ['a.ts'])
  assert.equal(result.filesCommitted, 1)
  assert.equal(gitSync(['show', '--name-only', '--format=', 'HEAD'], dir), 'packages/web/a.ts')
})

test('pushGitBranch: no remote configured reports the no_remote reason, not a thrown error', async () => {
  const dir = initRepo()
  const result = await pushGitBranch(dir)
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.reason, 'no_remote')
})

test('pushGitBranch: a detached HEAD is refused before ever attempting a push', async () => {
  const dir = initRepo()
  const remote = initBareRemote()
  gitSync(['remote', 'add', 'origin', remote], dir)
  const headSha = gitSync(['rev-parse', 'HEAD'], dir)
  gitSync(['checkout', '-q', headSha], dir) // detach
  const result = await pushGitBranch(dir)
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.reason, 'detached_head')
})

test('pushGitBranch: a real push to a local bare remote succeeds and sets upstream on first push', async () => {
  const dir = initRepo()
  const remote = initBareRemote()
  gitSync(['remote', 'add', 'origin', remote], dir)
  const result = await pushGitBranch(dir)
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.remote, 'origin')
    assert.equal(result.branch, 'main')
  }
  const status = await getGitStatus(dir)
  assert.equal(status.hasUpstream, true)
})

test('pushGitBranch: a diverged remote is rejected as "diverged", never force-pushed', async () => {
  const remote = initBareRemote()
  const a = initRepo()
  gitSync(['remote', 'add', 'origin', remote], a)
  const first = await pushGitBranch(a)
  assert.equal(first.ok, true)

  // A second, independent clone of the SAME remote — diverges by committing without ever
  // fetching a's later commit.
  const b = tmpDir('tllm-git-actions-clone-')
  gitSync(['clone', '-q', remote, '.'], b)
  gitSync(['config', 'user.email', 'test@example.com'], b)
  gitSync(['config', 'user.name', 'Test'], b)
  writeFileSync(join(b, 'from-b.txt'), 'b\n')
  gitSync(['add', 'from-b.txt'], b)
  gitSync(['commit', '-q', '-m', 'from b'], b)
  const pushedB = await pushGitBranch(b)
  assert.equal(pushedB.ok, true) // b pushes first, moving the remote ahead of a's local view

  // a is now behind the remote — its push must be rejected, not force-pushed.
  appendFileSync(join(a, 'README.md'), 'from a, unaware of b\n')
  gitSync(['commit', '-aq', '-m', 'from a'], a)
  const result = await pushGitBranch(a)
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.reason, 'diverged')

  // Confirm nothing was force-pushed: the remote's tip is still b's commit, not a rewritten
  // history discarding it.
  const remoteTip = gitSync(['log', '-1', '--format=%s', 'HEAD'], b)
  assert.equal(remoteTip, 'from b')
})

test('buildGithubCompareUrl: parses an https GitHub remote', () => {
  assert.equal(
    buildGithubCompareUrl('https://github.com/acme/widgets.git', 'feature/x'),
    'https://github.com/acme/widgets/compare/feature%2Fx?expand=1',
  )
})

test('buildGithubCompareUrl: parses an ssh GitHub remote', () => {
  assert.equal(
    buildGithubCompareUrl('git@github.com:acme/widgets.git', 'main'),
    'https://github.com/acme/widgets/compare/main?expand=1',
  )
})

test('buildGithubCompareUrl: a non-GitHub remote resolves to null, not an error', () => {
  assert.equal(buildGithubCompareUrl('https://gitlab.com/acme/widgets.git', 'main'), null)
  assert.equal(buildGithubCompareUrl('/local/bare/repo', 'main'), null)
})

test('getGithubCompareUrl: no origin remote resolves to null', async () => {
  const dir = initRepo()
  assert.equal(await getGithubCompareUrl(dir, 'main'), null)
})

test('getGithubCompareUrl: a GitHub-style origin resolves the real compare URL', async () => {
  const dir = initRepo()
  gitSync(['remote', 'add', 'origin', 'https://github.com/acme/widgets.git'], dir)
  assert.equal(await getGithubCompareUrl(dir, 'main'), 'https://github.com/acme/widgets/compare/main?expand=1')
})
