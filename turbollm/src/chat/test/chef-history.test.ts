// inspect:chef-characterisation-commits and inspect:chef-suites-and-branch (CHEF-C-001.1, CHEF-C-001.2, CHEF-C-002.1,
// CHEF-C-002.3, CHEF-C-100) as scripted checks QA can run at the branch head: they read the branch's history with git
// (conventions in test-support/chef-history.ts). Two steps are heavy and run only when asked: running each change's
// characterisation tests on the base (CHEF_HISTORY_RUN_BASE=1) and running both whole suites (CHEF_RUN_SUITES=1).
// Before the changes are made the history holds no change commit, so CHEF-C-001.1 and CHEF-C-001.2 fail there.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  alteredExistingTestFiles,
  alteredTests,
  assertionStatements,
  CHANGE_ORDER,
  chefBase,
  chefHead,
  type Commit,
  engineeringCriteria,
  firstParentCommits,
  fileAt,
  fixCriteriaNamed,
  git,
  isAncestor,
  isChangeCommit,
  isCharacterisationFile,
  isTestFile,
  isTestOnlyCommit,
  MAIN_BRANCH,
  MOVED_PARENT_TESTS,
  MOVED_WORKFLOW_TESTS,
  namesAny,
  NSFW_BLUR_BRANCH,
  nsfwBlurTip,
  REPO,
  runOnBase,
  testBlocks,
} from './test-support/chef-history'

interface Change {
  criterion: string
  commits: Commit[]
  /** Test-only commits before the change's first commit that name a criterion it serves. */
  testOnly: Commit[]
}

/** The listed changes found in the history, in history order. */
function changes(history: Commit[]): Change[] {
  const found: Change[] = []
  history.forEach((commit, index) => {
    if (!isChangeCommit(commit)) return
    const [criterion] = engineeringCriteria(commit.message)
    const last = found[found.length - 1]
    if (last && last.criterion === criterion) {
      last.commits.push(commit)
      return
    }
    const serves = CHANGE_ORDER.find((c) => c.criterion === criterion)?.serves ?? []
    const testOnly = history.slice(0, index).filter((c) => isTestOnlyCommit(c) && namesAny(c.message, [criterion ?? '<none>', ...serves]))
    found.push({ criterion: criterion ?? `<no CHEF-C-1nn in ${commit.hash.slice(0, 8)}>`, commits: [commit], testOnly })
  })
  return found
}

describe('inspect:chef-characterisation-commits', () => {
  const base = chefBase()
  const history = firstParentCommits(base)

  it('CHEF-C-001.1 every listed change, in CHEF-C-100 order, has a test-only commit before it naming what it serves', () => {
    const found = changes(history)
    assert.deepEqual(found.map((c) => c.criterion), CHANGE_ORDER.map((c) => c.criterion), 'the change commits name CHEF-C-100\'s changes in its order')
    for (const change of found) {
      assert.ok(change.testOnly.length > 0, `${change.criterion}: a test-only commit before ${change.commits[0].hash.slice(0, 8)} names a criterion it serves`)
      const characterisation = change.testOnly.flatMap((c) => c.files.filter(isCharacterisationFile))
      assert.ok(characterisation.length > 0, `${change.criterion}: its test-only commits add characterisation tests`)
    }
  })

  it('CHEF-C-001.1 each change\'s characterisation tests pass on the base commit (CHEF_HISTORY_RUN_BASE=1)', { skip: process.env.CHEF_HISTORY_RUN_BASE !== '1' && 'heavy: set CHEF_HISTORY_RUN_BASE=1' }, () => {
    const found = changes(history)
    assert.equal(found.length, CHANGE_ORDER.length, 'every listed change is in the history')
    for (const change of found) {
      const lastTestOnly = change.testOnly[change.testOnly.length - 1]
      const files = [...new Set(change.testOnly.flatMap((c) => c.files.filter(isCharacterisationFile)))]
      assert.deepEqual(runOnBase(base, lastTestOnly.hash, files), [], `${change.criterion}: characterisation tests on the base ${base.slice(0, 8)}`)
    }
  })

  it('CHEF-C-001.2 every characterisation test a change alters is listed in its notes with a CHEF fix criterion ID', () => {
    const found = changes(history)
    assert.ok(found.length > 0, 'the history holds the listed changes to inspect')
    const characterisationFiles = new Set(history.filter(isTestOnlyCommit).flatMap((c) => c.files.filter(isCharacterisationFile)))
    for (const change of found) {
      for (const commit of change.commits) {
        for (const path of commit.files.filter((f) => characterisationFiles.has(f))) {
          for (const title of alteredTests(path, `${commit.hash}^`, commit.hash)) {
            const note = commit.message.split('\n').find((line) => line.includes(title))
            assert.ok(note, `${commit.hash.slice(0, 8)} (${change.criterion}) alters "${title}" in ${path} and its notes do not list it`)
            assert.ok(fixCriteriaNamed(note).length > 0, `${commit.hash.slice(0, 8)}: the note for "${title}" names no CHEF fix criterion: ${note}`)
          }
        }
      }
    }
  })
})

