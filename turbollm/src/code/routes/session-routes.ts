// The Code sessions group: create, list, read, export, the per-session settings (mode, the terminal agents' live
// thinking budget and reasoning effort, the title), the last gateway usage, archive and delete.
import type { Context, Hono } from 'hono'
import type { AgentRun } from '../../chat/db'
import type { CodeSessionDeletion } from '../../deps'
import { parseReasoningEffort } from '../../chat/reasoning-effort'
import { disposeLspClientsForConv } from '../code-session'
import { agentsMdPresence, type CodeMode } from '../persona'
import { codeSessionExportFilename, serializeCodeSessionMarkdown } from '../session-export'
import { sessionAuth } from '../session-auth'
import { agentCwd } from '../worktree'
import { releaseSessionProcesses } from '../shells/session-release'
import { type CodeRouteContext, codeError, findSession, readCodeBody, VALID_MODES } from './code-route-support'
import { createSession } from './session-create'
import { cleanSessionTitle, toSidebarRow } from './session-view'

/** Deletes a session with what it holds outside the database (code-routes.ts deleteCodeSessionWithCleanup). */
export type DeleteSession = (id: string) => Promise<CodeSessionDeletion>

export function registerSessionRoutes(app: Hono, ctx: CodeRouteContext, deleteSession: DeleteSession): void {
  app.post('/api/v1/code/sessions', (c) => createSession(c, ctx))
  app.get('/api/v1/code/sessions', (c) => listSessions(c, ctx))
  app.get('/api/v1/code/sessions/:id', (c) => readSession(c, ctx))
  app.get('/api/v1/code/sessions/:id/export', (c) => exportSession(c, ctx))
  app.patch('/api/v1/code/sessions/:id/mode', (c) => changeMode(c, ctx))
  app.patch('/api/v1/code/sessions/:id/thinking-budget', (c) => setThinkingBudget(c, ctx))
  app.patch('/api/v1/code/sessions/:id/reasoning-effort', (c) => setReasoningEffort(c, ctx))
  app.get('/api/v1/code/sessions/:id/last-usage', (c) => {
    const run = findSession(c, ctx)
    return run instanceof Response ? run : c.json({ usage: ctx.db.getLastApiUsageForSession(run.id) })
  })
  app.patch('/api/v1/code/sessions/:id/title', (c) => renameSession(c, ctx))
  app.post('/api/v1/code/sessions/:id/archive', (c) => archiveSession(c, ctx))
  app.delete('/api/v1/code/sessions/:id', async (c) => {
    const result = await deleteSession(c.req.param('id'))
    if (result.deleted) return c.json(result.worktreeNote ? { ok: true, worktreeNote: result.worktreeNote } : { ok: true })
    return result.reason === 'not_found'
      ? codeError(c, 404, 'not_found', 'Session not found.')
      : codeError(c, 409, 'run_active', 'Stop the current run before deleting this session.')
  })
}

/** The sidebar list, code-kind runs only. `?filter=active|archived|all`, default active. `running` is the same live
 *  check the detail route uses, so a session whose tab is not open still shows as running. */
function listSessions(c: Context, { db, runs, cachedShellLabel }: CodeRouteContext): Response {
  const filter = (c.req.query('filter') ?? 'active') as 'active' | 'archived' | 'all'
  const shown = (r: AgentRun) => {
    if (filter === 'active') return !r.archivedAt
    if (filter === 'archived') return !!r.archivedAt
    return true
  }
  const rows = db.listAgentRuns().filter((r) => db.getConversation(r.convId)?.kind === 'code' && shown(r)).map((r) => {
    const row = toSidebarRow(r, cachedShellLabel)
    row.mode = db.getConversation(r.convId)?.agentMode
    row.running = runs.isActive(r.id)
    return row
  })
  return c.json({ sessions: rows })
}

/** One session for reopening. `running` is whether a run is live in this daemon now (the stored status can be a
 *  stale 'running' from a crashed process). `compacting`, `queued` and `todos` let a reopened page show a manual
 *  compaction, the queued tasks and the live step checklist at once. `hasAgentsMd` uses the same lookup persona.ts
 *  injects, against the tree the prompt is built from (the worktree when there is one). */
