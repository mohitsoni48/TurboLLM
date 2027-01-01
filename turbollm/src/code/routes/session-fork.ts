// POST /api/v1/code/sessions/:id/fork (GitHub #323): a new session on the same repo with this one's settings and its
// shown transcript up to and including `messageId`. The original never changes. A worktree session forks onto a NEW
// worktree branched from the original's branch (its last commit: uncommitted changes are not in the fork), so the two
// never edit one tree. The fork may run in another shell, which is how a session whose shell has gone carries on.
import type { Context } from 'hono'
import { type AgentRun, forkTitle } from '../../chat/db'
import type { ForkCodeSessionRequest } from '../../contract/code-shells'
import { nonStringField } from '../../util/string-fields'
import { createSessionWorktree, runGit } from '../worktree'
import { type CodeRouteContext, codeError, compactionInProgress, findSession, readCodeBody } from './code-route-support'
import { chooseForkShell } from './shell-choice'

interface ForkWorktree {
  path: string
  branch: string
}

export async function forkSession(c: Context, ctx: CodeRouteContext): Promise<Response> {
  const b = await readCodeBody<Partial<ForkCodeSessionRequest>>(c)
  if (b instanceof Response) return b
  const notString = nonStringField(b, ['messageId', 'shell'])
  if (notString) return codeError(c, 400, 'invalid_input', `${notString} must be a string.`)
  const messageId = (b.messageId ?? '').trim()
  if (!messageId) return codeError(c, 400, 'invalid_input', 'messageId is required.')
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  const refusal = forkRefusal(c, ctx, run, messageId)
  if (refusal) return refusal
  // Before any worktree: a refused shell leaves no worktree or branch behind.
  const shell = await chooseForkShell(c, ctx.d, b.shell, run.shell)
  if (!shell.ok) return codeError(c, shell.status, shell.code, shell.message)
  const worktree = await forkWorktree(c, run)
  if (worktree instanceof Response) return worktree
  return storeFork(c, ctx, run, { messageId, shell: shell.ref, worktree })
}

/** A terminal agent keeps its own history and would never see the copied transcript. Not while a run or a compaction
 *  is going: the transcript is still being written. A bad message id is refused before a real worktree is made. */
function forkRefusal(c: Context, { db, runs, compacting }: CodeRouteContext, run: AgentRun, messageId: string): Response | null {
  if ((run.codeAgent ?? 'turbollm') !== 'turbollm') return codeError(c, 400, 'invalid_input', 'Only a session the built-in agent runs can be forked.')
  if (runs.isActive(run.id)) return codeError(c, 409, 'run_active', 'Stop or wait for the current run before forking.')
  if (compacting.has(run.id)) return compactionInProgress(c)
  const from = db.getMessage(messageId)
  if (!from || from.convId !== run.convId || !from.isActive) return codeError(c, 404, 'not_found', 'That message is not in this session.')
  return null
}

async function forkWorktree(c: Context, run: AgentRun): Promise<ForkWorktree | undefined | Response> {
  if (run.worktreePath && run.worktreeBranch && run.repoRoot) {
    const created = await createSessionWorktree({ repoRoot: run.repoRoot, branch: `${run.worktreeBranch}-fork`, base: run.worktreeBranch })
    if (!created.ok) return codeError(c, 400, created.code, created.message)
    return { path: created.path, branch: created.branch }
  }
  return undefined
}

/** Whatever fails from here takes the new worktree (and its branch, which has no work on it) and the copied
 *  conversation with it: nothing half-made stays. */
async function storeFork(c: Context, ctx: CodeRouteContext, run: AgentRun, fork: { messageId: string; shell: string; worktree?: ForkWorktree }): Promise<Response> {
  const made: { convId?: string; done: boolean } = { done: false }
  try {
    const forked = ctx.db.forkConversation(run.convId, fork.messageId)
    if (!forked.ok) return codeError(c, 404, 'not_found', forked.reason === 'conversation_not_found' ? 'Session conversation not found.' : 'That message is not in this session.')
    made.convId = forked.conversation.id
    const sessionId = createForkRun(ctx, run, forked.conversation.id, fork)
    carryCompaction(ctx, run, sessionId, forked.copiedIds)
    made.done = true
    return c.json({ sessionId, convId: forked.conversation.id }, 201)
  } finally {
    if (!made.done) await undoFork(ctx, run, made.convId, fork.worktree)
  }
}

function createForkRun({ db }: CodeRouteContext, run: AgentRun, convId: string, fork: { shell: string; worktree?: ForkWorktree }): string {
  const worktree = fork.worktree
  return db.createAgentRun({
    convId,
    title: forkTitle(run.title),
    allowedTools: run.allowedTools,
    agentId: run.agentId,
    repoRoot: run.repoRoot,
    repoBranch: run.repoBranch,
    useWorktree: worktree ? true : run.useWorktree,
    worktreeBranch: worktree?.branch ?? run.worktreeBranch,
    worktreeBase: worktree ? run.worktreeBranch : run.worktreeBase,
    worktreePath: worktree?.path,
    codeAgent: run.codeAgent,
    shell: fork.shell,
  }).id
}

/** A Code session's compaction lives on its run: carried over when its cut is among the copied messages, pointed at
 *  the copy. Not past a /clear, which replays nothing before it and so leaves the cut nothing to stand for. */
function carryCompaction({ db }: CodeRouteContext, run: AgentRun, forkId: string, copiedIds: Map<string, string>): void {
  const cut = run.compactionUpToMessageId ? copiedIds.get(run.compactionUpToMessageId) : undefined
  if (!(cut && run.compactionSummary && !run.clearedUpToMessageId)) return
  db.updateAgentRun(forkId, { compactionSummary: run.compactionSummary, compactionUpToMessageId: cut, compactionTokensBefore: run.compactionTokensBefore })
}

async function undoFork({ db, removeWorktree }: CodeRouteContext, run: AgentRun, convId: string | undefined, worktree: ForkWorktree | undefined): Promise<void> {
  if (convId) db.deleteConversation(convId)
  const worktreePath = worktree?.path
  if (worktreePath && run.repoRoot) {
    const removed = await removeWorktree(run.repoRoot, worktreePath)
    if (removed.ok && worktree) await runGit(run.repoRoot, ['branch', '-D', worktree.branch])
  }
}
