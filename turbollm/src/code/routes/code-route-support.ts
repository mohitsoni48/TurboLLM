// What every Code route group shares: the error answer, the body reader, the per-app context the entry point builds,
// the session lookup and the model check a turn or a compaction makes.
import type { Context } from 'hono'
import type { AgentRun, ConversationStore } from '../../chat/db'
import { reloadFailedRefusal, waitOutChatHold } from '../../chat/held-chat-model'
import type { Deps } from '../../deps'
import type { CodeRunManager } from '../code-run-manager'
import type { CodeMode } from '../persona'
import type { removeSessionWorktree } from '../worktree'

// 503 is Turbo Link's (ADR-376): a linked machine that went offline between the picker listing it and this turn
// being submitted. Deliberately not 409: nothing about THIS machine's state is wrong.
export type CodeStatus = 200 | 201 | 202 | 400 | 403 | 404 | 409 | 500 | 503

export function codeError(c: Context, status: CodeStatus, code: string, message: string): Response {
  return c.json({ error: { code, message } }, status)
}

/** `string:rtmd.error.malformed_json` (RTMD-C-011). */
export const MALFORMED_JSON_MESSAGE = 'The request body is not valid JSON.'

/** The per-app state every Code route group reads, built once by registerCodeRoutes. */
export interface CodeRouteContext {
  d: Deps
  db: ConversationStore
  /** The daemon-owned run registry (code-run-manager.ts): it owns each run, independent of any HTTP request. */
  runs: CodeRunManager
  /** Sessions whose manual /compact is still running. GET /sessions/:id reports it, and the turn, /clear, /resume,
   *  /fork, /revert and a second /compact answer 409 compaction_in_progress until it settles. */
  compacting: Set<string>
  /** What a deleted or failed fork's worktree is removed with (the route tests' seam). */
  removeWorktree: typeof removeSessionWorktree
  /** The label of a shell from the last finished detection: listing sessions never starts one. */
  cachedShellLabel: (ref: string) => string | undefined
}

/** The request's JSON fields: {} when there is no body or it is not an object, the malformed answer (RTMD-C-011)
 *  when it does not parse. Whitespace alone does not parse. */
export async function readCodeBody<T>(c: Context): Promise<T | Response> {
  const text = await c.req.text()
  if (text === '') return {} as T
  const parsed = parseJson(text)
  if (!parsed.ok) return codeError(c, 400, 'invalid_input', MALFORMED_JSON_MESSAGE)
  const value = parsed.value
  return (typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}) as T
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (error) {
    if (error instanceof SyntaxError) return { ok: false }
    throw error
  }
}

/** The session the route's `:id` names, or its 404. */
export function findSession(c: Context, ctx: CodeRouteContext): AgentRun | Response {
  return ctx.db.getAgentRun(c.req.param('id') ?? '') ?? codeError(c, 404, 'not_found', 'Session not found.')
}

export function compactionInProgress(c: Context): Response {
  return codeError(c, 409, 'compaction_in_progress', 'This session is being compacted. Wait for the compaction to finish.')
}

export function noRepoRoot(c: Context): Response {
  return codeError(c, 400, 'invalid_input', 'Session has no repo root.')
}

/** The refusal of a local turn or compaction with no model to run on, or null. Held, not refused, while the model is
 *  out for media generation (MGEN-C-031); when it did not come back, the held request ends as a held chat turn does
 *  (MGEN-C-033). */
export async function localModelRefusal(c: Context, d: Deps): Promise<Response | null> {
  const hold = await waitOutChatHold(d, c.req.raw.signal)
  const ms = d.manager.status()
  const isLoaded = ms.state === 'running' && !!ms.model
  if (isLoaded && d.manager.target()) return null
  if (hold) {
    const refusal = reloadFailedRefusal(hold)
    return codeError(c, refusal.status, refusal.code, refusal.message)
  }
  return codeError(c, 409, 'model_not_loaded', isLoaded ? 'Engine not running.' : 'Load a model first.')
}

/** The refusal of a turn or compaction pointed at a model, or null. A linked machine's model (Turbo Link, ADR-376) is
 *  not judged by this machine's engine; `resolveRemoteTarget` is the router's own resolution, so a local key carrying
 *  its own slash still takes the local path. */
export async function modelRefusal(c: Context, d: Deps, requestedModel: string | undefined): Promise<{ refusal: Response } | { remote: boolean }> {
  const remoteRoute = requestedModel ? d.modelRouter.resolveRemoteTarget(requestedModel) : undefined
  if (remoteRoute && 'status' in remoteRoute) return { refusal: codeError(c, 503, 'remote_unavailable', remoteRoute.message) }
  if (remoteRoute) return { remote: true }
  const noModel = await localModelRefusal(c, d)
  return noModel ? { refusal: noModel } : { remote: false }
}

/** `contextFiles` (and a commit's `files`) are stored or used as arrays of strings: anything else is refused before
 *  it is stored (a string or object crashed the chat and Code views). Absent or null is fine. */
export function badContextFiles(v: unknown): boolean {
  return v != null && !(Array.isArray(v) && v.every((x) => typeof x === 'string'))
}

export const VALID_MODES = new Set<CodeMode>(['auto', 'plan', 'ask'])
