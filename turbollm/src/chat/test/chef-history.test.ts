// inspect:chef-characterisation-commits and inspect:chef-suites-and-branch (CHEF-C-001.2 to CHEF-C-001.6, CHEF-C-002.3,
// CHEF-C-002.5, CHEF-C-002.6, CHEF-C-100) as scripted checks QA can run at the branch head: they walk every commit
// reachable from HEAD through every parent (conventions in test-support/chef-history.ts). Three steps run the suites and
// only when asked: each change's new tests at its test-only commit's parent (CHEF_HISTORY_RUN_BASE=1, CHEF-C-001.3 and
// CHEF-C-001.5) and both whole suites at HEAD and at the latest revision's base (CHEF_RUN_SUITES=1, CHEF-C-002.5).
// Revision 18 retired CHEF-C-001.1 (replaced by CHEF-C-001.3 to .6) and CHEF-C-002.1 (replaced by CHEF-C-002.5 and .6),
// whose first-parent walk from the nsfw-blur base could not see the rewritten chef commits. Before revision 18's
// changes are made, its CHEF-C-001.5 checks fail: no change commit descends from its test-only commit.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  alteredTests,
  assertionStatements,
  CHANGE_ORDER,
  type Commit,
  chefCommits,
  fileAt,
  git,
  isAncestor,
  isChangeCommit,
  isCharacterisationTest,
  isChefTest,
  isTestFile,
  LATER_REVISIONS,
  latestRevisionBase,
  listedChanges,
  MAIN_BRANCH,
  MOVED_PARENT_TESTS,
  MOVED_WORKFLOW_TESTS,
  newTests,
  NSFW_BLUR_BRANCH,
  noteListing,
  outcomesAt,
  PRE_REWRITE_REFS,
  replacedByOwnersRevise,
  revisionChange,
  rewrittenCopies,
  rewrittenCopy,
  type TestOutcome,
  testBlocks,
} from './test-support/chef-history'

const RUN_BASE = process.env.CHEF_HISTORY_RUN_BASE !== '1' && 'heavy: set CHEF_HISTORY_RUN_BASE=1'
const RUN_SUITES = process.env.CHEF_RUN_SUITES !== '1' && 'heavy: set CHEF_RUN_SUITES=1'
const history = chefCommits()
/** Revisions whose history is fixed and breaks a rule the checks state, reported as spec feedback rather than asserted
 *  red: revision 15's only commit saying "Revision 15 (contract 16)", f3b1734e, also changes REFACTOR-PROPOSALS.md, so
 *  it is not test-only, and its other test commit b37d5829 comes after the change commits (CHEF-R18-TA-SF-2). */
const FIXED_HISTORY_DEFECTS: Record<number, string> = {
  15: "CHEF-R18-TA-SF-2: revision 15's test commit f3b1734e also changes REFACTOR-PROPOSALS.md, so it is not test-only",
}

/** The outcomes of the tests `commit` adds or changes, run at its parent with its test files laid over it. */
function newTestOutcomesAtParent(commit: Commit): TestOutcome[] {
  const files = commit.files.filter((path) => isTestFile(path) && fileAt(commit.hash, path) !== null)
  const titles = new Map(files.map((path) => [path, new Set(newTests(path, commit))]))
  return outcomesAt(commit.parent, { overlay: commit, testFiles: files }).filter((o) => titles.get(o.file)?.has(o.title))
}

