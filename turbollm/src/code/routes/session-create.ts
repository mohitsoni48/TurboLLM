// POST /api/v1/code/sessions: a new Code session (a `code` conversation and its agent run), with its shell chosen
// and its worktree made before anything is stored, so a refusal leaves nothing behind.
import type { Context } from 'hono'
import type { AgentRun } from '../../chat/db'
import type { CodeMode } from '../persona'
import { nonStringField } from '../../util/string-fields'
import { createSessionWorktree } from '../worktree'
import { badContextFiles, type CodeRouteContext, codeError, readCodeBody, VALID_MODES } from './code-route-support'
import { cleanSessionTitle } from './session-view'
import { chooseNewSessionShell } from './shell-choice'

interface CreateSessionBody {
  repoRoot?: string
  repoBranch?: string
  modelKey?: string
  mode?: string
  task?: string
  title?: unknown
  useWorktree?: boolean
  worktreeBranch?: string
  worktreeBase?: string
  contextFiles?: string[]
  shell?: string
}

/** The checked request: what the session is created from. */
interface SessionRequest {
  body: CreateSessionBody
  repoRoot: string
  task: string
  chosenTitle: string
  mode: CodeMode
}

/** Where the session's agent works: its shell, and the worktree made for it when one was asked for. */
interface SessionPlace {
  codeAgent: AgentRun['codeAgent']
  shell?: string
  worktreePath?: string
  worktreeBranch?: string
}

export async function createSession(c: Context, ctx: CodeRouteContext): Promise<Response> {
  const b = await readCodeBody<CreateSessionBody>(c)
  if (b instanceof Response) return b
  const request = checkSessionRequest(c, b)
  if (request instanceof Response) return request
  const place = await prepareSessionPlace(c, ctx, request)
  if (place instanceof Response) return place
  return c.json(storeSession(ctx, request, place), 201)
}

/** The base is a name for git to resolve: anything but a string is refused, never taken for "no base", which would
 *  branch off the current checkout; the same for the other text fields. A `title` that is not text is ignored. */
function checkSessionRequest(c: Context, b: CreateSessionBody): SessionRequest | Response {
  const notString = nonStringField(b, ['repoRoot', 'task', 'repoBranch', 'modelKey', 'worktreeBranch', 'worktreeBase', 'shell'])
  if (notString) return codeError(c, 400, 'invalid_input', `${notString} must be a string.`)
  const request = { body: b, repoRoot: (b.repoRoot ?? '').trim(), task: (b.task ?? '').trim(), chosenTitle: cleanSessionTitle(b.title), mode: (b.mode ?? 'auto') as CodeMode }
  if (!request.repoRoot) return codeError(c, 400, 'invalid_input', 'repoRoot is required.')
  if (!request.task) return codeError(c, 400, 'invalid_input', 'A task description is required.')
  if (!VALID_MODES.has(request.mode)) return codeError(c, 400, 'invalid_input', 'mode must be one of: auto, plan, ask.')
  if (badContextFiles(b.contextFiles)) return codeError(c, 400, 'invalid_input', 'contextFiles must be an array of strings.')
  return request
}

/** The global "Code agent" default is snapshotted onto the run here, the one moment it is read. Only the built-in
 *  agent gets a shell (other agents run in their own terminal). "Use worktree" makes a real worktree (ADR-316) before
 *  the conversation row exists, so a failure is a plain 400 and no half-made session claims an isolation it lacks. */
async function prepareSessionPlace(c: Context, { d }: CodeRouteContext, request: SessionRequest): Promise<SessionPlace | Response> {
  const b = request.body
  const place: SessionPlace = { codeAgent: d.store.snapshot().code.defaultAgent, worktreeBranch: b.worktreeBranch }
  if (place.codeAgent === 'turbollm') {
    const choice = await chooseNewSessionShell(c, d, b.shell)
    if (!choice.ok) return codeError(c, choice.status, choice.code, choice.message)
    place.shell = choice.ref
  }
  if (!b.useWorktree) return place
  const created = await createSessionWorktree({ repoRoot: request.repoRoot, branch: b.worktreeBranch || request.task, base: b.worktreeBase })
  if (!created.ok) return codeError(c, 400, created.code, created.message)
  // The branch git actually used: findFreeBranchName may have suffixed a name that was taken.
  return { ...place, worktreePath: created.path, worktreeBranch: created.branch }
}

/** `repoRoot` stays the base repository: `git worktree remove` runs from it, and it is the session's project
 *  (`agentCwd()` picks between them). A chosen title switches off the one-time auto title. The task is seeded as the
 *  first user message, with its context files as chips; POST /messages folds them into the prompt. */
function storeSession({ db }: CodeRouteContext, request: SessionRequest, place: SessionPlace): { sessionId: string; convId: string } {
  const b = request.body
  const conv = db.createConversation({ kind: 'code', modelKey: b.modelKey })
  db.setConversationMode(conv.id, request.mode)
  const run = db.createAgentRun({
    convId: conv.id,
    title: request.chosenTitle || request.task.slice(0, 60),
    allowedTools: [],
    repoRoot: request.repoRoot,
    repoBranch: b.repoBranch,
    useWorktree: b.useWorktree,
    worktreeBranch: place.worktreeBranch,
    worktreeBase: b.worktreeBase,
    worktreePath: place.worktreePath,
    codeAgent: place.codeAgent,
    shell: place.shell,
  })
  if (request.chosenTitle) db.updateAgentRun(run.id, { titleAutoSynced: true })
  db.addMessage(conv.id, 'user', request.task, { textAttachments: b.contextFiles })
  return { sessionId: run.id, convId: conv.id }
}