function readSession(c: Context, ctx: CodeRouteContext): Response {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  const { d, db, runs, compacting, cachedShellLabel } = ctx
  const conv = db.getConversation(run.convId, true)
  if (!conv) return codeError(c, 404, 'not_found', 'Session conversation not found.')
  const code = d.store.snapshot().code
  return c.json({
    session: { ...toSidebarRow(run, cachedShellLabel), mode: conv.agentMode },
    conversation: conv,
    doc: db.getRunDoc(run.id),
    running: runs.isActive(run.id),
    compacting: compacting.has(run.id),
    queued: runs.queued(run.id),
    todos: runs.todos(run.id),
    hasAgentsMd: run.repoRoot
      ? agentsMdPresence(agentCwd(run), d.store.dir(), code.agentsMdProjectCandidates, code.agentsMdGlobalCandidates)
      : { project: false, global: false },
  })
}

/** Markdown only for now (ADR-251). Not blocked on an active run: it reads only what is already stored. */
function exportSession(c: Context, ctx: CodeRouteContext): Response {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  const conv = ctx.db.getConversation(run.convId, true)
  if (!conv) return codeError(c, 404, 'not_found', 'Session conversation not found.')
  if (c.req.query('format') === 'html') return codeError(c, 400, 'unsupported_format', 'HTML export is not available yet — use format=markdown.')
  c.header('Content-Disposition', `attachment; filename="${codeSessionExportFilename(run.title, run.createdAt, 'md')}"`)
  c.header('Content-Type', 'text/markdown; charset=utf-8')
  return c.body(serializeCodeSessionMarkdown(run, conv))
}

/** Writing the column is the whole change: a run's start mode and every tool call re-read it, so auto and ask switch
 *  live; plan mode's toolset is fixed when the session is built, so a switch to or from plan takes the next run. */
async function changeMode(c: Context, ctx: CodeRouteContext): Promise<Response> {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  const b = await readCodeBody<{ mode?: string }>(c)
  if (b instanceof Response) return b
  const mode = (b.mode ?? '') as CodeMode
  if (!VALID_MODES.has(mode)) return codeError(c, 400, 'invalid_input', 'mode must be one of: auto, plan, ask.')
  ctx.db.setConversationMode(run.convId, mode)
  return c.json({ ok: true, mode })
}

/** A terminal-agent session's live thinking-budget override, injected by gateway.ts into its next requests (ADR-284).
 *  -1 or absent is unlimited (no override), 0 off, N > 0 a token cap. */
async function setThinkingBudget(c: Context, ctx: CodeRouteContext): Promise<Response> {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  const b = await readCodeBody<{ tokens?: number }>(c)
  if (b instanceof Response) return b
  const tokens = typeof b.tokens === 'number' && Number.isFinite(b.tokens) ? Math.floor(b.tokens) : -1
  sessionAuth.setThinkingBudget(run.id, tokens === -1 ? null : tokens)
  return c.json({ ok: true, tokens })
}

/** The same live override for reasoning effort. Absent or unrecognised clears it: gateway.ts injects it verbatim. */
async function setReasoningEffort(c: Context, ctx: CodeRouteContext): Promise<Response> {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  const b = await readCodeBody<{ effort?: string }>(c)
  if (b instanceof Response) return b
  const effort = parseReasoningEffort(b.effort) ?? null
  sessionAuth.setReasoningEffort(run.id, effort)
  return c.json({ ok: true, effort })
}

/** A name the user typed is theirs, as one given at creation: the flag stops the first successful turn replacing it. */
async function renameSession(c: Context, ctx: CodeRouteContext): Promise<Response> {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  const b = await readCodeBody<{ title?: unknown }>(c)
  if (b instanceof Response) return b
  const title = cleanSessionTitle(b.title)
  if (!title) return codeError(c, 400, 'invalid_input', 'title is required.')
  ctx.db.updateAgentRun(run.id, { title, titleAutoSynced: true })
  return c.json({ ok: true, title })
}

/** Archiving only hides the session from the default list. It is refused while a run is active (unarchiving never
 *  is), and ends the session's background jobs and language servers, as a delete does. */
async function archiveSession(c: Context, ctx: CodeRouteContext): Promise<Response> {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  const b = await readCodeBody<{ archived?: boolean }>(c)
  if (b instanceof Response) return b
  const archived = b.archived !== false
  if (archived && ctx.runs.isActive(run.id)) return codeError(c, 409, 'run_active', 'Stop the current run before archiving this session.')
  ctx.db.setAgentRunArchived(run.id, archived)
  if (archived) {
    disposeLspClientsForConv(run.convId)
    void releaseSessionProcesses(run.id)
  }
  return c.json({ ok: true, archived })
}
