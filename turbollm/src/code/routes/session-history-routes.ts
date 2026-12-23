// The Code session history group: the manual /compact, /clear and /resume, fork from a message and revert to a user
// message. Each is refused while a run is active: rewriting history under a turn that is using it confuses both.
import type { Context, Hono } from 'hono'
import { nonStringField } from '../../util/string-fields'
import { compactCodeSession } from '../code-session'
import { revertFileEdits } from '../revert'
import { agentCwd } from '../worktree'
import { type CodeRouteContext, codeError, compactionInProgress, findSession, modelRefusal, noRepoRoot, readCodeBody } from './code-route-support'
import { forkSession } from './session-fork'
import { resolveRevertCut } from './session-view'

const SESSION_CLEARED_COMPACT = 'Resume this session before compacting — compacting a cleared session would lose the hidden history.'

export function registerSessionHistoryRoutes(app: Hono, ctx: CodeRouteContext): void {
  app.post('/api/v1/code/sessions/:id/compact', (c) => compactSession(c, ctx))
  app.post('/api/v1/code/sessions/:id/clear', (c) => clearSession(c, ctx))
  app.post('/api/v1/code/sessions/:id/resume', (c) => resumeSession(c, ctx))
  app.post('/api/v1/code/sessions/:id/fork', (c) => forkSession(c, ctx))
  app.post('/api/v1/code/sessions/:id/revert', (c) => revertSession(c, ctx))
}

/** Summarises the history so far (compactCodeSession) so later turns replay the summary. Refused while cleared: a
 *  cleared session's history is only the part after the clear, and its summary would make /resume lose the rest. A
 *  session whose history ran on a linked machine is compacted by that machine. */
async function compactSession(c: Context, ctx: CodeRouteContext): Promise<Response> {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  if (!run.repoRoot) return noRepoRoot(c)
  if (ctx.runs.isActive(run.id)) return codeError(c, 409, 'run_active', 'Stop or wait for the current run before compacting.')
  if (run.clearedUpToMessageId) return codeError(c, 409, 'session_cleared', SESSION_CLEARED_COMPACT)
  const b = await readCodeBody<{ instructions?: string; model?: string }>(c)
  if (b instanceof Response) return b
  const notString = nonStringField(b, ['instructions', 'model'])
  if (notString) return codeError(c, 400, 'invalid_input', `${notString} must be a string.`)
  const requestedModel = (b.model ?? '').trim() || undefined
  const model = await modelRefusal(c, ctx.d, requestedModel)
  if ('refusal' in model) return model.refusal
  // Checked and claimed with no await in between, so two racing /compact calls cannot both start one; a turn is asked
  // about again because one sent during the awaits above was taken (nothing was claimed yet).
  if (ctx.compacting.has(run.id)) return compactionInProgress(c)
  if (ctx.runs.isActive(run.id)) return codeError(c, 409, 'run_active', 'Stop or wait for the current run before compacting.')
  return runCompaction(c, ctx, run.id, { convId: run.convId, repoRoot: agentCwd(run), customInstructions: b.instructions?.trim() || undefined, model: requestedModel, local: !model.remote })
}

/** A local compaction's summary call goes straight to this machine's engine, so it holds the engine's generation
 *  count as a turn does: otherwise the idle watchdog could unload the model under it and /activity said idle. */
async function runCompaction(c: Context, { d, compacting }: CodeRouteContext, sessionId: string, job: { convId: string; repoRoot: string; customInstructions?: string; model?: string; local: boolean }): Promise<Response> {
  compacting.add(sessionId)
  if (job.local) d.manager.generationStart()
  try {
    const result = await compactCodeSession({ d, convId: job.convId, sessionId, repoRoot: job.repoRoot, customInstructions: job.customInstructions, model: job.model })
    return c.json({ ok: true, ...result })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (message === 'nothing_to_compact') return codeError(c, 400, 'nothing_to_compact', 'Nothing to compact yet — history is already short enough.')
    if (message === 'session_cleared') return codeError(c, 409, 'session_cleared', SESSION_CLEARED_COMPACT)
    return codeError(c, 500, 'compact_failed', message)
  } finally {
    compacting.delete(sessionId)
    if (job.local) d.manager.generationEnd()
  }
}

/** Hides the conversation so far from the model and the transcript by deactivating every message up to the current
 *  last one (v34, ADR-261); the cut is kept for /resume. Refused while reverted: /resume would not know which to undo. */
