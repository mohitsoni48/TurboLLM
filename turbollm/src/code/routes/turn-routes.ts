// The Code turns group. A run belongs to the daemon (CodeRunManager), not to an HTTP request: POST /messages starts
// or queues a turn and answers at once, and GET /stream is a separate stream the client can close and reopen without
// ever stopping the run.
import type { Context, Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { holdOpen } from '../../auth'
import type { AgentRun, Message } from '../../chat/db'
import { parseReasoningEffort } from '../../chat/reasoning-effort'
import { nonStringField } from '../../util/string-fields'
import type { SteerKind } from '../code-run-manager'
import { resolveSessionShell } from '../shells/resolve-session'
import { agentCwd } from '../worktree'
import { badContextFiles, type CodeRouteContext, codeError, compactionInProgress, findSession, modelRefusal, noRepoRoot, readCodeBody } from './code-route-support'
import { contextFilesBlock } from './session-view'
import { shellRefusalStatus } from './shell-choice'

interface TurnBody {
  content?: string
  promptOverride?: string
  contextFiles?: string[]
  thinkingBudget?: number
  reasoningEffort?: string
  kind?: string
  model?: string
}

export function registerTurnRoutes(app: Hono, ctx: CodeRouteContext): void {
  app.post('/api/v1/code/sessions/:id/stop', (c) => {
    ctx.runs.stop(c.req.param('id'))
    return c.json({ ok: true })
  })
  // Unlike /stop, keeps the rest of the queue (CodeRunManager.sendNow).
  app.post('/api/v1/code/sessions/:id/queue/:userMsgId/send-now', (c) => c.json({ ok: ctx.runs.sendNow(c.req.param('id'), c.req.param('userMsgId')) }))
  app.post('/api/v1/code/sessions/:id/messages', (c) => startTurn(c, ctx))
  app.get('/api/v1/code/sessions/:id/stream', (c) => streamRun(c, ctx))
}

/** Starts the turn, or queues it behind an active one (no 409): a follow-up sent mid-run then survives a disconnect
 *  and still runs in order. `kind: 'steer'` redirects the active turn instead; anything else is a follow-up. */
async function startTurn(c: Context, ctx: CodeRouteContext): Promise<Response> {
  const b = await readCodeBody<TurnBody>(c)
  if (b instanceof Response) return b
  const kind: SteerKind = b.kind === 'steer' ? 'steer' : 'followUp'
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  const conv = ctx.db.getConversation(run.convId, true)
  if (!conv) return codeError(c, 404, 'not_found', 'Session conversation not found.')
  const refusal = turnRefusal(c, ctx, run, b)
  if (refusal) return refusal
  const noShell = kind === 'steer' && ctx.runs.isActive(run.id) ? null : await shellRefusal(c, ctx, run)
  if (noShell) return noShell
  const requestedModel = (b.model ?? '').trim() || undefined
  const model = await modelRefusal(c, ctx.d, requestedModel)
  if ('refusal' in model) return model.refusal
  const turn = turnTask(c, ctx, run, b, conv.messages ?? [])
  if (turn instanceof Response) return turn
  // agentCwd, never repoRoot: the agent edits the worktree that git status, commit and push point at.
  const enqueueParams = { convId: run.convId, repoRoot: agentCwd(run), task: turn.task, userMsgId: turn.userMsgId, ownsUserMsg: turn.ownsUserMsg, rerun: !turn.ownsUserMsg, thinkingBudget: b.thinkingBudget, reasoningEffort: parseReasoningEffort(b.reasoningEffort), model: requestedModel }
  if (kind === 'steer') {
    const { steered, queued } = await ctx.runs.steer(run.id, enqueueParams)
    return c.json({ ok: true, queued, steered, userMessageId: turn.userMsgId }, 202)
  }
  const { queued } = ctx.runs.enqueue(run.id, enqueueParams)
  return c.json({ ok: true, queued, steered: false, userMessageId: turn.userMsgId }, 202)
}

/** Before anything is stored: a turn queued during a compaction would run on the history being replaced, and its
 *  message would land past the cut being computed. */
function turnRefusal(c: Context, { compacting }: CodeRouteContext, run: AgentRun, b: TurnBody): Response | null {
  if (!run.repoRoot) return noRepoRoot(c)
  if (compacting.has(run.id)) return compactionInProgress(c)
  if (badContextFiles(b.contextFiles)) return codeError(c, 400, 'invalid_input', 'contextFiles must be an array of strings.')
  const notString = nonStringField(b, ['content', 'promptOverride', 'model'])
  return notString ? codeError(c, 400, 'invalid_input', `${notString} must be a string.`) : null
}

/** A gone shell is refused here rather than as the turn's stream error: the web opens its stream only after this
 *  answers, so a turn that failed at once would have ended unseen. A steer into a live turn starts nothing and is not
 *  checked: that turn keeps the launch it was built with. */
async function shellRefusal(c: Context, { d }: CodeRouteContext, run: AgentRun): Promise<Response | null> {
  const shell = await resolveSessionShell(d, run)
  return shell.ok ? null : codeError(c, shellRefusalStatus(shell.code, 409), shell.code, shell.message)
}

/** The turn's task: a new message is stored and owned by the turn (a Stop that drops it deletes the row), prompted as
 *  `promptOverride` when given (history replays the stored text); with no content, the last user message of the
 *  conversation as read before the checks runs again, and its row is left alone. */
function turnTask(c: Context, { db }: CodeRouteContext, run: AgentRun, b: TurnBody, shown: Message[]): { task: string; userMsgId: string; ownsUserMsg: boolean } | Response {
  const newContent = (b.content ?? '').trim()
  if (newContent) {
    const userMsgId = db.addMessage(run.convId, 'user', newContent, { textAttachments: b.contextFiles }).id
    return { task: contextFilesBlock(b.contextFiles) + ((b.promptOverride ?? '').trim() || newContent), userMsgId, ownsUserMsg: true }
  }
  const lastUser = shown.filter((m) => m.role === 'user').at(-1)
  if (!lastUser) return codeError(c, 400, 'no_task', 'No task to run.')
  return { task: contextFilesBlock(lastUser.textAttachments) + lastUser.content, userMsgId: lastUser.id, ownsUserMsg: false }
}

/** (Re)connects to a session's run: `fromSeq` is the last seq the client saw; the buffer since then is replayed, then
 *  the live tail. Closing it closes only this subscriber. holdOpen: the key that let it in can be revoked meanwhile
 *  (endStaleStreams). Up front: a `meta` frame for the in-flight turn (its real one may have aged out), the queue, and
 *  the step checklist when there is one. */
function streamRun(c: Context, ctx: CodeRouteContext): Response {
  const run = findSession(c, ctx)
  if (run instanceof Response) return run
  const fromSeqRaw = Number.parseInt(c.req.query('fromSeq') ?? '', 10)
  const fromSeq = Number.isFinite(fromSeqRaw) && fromSeqRaw >= 0 ? fromSeqRaw : 0
  const { runs } = ctx
  return streamSSE(c, holdOpen(c, async (stream) => {
    const sub = runs.subscribe(run.id, fromSeq)
    stream.onAbort(() => { sub.close() })
    const meta = runs.activeMeta(run.id)
    if (meta) await stream.writeSSE({ event: 'meta', data: JSON.stringify(meta) })
    await stream.writeSSE({ event: 'queue', data: JSON.stringify({ queued: runs.queued(run.id) }) })
    const todos = runs.todos(run.id)
    if (todos.length > 0) await stream.writeSSE({ event: 'todos', data: JSON.stringify({ todos }) })
    for await (const ev of sub) await stream.writeSSE({ id: String(ev.seq), event: ev.event, data: JSON.stringify(ev.data) })
  }))
}
