// How a Code session is shown: the sidebar row, its status, the session title a person gives it, the attached
// context-file block of a turn's prompt and the revert target check.
import type { AgentRun, Message } from '../../chat/db'

/** The Session name box in the web UI stops at this many characters; the API holds the same limit. */
const MAX_SESSION_TITLE_LENGTH = 120

/** A request can carry a title of any length; only this much of it is ever looked at. */
const MAX_SESSION_TITLE_INPUT = 10_000

/** A name a person gave a session: one line of at most MAX_SESSION_TITLE_LENGTH characters, cut only between
 *  characters as the reader sees them (a flag or a family emoji is several code points but one character), and not
 *  ending in a space. '' if it is not text. */
export function cleanSessionTitle(value: unknown): string {
  if (typeof value !== 'string') return ''
  const oneLine = value.slice(0, MAX_SESSION_TITLE_INPUT).replace(/\s+/g, ' ').trim()
  let title = ''
  let codePoints = 0
  for (const { segment } of new Intl.Segmenter().segment(oneLine)) {
    const size = Array.from(segment).length
    if (codePoints + size > MAX_SESSION_TITLE_LENGTH) break
    title += segment
    codePoints += size
  }
  return title.trimEnd()
}

/** Is `messageId` a valid revert target in `messages`? Decides no cut point: a revert deactivates `messageId` and
 *  everything after it (ConversationStore.deactivateMessagesFrom), leaving everything before it untouched. */
export function resolveRevertCut(
  messages: Message[],
  messageId: string,
): { ok: true; revertText: string } | { ok: false; error: 'not_found' | 'not_a_user_message' | 'no_earlier_message' } {
  const idx = messages.findIndex((m) => m.id === messageId)
  if (idx === -1) return { ok: false, error: 'not_found' }
  if (messages[idx].role !== 'user') return { ok: false, error: 'not_a_user_message' }
  if (idx === 0) return { ok: false, error: 'no_earlier_message' }
  return { ok: true, revertText: messages[idx].content }
}

/** Attached context-file paths (the composer's "Add context" picker) as a prompt instruction: paths only, never their
 *  content, since the agent's own containment-checked `read` tool reads them. '' when there are none. */
export function contextFilesBlock(paths: string[] | undefined): string {
  const clean = (paths ?? []).map((p) => p.trim()).filter(Boolean)
  if (clean.length === 0) return ''
  return `Context file(s) the user attached — read them if relevant before proceeding:\n${clean.map((p) => `- ${p}`).join('\n')}\n\n`
}

/** agent_runs.status → sidebar SessionStatus. 'merged' is unused. */
export function toSessionStatus(status: AgentRun['status']): 'merged' | 'review' | 'done' | 'aborted' {
  switch (status) {
    case 'done':
      return 'done'
    case 'failed':
    case 'cancelled':
    case 'interrupted':
      return 'aborted'
    default:
      return 'review'
  }
}

/** Relative "2h ago" label for the sidebar. */
function relativeTime(iso: string): string {
  const secs = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (secs < 60) return 'just now'
  const mins = Math.round(secs / 60)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

/** A run as the sidebar row (MockCodeSession), plus the fields the workspace view needs. `branch` is the worktree's
 *  real branch when there is one (`repoBranch` is set only for a session working in the repo itself). `repoRoot`
 *  stays the project the user picked; `worktreePath` is where the agent works. */
export function toSidebarRow(run: AgentRun, cachedShellLabel: (ref: string) => string | undefined) {
  const shell = run.shell ?? 'auto'
  return {
    shell,
    shellLabel: cachedShellLabel(shell) ?? run.shell ?? 'Automatic',
    id: run.id,
    convId: run.convId,
    title: run.title,
    status: toSessionStatus(run.status),
    branch: run.worktreeBranch ?? run.repoBranch ?? '',
    when: relativeTime(run.createdAt),
    add: run.linesAdded ?? 0,
    del: run.linesRemoved ?? 0,
    mode: undefined as string | undefined,
    running: undefined as boolean | undefined,
    createdAt: run.createdAt,
    repoRoot: run.repoRoot ?? '',
    worktreePath: run.worktreePath ?? '',
    codeAgent: run.codeAgent ?? 'turbollm',
    error: run.error,
    archivedAt: run.archivedAt,
    clearedUpToMessageId: run.clearedUpToMessageId,
    revertedFromMessageId: run.revertedFromMessageId,
  }
}