describe('inspect:chef-suites-and-branch', () => {
  it('CHEF-C-002.1 no existing test file is altered other than characterisation tests listed under CHEF-C-001.2 and the two moved parent tests', () => {
    const base = chefBase()
    const history = firstParentCommits(base)
    const listed = new Set(
      history.filter(isChangeCommit).flatMap((commit) => commit.files.filter((path) => isTestFile(path) && alteredTests(path, `${commit.hash}^`, commit.hash).every((title) => commit.message.includes(title)))),
    )
    const altered = alteredExistingTestFiles(base).filter((path) => !MOVED_PARENT_TESTS.includes(path) && !listed.has(path))
    assert.deepEqual(altered, [], `existing test files altered or removed since ${base.slice(0, 8)}`)
  })

  it('CHEF-C-002.1 the daemon and web test suites pass at the branch head (CHEF_RUN_SUITES=1)', { skip: process.env.CHEF_RUN_SUITES !== '1' && 'heavy: set CHEF_RUN_SUITES=1' }, () => {
    execFileSync('npm', ['test'], { cwd: join(REPO, 'turbollm'), stdio: 'inherit' })
    execFileSync('npx', ['vitest', 'run'], { cwd: join(REPO, 'turbollm/web'), stdio: 'inherit' })
  })

  it('CHEF-C-002.3 the branch descends from the media-generation nsfw-blur branch of the web target and none of its commits is on main', () => {
    const head = chefHead()
    const nsfwBlur = nsfwBlurTip(head)
    assert.ok(isAncestor(nsfwBlur, head), `${head.slice(0, 8)} descends from ${NSFW_BLUR_BRANCH} (${nsfwBlur.slice(0, 8)} in its history)`)
    const own = Number(git('rev-list', '--count', `${nsfwBlur}..${head}`))
    const notOnMain = Number(git('rev-list', '--count', `${nsfwBlur}..${head}`, '--not', MAIN_BRANCH))
    assert.ok(own > 0, 'the branch holds commits of its own')
    assert.equal(notOnMain, own, `${own - notOnMain} of the branch's commits are reachable from ${MAIN_BRANCH}`)
  })
})

/** A moved test's workflow assertion may also name the manifest workflow's ID (owner clarify of CHEF-C-070.3): the
 *  statement with `id: <fixture>.id, ` taken out. */
function withoutWorkflowId(statement: string): string {
  return statement.replace(/\{ id: (\w+)\.id, name: \1\.name,/, '{ name: $1.name,')
}

/** The commit before CHEF-C-107's move of the parent tests (CHEF_MOVE_BASE overrides): the parent of the oldest commit
 *  on HEAD naming CHEF-C-107 that changed a moved parent test. */
function moveBase(): string {
  if (process.env.CHEF_MOVE_BASE) return git('rev-parse', process.env.CHEF_MOVE_BASE)
  const moves = git('log', '--format=%H', '--reverse', '--grep=CHEF-C-107', 'HEAD', '--', ...MOVED_PARENT_TESTS).split('\n').filter(Boolean)
  assert.ok(moves.length > 0, 'HEAD holds the CHEF-C-107 move of the parent tests')
  return git('rev-parse', `${moves[0]}^`)
}

/** A Details assertion line (CHEF-C-070.5): one that reads the Details answer, flattened (`details.body.<field>`, the
 *  base) or as MGCH-C-038.3 sets it (`job` or `media` of `{job, media}`). */
function readsDetails(statement: string): boolean {
  return /\bdetails\.(status|body)\b|\bjob\.|\bmedia\b/.test(statement)
}

/** The moved test at HEAD: by its base title, else (a title MGCH-C-038.3 reworded) the one test of the same criterion
 *  ID that reads the Details answer. */
function movedTestAtHead(path: string, title: string): string | undefined {
  const blocks = testBlocks(fileAt('HEAD', path) ?? '')
  const exact = blocks.get(title)
  if (exact) return exact
  const id = title.split(' ')[0]
  const sameId = [...blocks.entries()].filter(([name, block]) => name.startsWith(`${id} `) && assertionStatements(block).some(readsDetails))
  return sameId.length === 1 ? sameId[0][1] : undefined
}

describe('inspect:chef-moved-parent-tests', () => {
  for (const moved of MOVED_WORKFLOW_TESTS.filter((test) => MOVED_PARENT_TESTS.includes(test.path))) {
    it(`CHEF-C-070.5 every assertion line of the moved test other than a Details line is byte-equal to the base, the Details lines read the job record, and the test boots with no workflow list: ${moved.title}`, () => {
      const base = moveBase()
      const before = testBlocks(fileAt(base, moved.path) ?? '').get(moved.title)
      const after = movedTestAtHead(moved.path, moved.title)
      assert.ok(before, `the base ${base.slice(0, 8)} holds "${moved.title}"`)
      assert.ok(after, `HEAD holds "${moved.title}" or its reworded MGCH-C-038.3 form`)
      const baseStatements = assertionStatements(before)
      const headStatements = assertionStatements(after).map(withoutWorkflowId)
      assert.deepEqual(headStatements.filter((s) => !readsDetails(s)), baseStatements.filter((s) => !readsDetails(s)), 'the assertion statements outside the Details lines, in order, against the base')
      const detailsLines = headStatements.filter(readsDetails)
      if (baseStatements.some(readsDetails)) {
        assert.equal(detailsLines.some((s) => /details\.body\.(workflow|ignored_fields)/.test(s)), false, 'no Details line reads a flattened summary')
        assert.ok(detailsLines.some((s) => /\bjob\.workflow\b/.test(s)), "a Details line asserts the workflow name and version from the job record")
        assert.ok(detailsLines.some((s) => /\bjob\.ignored_fields\b/.test(s)), "a Details line asserts the ignored fields from the job record")
      }
      assert.doesNotMatch(after, /\bworkflows: \[/, 'the test no longer boots with the boot-time workflow list')
      if (/\bworkflows: \[/.test(before)) assert.match(after, /workflowManifest:/, 'the test that booted with the list boots with a manifest workflow through the workflows manifest seam')
    })
  }
})