function clearSession(c: Context, ctx: CodeRouteContext): Response {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  if (ctx.runs.isActive(run.id)) return codeError(c, 409, 'run_active', 'Stop or wait for the current run before clearing.')
  if (ctx.compacting.has(run.id)) return compactionInProgress(c)
  if (run.revertedFromMessageId) return codeError(c, 409, 'session_reverted', 'Resume this session before clearing — it currently has a reverted message pending.')
  const lastMsg = (ctx.db.getConversation(run.convId, true)?.messages ?? []).at(-1)
  if (!lastMsg) return codeError(c, 400, 'nothing_to_clear', 'Nothing to clear yet.')
  if (run.clearedUpToMessageId === lastMsg.id) return codeError(c, 400, 'nothing_to_clear', 'Already cleared up to the latest message.')
  ctx.db.deactivateMessagesUpTo(run.convId, lastMsg.id)
  ctx.db.setClearedUpToMessageId(run.id, lastMsg.id)
  return c.json({ ok: true, clearedUpToMessageId: lastMsg.id })
}

/** Undoes whichever of the two hidden states is set (a revert or a clear; at most one is). */
function resumeSession(c: Context, ctx: CodeRouteContext): Response {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  if (ctx.runs.isActive(run.id)) return codeError(c, 409, 'run_active', 'Stop or wait for the current run before resuming.')
  if (ctx.compacting.has(run.id)) return compactionInProgress(c)
  if (run.revertedFromMessageId) {
    ctx.db.reactivateMessagesFrom(run.convId, run.revertedFromMessageId)
    ctx.db.setRevertedFromMessageId(run.id, null)
    return c.json({ ok: true })
  }
  if (!run.clearedUpToMessageId) return codeError(c, 400, 'not_cleared', 'This session has not been cleared.')
  ctx.db.reactivateMessagesUpTo(run.convId, run.clearedUpToMessageId)
  ctx.db.setClearedUpToMessageId(run.id, null)
  return c.json({ ok: true })
}

/** Rewinds to just before `messageId` by deactivating it and everything after it; /resume brings them back, and the
 *  message's text is answered to refill the composer. A second revert supersedes a pending one: the target is always
 *  still active, so it can only reach further back. Refused during a compaction (its cut would point at a hidden
 *  message) and while cleared. */
async function revertSession(c: Context, ctx: CodeRouteContext): Promise<Response> {
  const b = await readCodeBody<{ messageId?: string; revertFiles?: boolean }>(c)
  if (b instanceof Response) return b
  if (nonStringField(b, ['messageId'])) return codeError(c, 400, 'invalid_input', 'messageId must be a string.')
  const messageId = (b.messageId ?? '').trim()
  if (!messageId) return codeError(c, 400, 'invalid_input', 'messageId is required.')
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  if (!run.repoRoot) return noRepoRoot(c)
  if (ctx.runs.isActive(run.id)) return codeError(c, 409, 'run_active', 'Stop or wait for the current run before reverting.')
  if (ctx.compacting.has(run.id)) return compactionInProgress(c)
  if (run.clearedUpToMessageId) return codeError(c, 409, 'session_cleared', 'Resume this session before reverting — it currently has cleared messages pending.')
  const conv = ctx.db.getConversation(run.convId, true)
  if (!conv) return codeError(c, 404, 'not_found', 'Session conversation not found.')
  const cut = resolveRevertCut(conv.messages ?? [], messageId)
  if (!cut.ok) return revertRefusal(c, cut.error)
  // The whole stored range from the target, inactive rows included: a prior chat-only revert's range must still have
  // its edits undone. Undone edits are stored flagged `reverted`, so a later revert skips them.
  const files = b.revertFiles ? revertFileEdits(ctx.db.getMessagesFromIncludingInactive(run.convId, messageId), agentCwd(run), (msgId, toolCalls) => { ctx.db.updateMessage(msgId, { toolCalls }) }) : { reverted: [], failed: [] }
  ctx.db.deactivateMessagesFrom(run.convId, messageId)
  ctx.db.setRevertedFromMessageId(run.id, messageId)
  return c.json({ ok: true, revertedFromMessageId: messageId, revertText: cut.revertText, revertedFiles: files.reverted, failedFiles: files.failed })
}

function revertRefusal(c: Context, error: 'not_found' | 'not_a_user_message' | 'no_earlier_message'): Response {
  if (error === 'not_found') return codeError(c, 404, 'not_found', 'Message not found.')
  if (error === 'not_a_user_message') return codeError(c, 400, 'invalid_input', 'Can only revert to a user message.')
  return codeError(c, 400, 'invalid_input', 'This is the first message in the session — nothing before it to revert to.')
}
