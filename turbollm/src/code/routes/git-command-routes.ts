// The Code git and commands group (ADR-258, ADR-259): git status, commit, push and the compare link in the tree the
// session's agent edits (agentCwd), and the user's own `!command`. Status and the compare link only read, so they are
// open during a run; commit, push and a command can change the tree a live turn is writing, so they are refused then.
import type { Context, Hono } from 'hono'
import type { AgentRun } from '../../chat/db'
import { nonStringField } from '../../util/string-fields'
import { runShellCommand, shellContextText } from '../code-shell'
import { commitGitChanges, getGithubCompareUrl, getGitStatus, pushGitBranch } from '../git-actions'
import { resolveSessionShell } from '../shells/resolve-session'
import { agentCwd } from '../worktree'
import { badContextFiles, type CodeRouteContext, type CodeStatus, codeError, findSession, noRepoRoot, readCodeBody } from './code-route-support'
import { shellRefusalStatus } from './shell-choice'

/** How a failed commit is answered, by its message; anything else is 500 git_commit_failed. */
const COMMIT_FAILURES: [RegExp, CodeStatus, string][] = [
  [/commit message is required/i, 400, 'invalid_input'],
  [/not a git repository/i, 400, 'not_a_git_repo'],
  [/nothing to commit|nothing staged/i, 400, 'nothing_to_commit'],
  [/outside the repo/i, 400, 'invalid_input'],
  [/outside this folder are already staged/i, 409, 'staged_outside_folder'],
]

export function registerGitCommandRoutes(app: Hono, ctx: CodeRouteContext): void {
  app.get('/api/v1/code/sessions/:id/git/status', (c) => withRepo(c, ctx, async (run) => c.json({ ok: true, status: await getGitStatus(agentCwd(run)) })))
  app.post('/api/v1/code/sessions/:id/git/commit', (c) => withIdleRepo(c, ctx, 'committing', (run) => commit(c, run)))
  app.post('/api/v1/code/sessions/:id/git/push', (c) => withIdleRepo(c, ctx, 'pushing', (run) => push(c, run)))
  // Its own lookup, so the UI can offer "Create PR" for a branch an earlier turn already pushed.
  app.get('/api/v1/code/sessions/:id/git/compare-url', (c) => withRepo(c, ctx, (run) => compareUrl(c, run)))
  app.post('/api/v1/code/sessions/:id/exec', (c) => withIdleRepo(c, ctx, 'running a command', (run) => runUserCommand(c, ctx, run)))
}

/** The session, when it has a repo, handed to `then`; else the lookup's 404 or the 400. */
async function withRepo(c: Context, ctx: CodeRouteContext, then: (run: AgentRun) => Promise<Response>): Promise<Response> {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  if (!run.repoRoot) return noRepoRoot(c)
  return then(run)
}

/** As withRepo, and refused while a run is active (`doing` names the action in the refusal). */
function withIdleRepo(c: Context, ctx: CodeRouteContext, doing: string, then: (run: AgentRun) => Promise<Response>): Promise<Response> {
  return withRepo(c, ctx, async (run) => {
    if (ctx.runs.isActive(run.id)) return codeError(c, 409, 'run_active', `Stop or wait for the current run before ${doing}.`)
    return then(run)
  })
}

async function commit(c: Context, run: AgentRun): Promise<Response> {
  const b = await readCodeBody<{ message?: string; files?: string[] }>(c)
  if (b instanceof Response) return b
  if (nonStringField(b, ['message'])) return codeError(c, 400, 'invalid_input', 'message must be a string.')
  // Staged one by one: a string was staged character by character, a number threw (500).
  if (badContextFiles(b.files)) return codeError(c, 400, 'invalid_input', 'files must be an array of strings.')
  try {
    return c.json({ ok: true, ...(await commitGitChanges(agentCwd(run), b.message ?? '', b.files)) })
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Commit failed.'
    const [, status, code] = COMMIT_FAILURES.find(([pattern]) => pattern.test(message)) ?? [null, 500, 'git_commit_failed']
    return codeError(c, status, code, message)
  }
}

async function push(c: Context, run: AgentRun): Promise<Response> {
  const result = await pushGitBranch(agentCwd(run))
  if (!result.ok) return codeError(c, result.reason === 'diverged' ? 409 : 400, result.reason, result.message)
  const url = await getGithubCompareUrl(agentCwd(run), result.branch)
  return c.json({ ok: true, remote: result.remote, branch: result.branch, compareUrl: url })
}

async function compareUrl(c: Context, run: AgentRun): Promise<Response> {
  const status = await getGitStatus(agentCwd(run))
  if (!status.isRepo || status.detached || !status.branch) return c.json({ ok: true, compareUrl: null })
  return c.json({ ok: true, compareUrl: await getGithubCompareUrl(agentCwd(run), status.branch) })
}

/** The user's `!command` (`!!` when `feedToModel` is false) in the session's tree and its own shell (ADR-491; a shell
 *  that has gone is refused, not swapped). `!` stores the command and its output as a user message the model sees next
 *  turn; `!!` only answers the output. */
async function runUserCommand(c: Context, { d, db }: CodeRouteContext, run: AgentRun): Promise<Response> {
  const b = await readCodeBody<{ command?: string; feedToModel?: boolean }>(c)
  if (b instanceof Response) return b
  if (nonStringField(b, ['command'])) return codeError(c, 400, 'invalid_input', 'command must be a string.')
  const command = (b.command ?? '').trim()
  if (!command) return codeError(c, 400, 'invalid_input', 'A command is required.')
  const shell = await resolveSessionShell(d, run)
  if (!shell.ok) return codeError(c, shellRefusalStatus(shell.code, 409), shell.code, shell.message)
  let result: Awaited<ReturnType<typeof runShellCommand>>
  try {
    result = await runShellCommand(command, agentCwd(run), run.id, { launch: shell.spec })
  } catch (e) {
    return codeError(c, 500, 'exec_failed', e instanceof Error ? e.message : 'Command failed to run.')
  }
  const toolCall = { id: `shell-${Date.now()}`, name: 'shell', args: { command, exitCode: result.exitCode, timedOut: result.timedOut }, result: result.output }
  const messageId = b.feedToModel !== false ? db.addMessage(run.convId, 'user', shellContextText(result), { toolCalls: [toolCall] }).id : undefined
  return c.json({ ok: true, command, output: result.output, exitCode: result.exitCode, timedOut: result.timedOut, truncated: result.truncated, messageId }, 200)
}
