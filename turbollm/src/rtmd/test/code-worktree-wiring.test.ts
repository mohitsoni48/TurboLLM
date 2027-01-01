// The worktree guard of code/worktree-wiring.test.ts over every Code route module (RTMD-C-002.13 safety net). That
// suite may only change the one path it reads, and the Code routes now span the entry point and code/routes/, so its
// two call-site guards would read a file with no call site. These tests apply its three predicates to the Code entry
// point and every module under code/routes/ together: every operational call is handed agentCwd(run), never
// run.repoRoot; no run.repoRoot outside the project-level uses; and the turn's enqueueParams runs in agentCwd(run).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sourceProbe, sourceText } from './test-support/source-probe'

/** Calls whose directory argument decides which tree is read or written (code/worktree-wiring.test.ts). */
const OPERATIONAL_CALLS = ['runShellCommand(', 'getGitStatus(', 'getGithubCompareUrl(', 'commitGitChanges(', 'pushGitBranch(', 'revertFileEdits(', 'agentsMdPresence(']

/** The project-level uses of run.repoRoot code/worktree-wiring.test.ts accounts for, line for line. */
function isProjectLevelRepoRootUse(line: string): boolean {
  const t = line.trim()
  return (
    t.startsWith('if (!run.repoRoot)') ||
    t.startsWith('repoRoot: run.repoRoot ??') ||
    t.startsWith('hasAgentsMd: run.repoRoot') ||
    t.includes('removeSessionWorktree(run.repoRoot') ||
    t.includes('removeWorktree(run.repoRoot') ||
    t.startsWith('if (run.worktreePath && run.repoRoot)') ||
    t.startsWith('if (run.worktreePath && run.worktreeBranch && run.repoRoot)') ||
    t.startsWith('if (worktreePath && run.repoRoot)') ||
    t.includes('createSessionWorktree({ repoRoot: run.repoRoot') ||
    t === 'repoRoot: run.repoRoot,' ||
    t.includes("runGit(run.repoRoot, ['branch', '-D'")
  )
}

interface SourceLine {
  where: string
  text: string
}

/** Every line of the Code entry point and of every module under code/routes/, with its file and line number. */
function codeRouteLines(): SourceLine[] {
  return sourceProbe().code.flatMap((file) => sourceText(file).split('\n').map((text, index) => ({ where: `${file}:${index + 1}`, text })))
}

const listed = (lines: SourceLine[]) => lines.map(({ where, text }) => `${where}: ${text.trim()}`).join('\n')

test('RTMD-C-002.13 worktree guard: the guard reads the Code entry point and every module under code/routes/', () => {
  const files = sourceProbe().code
  assert.equal(files[0], 'code/code-routes.ts')
  assert.ok(files.some((file) => file.startsWith('code/routes/')), 'no module under code/routes/ was read')
})

test('RTMD-C-002.13 worktree guard: every operational call in the Code route modules uses agentCwd(run), not run.repoRoot', () => {
  const lines = codeRouteLines()
  const unseen = OPERATIONAL_CALLS.filter((call) => !lines.some(({ text }) => text.includes(call)))
  assert.deepEqual(unseen, [], 'operational calls no Code route module makes any more: the guard would check nothing for them')
  const offenders = lines.filter(({ text }) => OPERATIONAL_CALLS.some((call) => text.includes(call)) && text.includes('run.repoRoot'))
  assert.deepEqual(listed(offenders), '', 'these must use agentCwd(run)')
})

test('RTMD-C-002.13 worktree guard: the turn enqueue path passes repoRoot: agentCwd(run)', () => {
  const declarations = codeRouteLines().filter(({ text }) => text.includes('const enqueueParams'))
  assert.equal(declarations.length, 1, `expected one enqueueParams declaration, found:\n${listed(declarations)}`)
  assert.ok(declarations[0].text.includes('repoRoot: agentCwd(run)'), `the agent's own turn must run in the worktree, got:\n${listed(declarations)}`)
})

test('RTMD-C-002.13 worktree guard: no unaccounted-for run.repoRoot remains in the Code route modules', () => {
  const unexpected = codeRouteLines().filter(({ text }) => text.includes('run.repoRoot') && !isProjectLevelRepoRootUse(text))
  assert.deepEqual(listed(unexpected), '', 'classify these as project-level or switch them to agentCwd')
})