describe('inspect:chef-characterisation-commits', () => {
  it('CHEF-C-001.3 every listed change has a change commit reachable from HEAD through any parent, and before its first change commit a test-only commit naming it', () => {
    const found = listedChanges(history)

    assert.deepEqual(found.map((c) => c.criterion), CHANGE_ORDER.map((c) => c.criterion), "every change of CHEF-C-100's list has a change commit")
    for (const change of found) assert.ok(change.testOnly.length > 0, `${change.criterion}: a test-only commit before ${change.commits[0].hash.slice(0, 8)} names it or what it serves`)
  })

  it("CHEF-C-001.3 each listed change has a test-only commit before it whose new tests all pass at that commit's parent (CHEF_HISTORY_RUN_BASE=1)", { skip: RUN_BASE }, () => {
    for (const change of listedChanges(history)) {
      const passing = change.testOnly.some((commit) => newTestOutcomesAtParent(commit).every((o) => o.passed))
      assert.ok(passing, `${change.criterion}: no test-only commit before it has new tests that all pass at its parent`)
    }
  })

  it("CHEF-C-001.4 the first change commits come in CHEF-C-100's order, each descending from the one before; a later commit of a change already begun counts with that change", () => {
    const found = listedChanges(history)
    assert.deepEqual(found.map((c) => c.criterion), CHANGE_ORDER.map((c) => c.criterion), 'precondition: every listed change is in the history')

    found.slice(1).forEach((change, index) => {
      const before = found[index]
      assert.ok(isAncestor(before.commits[0].hash, change.commits[0].hash), `${change.criterion}'s first change commit ${change.commits[0].hash.slice(0, 8)} descends from ${before.criterion}'s ${before.commits[0].hash.slice(0, 8)}`)
    })
    const workflowPath = found.find((c) => c.criterion === 'CHEF-C-107')
    assert.ok(workflowPath && workflowPath.commits.length > 1, 'the CHEF-C-107 completion commit is grouped with its change')
  })

  for (const { revision, changes } of LATER_REVISIONS) {
    for (const criterion of changes) {
      const todo = FIXED_HISTORY_DEFECTS[revision]
      it(`CHEF-C-001.5 revision ${revision} ${criterion} has a change commit reachable from HEAD that descends from a test-only commit of revision ${revision} naming it`, todo ? { todo } : {}, () => {
        const { testOnly, commits } = revisionChange(history, revision, criterion)

        assert.ok(testOnly.length > 0, `no test-only commit says "Revision ${revision} (contract …)" and names ${criterion}`)
        assert.ok(commits.length > 0, `no change commit naming ${criterion} descends from revision ${revision}'s test-only commit ${testOnly[0]?.hash.slice(0, 8)}`)
      })

      it(`CHEF-C-001.5 revision ${revision} ${criterion}: at its test-only commit's parent its fix tests fail and its characterisation tests pass (CHEF_HISTORY_RUN_BASE=1)`, { skip: RUN_BASE, ...(todo ? { todo } : {}) }, () => {
        const { testOnly } = revisionChange(history, revision, criterion)
        assert.ok(testOnly.length > 0, `precondition: a test-only commit of revision ${revision} names ${criterion}`)
        for (const commit of testOnly) {
          const outcomes = newTestOutcomesAtParent(commit)
          const wrong = outcomes.filter((o) => o.passed !== isCharacterisationTest(o.file, o.title))
          assert.deepEqual(wrong.map((o) => `${o.file}: ${o.title} ${o.passed ? 'passes' : 'fails'}`), [], `${commit.hash.slice(0, 8)} at its parent`)
        }
      })
    }
  }

  for (const ref of PRE_REWRITE_REFS) {
    it(`CHEF-C-001.6 ${ref} is read as exactly one commit reachable from HEAD with its tree, author date and message`, () => {
      assert.equal(rewrittenCopies(ref).length, 1)
    })
  }

  it('CHEF-C-001.2 every characterisation test a change alters is listed in its notes with a CHEF fix criterion ID', () => {
    const changeCommits = history.filter(isChangeCommit)
    assert.ok(changeCommits.length > 0, 'the history holds the changes to inspect')
    for (const commit of changeCommits) {
      for (const path of commit.alteredOrRemoved.filter(isTestFile)) {
        for (const title of alteredTests(path, commit.parent, commit.hash).filter((t) => isCharacterisationTest(path, t))) {
          assert.ok(noteListing(commit.message, title), `${commit.hash.slice(0, 8)} alters the characterisation test "${title}" in ${path} and no note lists it with a CHEF fix criterion ID`)
        }
      }
    }
  })
})

describe('inspect:chef-suites-and-branch', () => {
  it('CHEF-C-002.5 every CHEF test passes at HEAD, and every other test that fails at HEAD also fails at the base of the latest revision\'s work (CHEF_RUN_SUITES=1)', { skip: RUN_SUITES }, () => {
    const key = (o: TestOutcome) => `${o.file} > ${o.title}`
    const atHead = outcomesAt('HEAD')
    const failingAtBase = new Set(outcomesAt(latestRevisionBase(history)).filter((o) => !o.passed).map(key))

    assert.deepEqual(atHead.filter((o) => isChefTest(o) && !o.passed).map(key), [], 'CHEF tests failing at HEAD')
    assert.deepEqual(atHead.filter((o) => !isChefTest(o) && !o.passed && !failingAtBase.has(key(o))).map(key), [], 'other tests failing at HEAD that pass at the base')
  })

  it('CHEF-C-002.6 no chat-engine-fixes commit alters or removes an existing test file other than as its notes, the moved parent tests, the feature\'s own files or an owner\'s revise allow', () => {
    const featureFiles = new Set(history.flatMap((c) => c.added).filter(isTestFile))
    const violations = history.flatMap((commit) =>
      commit.alteredOrRemoved
        .filter((path) => isTestFile(path) && !MOVED_PARENT_TESTS.includes(path) && !featureFiles.has(path))
        .flatMap((path) =>
          alteredTests(path, commit.parent, commit.hash)
            .filter((title) => !noteListing(commit.message, title) && !replacedByOwnersRevise(commit.message, title))
            .map((title) => `${commit.hash.slice(0, 8)} ${path} "${title}"`),
        ),
    )

    assert.deepEqual(violations, [])
  })

  it('CHEF-C-002.3 the branch descends from the media-generation nsfw-blur branch of the web target and none of its commits is on main', () => {
    const nsfwBlur = rewrittenCopy(NSFW_BLUR_BRANCH)
    const own = Number(git('rev-list', '--count', `${nsfwBlur}..HEAD`))
    const notOnMain = Number(git('rev-list', '--count', `${nsfwBlur}..HEAD`, '--not', MAIN_BRANCH))

    assert.ok(isAncestor(nsfwBlur, 'HEAD'), `HEAD descends from ${NSFW_BLUR_BRANCH} (${nsfwBlur.slice(0, 8)})`)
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
