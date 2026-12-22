// Code API routes (Phase 1) — a real pi-SDK Code session surface. Mirrors chat-routes.ts
// conventions exactly (err()/body() helpers, an inflight AbortController map, streamSSE, the
// model-loaded 409 guard, the generation-in-flight 409 guard) so the existing frontend SSE
// parser (chat-api.ts) works unchanged.
//
//   POST  /api/v1/code/sessions              → create a session (conv kind:'code' + agent_run)
//   POST  /api/v1/code/sessions/:id/messages → start/queue a turn (daemon-owned; JSON, not SSE)
//   GET   /api/v1/code/sessions/:id/stream   → SSE: (re)connect to a run — replay buffer + live-tail
//   GET   /api/v1/code/sessions              → list sessions, mapped to sidebar rows
//   GET   /api/v1/code/sessions/:id          → one session + its conversation messages
//   PATCH /api/v1/code/sessions/:id/mode     → change auto/plan/ask for the NEXT run
//   POST  /api/v1/code/sessions/:id/compact  → manually summarize history-so-far (blocked while running)
//   POST  /api/v1/code/sessions/:id/stop     → abort the in-flight run + drop the queue
//   (approvals reuse the existing POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve)
//
// Background / reconnectable runs (Task 5): a run's lifecycle is owned by CodeRunManager (the
// daemon), NOT by the HTTP request. POST /messages starts or queues a turn and returns
// immediately; the actual event stream is a SEPARATE GET /stream the client can open, close
// (navigate away), and reopen without ever aborting the run. See code-run-manager.ts.
import type { Context, Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { CodeSessionDeletion, Deps } from '../deps'
import { holdOpen, isLocalRequest } from '../auth'
import type { CodeShellsResponse, ForkCodeSessionRequest } from '../contract/code-shells'
import { AUTO_OPTION, shellNotAvailableMessage } from './shells/catalog'
import { resolveSessionShell, shellUnavailableMessage } from './shells/resolve-session'
import { releaseSessionProcesses } from './shells/session-release'
import { formatShellRef, isCustomShellRef, parseShellRef } from './shells/shell-ref'
import type { ResolveRefusalCode, ShellCatalogPort } from './shells/types'
import { forkTitle, type AgentRun, type ConversationStore, type Message } from '../chat/db'
import { CodeRunManager, type SteerKind } from './code-run-manager'
import { parseReasoningEffort } from '../chat/reasoning-effort'
import { compactCodeSession, disposeLspClientsForConv } from './code-session'
import { revertFileEdits } from './revert'
import { agentCwd, createSessionWorktree, removeSessionWorktree, runGit } from './worktree'
import { codeSessionExportFilename, serializeCodeSessionMarkdown } from './session-export'
import { commitGitChanges, getGithubCompareUrl, getGitStatus, pushGitBranch } from './git-actions'
import { runShellCommand, shellContextText } from './code-shell'
import { agentAvailability, installAgent } from './agent-availability'
import { agentsMdPresence } from './persona'
import type { CodeMode } from './persona'
import { sessionAuth } from './session-auth'
import { nonStringField } from '../util/string-fields'
import { body } from '../api/http'
import { reloadFailedRefusal, waitOutChatHold } from '../chat/held-chat-model'

// 503 is Turbo Link's (ADR-376): a linked machine that went offline between the picker
// listing it and this turn being submitted. Deliberately not 409 — nothing about THIS
// machine's state is wrong, and the fix is on the other box.
type S = 200 | 201 | 202 | 400 | 403 | 404 | 409 | 500 | 503
function err(c: Context, s: S, code: string, msg: string) { return c.json({ error: { code, message: msg } }, s) }

/** The refusal of a local turn or compaction with no model to run on, or null. Held, not refused, while the model is
 *  out for media generation (MGEN-C-031); when it did not come back, the held request ends as a held chat turn does
 *  (MGEN-C-033). */
async function localModelRefusal(c: Context, d: Deps): Promise<Response | null> {
  const hold = await waitOutChatHold(d, c.req.raw.signal)
  const ms = d.manager.status()
  const isLoaded = ms.state === 'running' && !!ms.model
  if (isLoaded && d.manager.target()) return null
  if (hold) {
    const refusal = reloadFailedRefusal(hold)
    return err(c, refusal.status, refusal.code, refusal.message)
  }
  return err(c, 409, 'model_not_loaded', isLoaded ? 'Engine not running.' : 'Load a model first.')
}
/** `contextFiles` is stored as the user row's textAttachments, which the chat and Code views
 *  render as an array of strings (a string or object there crashed them): anything else is
 *  refused before it is stored. Absent or null is fine. */
function badContextFiles(v: unknown): boolean {
  return v != null && !(Array.isArray(v) && v.every((x) => typeof x === 'string'))
}

const VALID_MODES = new Set<CodeMode>(['auto', 'plan', 'ask'])

/** The Session name box in the web UI stops at this many characters; the API holds the same limit. */
const MAX_SESSION_TITLE_LENGTH = 120

/** A request can carry a title of any length; only this much of it is ever looked at. */
const MAX_SESSION_TITLE_INPUT = 10_000

/** A name a person gave a session: one line of at most MAX_SESSION_TITLE_LENGTH characters, cut only
 *  between characters as the reader sees them (a flag or a family emoji is several code points but one
 *  character), and not ending in a space. '' if it is not text. */
function cleanSessionTitle(value: unknown): string {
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

/** Pure validation for POST .../revert (founder bug report, 2026-07-17; corrected same day after
 *  live-testing against a real 40-message session — see the route below for the full story): is
 *  `messageId` a valid revert target in `messages`? Exported for direct unit testing without a
 *  live route/DB/CodeRunManager. Deliberately does NOT decide any cut point — a revert deactivates
 *  (is_active=0) `messageId` and everything after it (ConversationStore.deactivateMessagesFrom),
 *  which correctly discards the reverted range while leaving everything BEFORE it untouched,
 *  unlike the old clearedUpToMessageId-cursor approach this replaces. */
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

/** Formats attached context-file paths (the composer's "Add context" file picker) as a prompt
 *  instruction — PATHS only, never fetched/inlined content: the agent already has a real `read`
 *  tool, containment-checked the exact same way any other read call is, so pointing it at the
 *  file is simpler and strictly safer than a second, separate content-fetch path here. Returns
 *  '' when there are none, so it's a no-op to prepend unconditionally. */
export function contextFilesBlock(paths: string[] | undefined): string {
  const clean = (paths ?? []).map((p) => p.trim()).filter(Boolean)
  if (clean.length === 0) return ''
  return `Context file(s) the user attached — read them if relevant before proceeding:\n${clean.map((p) => `- ${p}`).join('\n')}\n\n`
}

/** agent_runs.status → sidebar SessionStatus (plan §2). 'merged' is unused in Phase 1. */
export function toSessionStatus(status: AgentRun['status']): 'merged' | 'review' | 'done' | 'aborted' {
  switch (status) {
    case 'done': return 'done'
    case 'failed':
    case 'cancelled':
    case 'interrupted': return 'aborted'
    case 'queued':
    case 'running':
    default: return 'review'
  }
}

/** Relative "2h ago" label for the sidebar. */
function relativeTime(iso: string): string {
  const then = new Date(iso).getTime()
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (secs < 60) return 'just now'
  const mins = Math.round(secs / 60)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  return `${days}d ago`
}

/** Serialize a run to the sidebar row shape (MockCodeSession), plus a few extra fields the
 *  workspace view needs. Extra fields are harmless to the sidebar renderer. */
function toSidebarRow(run: AgentRun, cachedShellLabel: (ref: string) => string | undefined) {
  const shell = run.shell ?? 'auto'
  return {
    shell,
    // From the last finished detection only: listing sessions never starts one.
    shellLabel: cachedShellLabel(shell) ?? run.shell ?? 'Automatic',
    id: run.id,
    convId: run.convId,
    title: run.title,
    status: toSessionStatus(run.status),
    // A worktree session's real branch is the one git created for it — `repoBranch` is only ever
    // set for a session working directly in the repo, so without this the sidebar showed a blank
    // branch for exactly the sessions that have a dedicated one (caught in end-to-end testing).
    branch: run.worktreeBranch ?? run.repoBranch ?? '',
    when: relativeTime(run.createdAt),
    add: run.linesAdded ?? 0,
    del: run.linesRemoved ?? 0,
    mode: undefined as string | undefined, // filled from conv below when available
    running: undefined as boolean | undefined, // filled from CodeRunManager below when available
    createdAt: run.createdAt,
    // `repoRoot` stays the PROJECT — that's what the user picked and what identifies the session.
    // `worktreePath` is where the agent actually works; surfaced alongside rather than replacing
    // it, so the UI can show both without either being a lie.
    repoRoot: run.repoRoot ?? '',
    worktreePath: run.worktreePath ?? '',
    codeAgent: run.codeAgent ?? 'turbollm',
    error: run.error,
    archivedAt: run.archivedAt,
    clearedUpToMessageId: run.clearedUpToMessageId,
    revertedFromMessageId: run.revertedFromMessageId,
  }
}

/** What a Code session's agent left running in the background (its bash commands' jobs, util/tether.ts holds them in
 *  the session's scope, and what its WSL commands left inside the distro) ends when the session is archived or
 *  deleted. The same release a routine's session gets at the end of its run (session-release.ts). */
export function releaseCodeSessionProcesses(sessionId: string): Promise<void> {
  return releaseSessionProcesses(sessionId)
}

const CUSTOM_SHELL_HOST_ONLY = 'Custom shell paths can only be chosen on the computer running TurboLLM.'

type ShellAvailability = { ok: true } | { ok: false; code: ResolveRefusalCode; message: string }

type ShellChoice =
  | { ok: true; ref: string }
  | { ok: false; status: 400 | 403 | 503; code: string; message: string }

/** A timed-out shell detection is answered as retryable (503), whatever status a gone shell gets on that route. */
function shellRefusalStatus<Gone extends 400 | 409>(code: string, goneStatus: Gone): Gone | 503 {
  return code === 'shell_detection_incomplete' ? 503 : goneStatus
}

/** The shell a new built-in-agent session starts in: the one asked for, or the configured default, checked now so a
 *  refusal leaves nothing behind (ADR-283 snapshot). A custom path is the host's alone (§3.4), whether asked for or
 *  inherited from the default (G-2); there is never a silent fallback to Automatic. */
async function chooseNewSessionShell(c: Context, d: Deps, requested: string | undefined): Promise<ShellChoice> {
  const explicit = requested?.trim()
  if (explicit) return checkShellChoice(c, d, explicit, async () => CUSTOM_SHELL_HOST_ONLY)
  // The config loader already turns a missing or unreadable default into 'auto'.
  return checkShellChoice(c, d, d.store.snapshot().code.defaultShell || 'auto', () => customDefaultRefusal(d.shells))
}

/** The shell a fork runs in, checked before its worktree exists: the one asked for, checked like a new session's, or
 *  else the original's. An inherited shell must still be available, so a doomed fork is refused rather than made;
 *  inheriting is not choosing, so a remote caller may inherit a custom path. */
async function chooseForkShell(c: Context, d: Deps, requested: string | undefined, inherited: string | undefined): Promise<ShellChoice> {
  const explicit = requested?.trim()
  if (explicit) return checkShellChoice(c, d, explicit, async () => CUSTOM_SHELL_HOST_ONLY)
  const ref = inherited ?? 'auto'
  const availability = await shellAvailability(d.shells, ref)
  if (availability.ok) return { ok: true, ref }
  if (availability.code === 'shell_detection_incomplete') return { ok: false, status: 503, code: availability.code, message: availability.message }
  return { ok: false, status: 400, code: 'shell_unavailable', message: shellUnavailableMessage(d.shells?.cachedLabel(ref) ?? ref) }
}

/** A shell ref parses, a custom path comes only from the host (refused with `hostOnlyMessage` otherwise), and the
 *  shell is available now. Answers the ref in its stored form. */
async function checkShellChoice(c: Context, d: Deps, ref: string, hostOnlyMessage: () => Promise<string>): Promise<ShellChoice> {
  const parsed = parseShellRef(ref)
  if (!parsed.ok) return { ok: false, status: 400, code: 'invalid_input', message: parsed.message }
  if (parsed.ref.kind === 'custom' && !isLocalRequest(c, d)) {
    return { ok: false, status: 403, code: 'host_only', message: await hostOnlyMessage() }
  }
  const availability = await shellAvailability(d.shells, ref)
  if (!availability.ok) return { ok: false, status: shellRefusalStatus(availability.code, 400), code: availability.code, message: availability.message }
  return { ok: true, ref: formatShellRef(parsed.ref) }
}

async function customDefaultRefusal(shells: ShellCatalogPort | undefined): Promise<string> {
  const usable = (await listShellOptions(shells)).map((s) => s.ref).join(', ')
  return `The default shell is a custom path, which can only be used from the computer running TurboLLM. Start the session with "shell" set to one of: ${usable}.`
}

async function shellAvailability(shells: ShellCatalogPort | undefined, ref: string): Promise<ShellAvailability> {
  if (ref === 'auto') return { ok: true }
  if (!shells) return { ok: false, code: 'shell_unavailable', message: shellNotAvailableMessage(ref) }
  return shells.resolve(ref)
}

async function listShellOptions(shells: ShellCatalogPort | undefined, opts: { refresh?: boolean } = {}) {
  return shells ? (await shells.list(opts)).shells : [AUTO_OPTION]
}

/** Permanently deletes a Code session with everything it holds outside the database: its LSP clients, its agent's
 *  background jobs and its worktree, then its rows (db.deleteCodeSession). Refused while a run is active, so a live
 *  turn never deletes out from under itself. With `keepWhenWorktreeStays` (the retention sweep, which no user asked to
 *  delete anything), a session whose worktree could not be removed is kept, rows and all, rather than leaving that
 *  worktree's uncommitted work with nothing pointing at it. */
export async function deleteCodeSessionWithCleanup(
  db: ConversationStore, runs: Pick<CodeRunManager, 'isActive'>, id: string, removeWorktree: typeof removeSessionWorktree,
  { keepWhenWorktreeStays = false } = {},
): Promise<CodeSessionDeletion> {
  const run = db.getAgentRun(id)
  if (!run) return { deleted: false, reason: 'not_found' }
  if (runs.isActive(id)) return { deleted: false, reason: 'run_active' }
  disposeLspClientsForConv(run.convId)
  // Its agent's background jobs end first, and are gone before the worktree is removed: one whose cwd is the
  // worktree stops Windows from removing the directory, and on POSIX it could keep writing into it, so `git
  // worktree remove` (without --force) refused for its untracked files.
  await releaseCodeSessionProcesses(id)

  // Clean up the session's worktree, but never at the cost of unmerged work. `git worktree
  // remove` (deliberately without --force) refuses while the worktree has modified or untracked
  // files, so uncommitted changes block removal and are reported instead of vanishing with the
  // session. Committed work is safe either way — removing a worktree does not delete its branch.
  let worktreeNote: string | undefined
  if (run.worktreePath && run.repoRoot) {
    const removed = await removeWorktree(run.repoRoot, run.worktreePath)
    if (!removed.ok) worktreeNote = removed.message
  }
  if (worktreeNote && keepWhenWorktreeStays) return { deleted: false, reason: 'worktree_kept', worktreeNote }

  db.deleteCodeSession(id)
  // The session row is gone regardless — leaving it behind because a directory couldn't be
  // cleaned would strand the user with an undeletable session. The note tells them what is
  // still on disk and the exact command to finish the job.
  return worktreeNote ? { deleted: true, worktreeNote } : { deleted: true }
}

/** `seams` is for the route tests: what the delete route removes the session's worktree with. */
export function registerCodeRoutes(app: Hono, d: Deps, codeRuns?: CodeRunManager, seams: { removeSessionWorktree?: typeof removeSessionWorktree } = {}): void {
  const { db } = d
  const removeWorktree = seams.removeSessionWorktree ?? removeSessionWorktree
  const cachedShellLabel = (ref: string) => d.shells?.cachedLabel(ref)

  // The daemon-owned run registry for this app instance — either the shared instance a caller
  // already constructed (cli.ts, so Routine execution and this UI observe the same sessions), or
  // one built fresh here (every pre-existing test call site, unchanged). Owns each Code run's
  // AbortController + ring buffer, independent of any HTTP request. Reconciled exactly once
  // here, regardless of which path constructed it, since registerCodeRoutes itself only ever
  // runs once per app instance.
  const runs = codeRuns ?? new CodeRunManager(d)
  runs.reconcileOnStartup()

  // Sessions whose manual /compact is still running (POST /compact below). That call runs to the
  // end whatever happens to the page that asked for it, but it was known only to that page's own
  // state: a page reopened (or another tab) mid-compaction showed no sign of it, and a turn, a
  // /clear, a /resume, a /revert or a second /compact sent meanwhile was accepted against the
  // history being summarized. GET /sessions/:id reports it, and those routes answer 409
  // compaction_in_progress until it settles. A `!` command's output (/exec) is still stored: it
  // lands after the cut the compaction is computing, and stays as it is.
  const compacting = new Set<string>()
  const compactionInProgress = (c: Context) =>
    err(c, 409, 'compaction_in_progress', 'This session is being compacted. Wait for the compaction to finish.')

  // ── create a session ─────────────────────────────────────────────────────────
  app.post('/api/v1/code/sessions', async (c) => {
    const b = await body<{
      repoRoot?: string; repoBranch?: string; modelKey?: string; mode?: string; task?: string; title?: unknown
      useWorktree?: boolean; worktreeBranch?: string; worktreeBase?: string; contextFiles?: string[]; shell?: string
    }>(c)
    // The base is a name for git to resolve (createSessionWorktree trims it): anything but a string
    // is refused here, never taken for "no base", which would branch off the current checkout. The
    // same for the other text fields (nonStringField). `title` is not among them: one that is not
    // text is ignored (cleanSessionTitle).
    const notString = nonStringField(b, ['repoRoot', 'task', 'repoBranch', 'modelKey', 'worktreeBranch', 'worktreeBase', 'shell'])
    if (notString) return err(c, 400, 'invalid_input', `${notString} must be a string.`)
    const repoRoot = (b.repoRoot ?? '').trim()
    const task = (b.task ?? '').trim()
    const chosenTitle = cleanSessionTitle(b.title)
    const mode = (b.mode ?? 'auto') as CodeMode
    if (!repoRoot) return err(c, 400, 'invalid_input', 'repoRoot is required.')
    if (!task) return err(c, 400, 'invalid_input', 'A task description is required.')
    if (!VALID_MODES.has(mode)) return err(c, 400, 'invalid_input', 'mode must be one of: auto, plan, ask.')
    if (badContextFiles(b.contextFiles)) return err(c, 400, 'invalid_input', 'contextFiles must be an array of strings.')

    // Snapshot the global "Code agent" default (config.ts's code.defaultAgent) onto this run —
    // the ONE moment it's read; the session never re-reads it, same immutability as repoRoot.
    const codeAgent = d.store.snapshot().code.defaultAgent
    // The built-in agent's shell (ADR-491), chosen and checked before the worktree and the conversation exist, so a
    // refused shell leaves nothing behind. Other agents run in their own terminal: the field is ignored for them.
    let shell: string | undefined
    if (codeAgent === 'turbollm') {
      const choice = await chooseNewSessionShell(c, d, b.shell)
      if (!choice.ok) return err(c, choice.status, choice.code, choice.message)
      shell = choice.ref
    }

    // ── "Use worktree": actually create one (ADR-316) ─────────────────────────────────────
    // Until now these three fields were stored and never read, so the toggle changed nothing and
    // the agent edited the user's real working tree on the current branch — the precise outcome
    // ticking the box is meant to prevent, failing silently. Created BEFORE the conversation row
    // so a failure surfaces as a plain 400 on the create call, rather than leaving a half-made
    // session behind that claims an isolation it doesn't have.
    let worktreePath: string | undefined
    let worktreeBranch = b.worktreeBranch
    if (b.useWorktree) {
      const created = await createSessionWorktree({
        repoRoot,
        branch: b.worktreeBranch || task,
        base: b.worktreeBase,
      })
      if (!created.ok) return err(c, 400, created.code, created.message)
      worktreePath = created.path
      // The branch git actually used — findFreeBranchName may have suffixed a name that was
      // already taken, and recording the requested one would mislabel the session forever.
      worktreeBranch = created.branch
    }

    const conv = db.createConversation({ kind: 'code', modelKey: b.modelKey })
    // Record the per-session mode on the conversation (reuses the agent_mode column).
    db.setConversationMode(conv.id, mode)
    const run = db.createAgentRun({
      convId: conv.id,
      title: chosenTitle || task.slice(0, 60),
      allowedTools: [],
      repoRoot,
      repoBranch: b.repoBranch,
      useWorktree: b.useWorktree,
      worktreeBranch,                    // the branch git actually created, not the one requested
      worktreeBase: b.worktreeBase,
      // Absent unless a worktree was really created above. `repoRoot` deliberately stays the BASE
      // repository: it is what `git worktree remove` has to run from, and what the session should
      // still show as its project. `agentCwd()` is the single place that picks between them.
      worktreePath,
      codeAgent,
      shell,
    })
    // A name the user chose is theirs: switch off the one-time auto-generated title, or the first
    // successful turn would replace it (code-run-manager.ts, gated on titleAutoSynced).
    if (chosenTitle) db.updateAgentRun(run.id, { titleAutoSynced: true })
    // Seed the task as the first user message so re-opening the session shows it. Any attached
    // context-file paths are stored as textAttachments (shown as chips) — POST /messages folds
    // them into the actual prompt when this seeded task's turn runs (see contextFilesBlock).
    db.addMessage(conv.id, 'user', task, { textAttachments: b.contextFiles })
    return c.json({ sessionId: run.id, convId: conv.id }, 201)
  })

  // ── the shells a new session can use (ADR-491) ────────────────────────────────
  // Detection is the catalog's (cached 60 s; ?refresh=1 bypasses it). Only ShellOption fields go out, never a program
  // path. A custom default is reported unavailable to a remote caller, who may not use it (G-2), so its launchpad
  // preselects Automatic with a warning instead of sending a default the create route would refuse.
  app.get('/api/v1/code/shells', async (c) => {
    const defaultShell = d.store.snapshot().code.defaultShell
    const canUseCustom = isLocalRequest(c, d)
    const unusableCustomDefault = isCustomShellRef(defaultShell) && !canUseCustom
    const response: CodeShellsResponse = {
      shells: await listShellOptions(d.shells, { refresh: c.req.query('refresh') === '1' }),
      default: defaultShell,
      defaultAvailable: unusableCustomDefault ? false : (await shellAvailability(d.shells, defaultShell)).ok,
      canUseCustom,
    }
    return c.json(response)
  })

  // Checks a custom shell path on disk for the Custom shell dialog. The host's alone (§3.4): a remote caller must not
  // probe this computer's filesystem or point sessions at a program of their choosing.
  app.post('/api/v1/code/shells/validate', async (c) => {
    if (!isLocalRequest(c, d)) return err(c, 403, 'host_only', CUSTOM_SHELL_HOST_ONLY)
    const b = await body<{ path?: unknown }>(c)
    if (typeof b.path !== 'string') return err(c, 400, 'invalid_input', 'path must be a string.')
    if (!d.shells) return err(c, 400, 'shell_unavailable', 'Shell detection is not available on this computer.')
    return c.json(await d.shells.validateCustom(b.path.trim()))
  })

  // ── launchpad "Coding activity" stats ─────────────────────────────────────────
  // Real numbers (db.ts's codeStats) — replaces code-mock.ts's always-fake CODE_STATS.
  // ── which terminal-agent CLIs are installed on this machine ───────────────────────────────
  // Reported rather than guessed at, so the picker can refuse to select a harness that would only
  // fail at session-open (founder-reported live: choosing `pi` opened a terminal that immediately
  // printed "pi is not installed or not on your PATH" and then sat there dead). Deliberately does
  // NOT send label/description: those live in the frontend's own CODE_AGENTS, and duplicating them
  // here would give the same copy two owners.
  app.get('/api/v1/code/agents', async (c) => c.json({ agents: await agentAvailability() }))

  // ── install a missing terminal-agent CLI ──────────────────────────────────────────────────
  // Runs that harness's own registered install command (cli-launch.ts's SUPPORTED). The client
  // chooses only WHICH known agent id — never the command itself — so there is no path from a
  // request body to an arbitrary shell command.
  app.post('/api/v1/code/agents/:id/install', async (c) => {
    // ── Require a NON-SIMPLE request (hostile-review finding) ────────────────────────────────
    // Hono's `cors()` only SETS response headers; for a non-OPTIONS request it calls next()
    // unconditionally, and auth.ts's loopback carve-out lets any request from the user's own
    // machine through. A `fetch(url,{method:'POST'})` with no body sets no Content-Type, making it
    // a CORS-SIMPLE request — no preflight — so any website the user happened to be visiting could
    // fire `npm install -g <pkg>` (and its postinstall scripts) with no interaction. Requiring a
    // JSON content-type forces a preflight, which then fails: /api answers no other origin's
    // preflight outside /api/v1/sysinfo (server.ts).
    if (!(c.req.header('content-type') ?? '').toLowerCase().includes('application/json')) {
      return err(c, 400, 'unsupported_media_type', 'This endpoint requires Content-Type: application/json.')
    }
    const id = c.req.param('id')
    const result = await installAgent(id)
    if (!result.ok) return err(c, 400, 'install_failed', result.message)
    return c.json({ ok: true }, 200)
  })

  app.get('/api/v1/code/stats', (c) => {
    const q = c.req.query('range')
    const range = q === '30d' || q === '7d' ? q : 'all'
    return c.json(db.codeStats(range))
  })

  // ── list sessions (sidebar) ───────────────────────────────────────────────────
  // ?filter=active|archived|all — default 'active' (archived sessions hidden unless asked
  // for), mirrors the founder-requested All/Active/Archived sidebar filter.
  app.get('/api/v1/code/sessions', (c) => {
    const filter = (c.req.query('filter') ?? 'active') as 'active' | 'archived' | 'all'
    // Only code-kind runs — a run maps to a code conversation. Filter by the conv kind.
    const agentRuns = db.listAgentRuns().filter((r) => {
      const conv = db.getConversation(r.convId)
      if (conv?.kind !== 'code') return false
      if (filter === 'active') return !r.archivedAt
      if (filter === 'archived') return !!r.archivedAt
      return true
    })
    const rows = agentRuns.map((r) => {
      const row = toSidebarRow(r, cachedShellLabel)
      row.mode = db.getConversation(r.convId)?.agentMode
      // Sidebar's own liveness signal (ADR-256) — same authoritative check the detail route
      // uses below, so a background session (tab not open) still shows as running.
      row.running = runs.isActive(r.id)
      return row
    })
    return c.json({ sessions: rows })
  })

  // ── one session (for re-opening) ──────────────────────────────────────────────
  app.get('/api/v1/code/sessions/:id', (c) => {
    const run = db.getAgentRun(c.req.param('id'))
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    const conv = db.getConversation(run.convId, true)
    if (!conv) return err(c, 404, 'not_found', 'Session conversation not found.')
    return c.json({
      session: { ...toSidebarRow(run, cachedShellLabel), mode: conv.agentMode },
      conversation: conv,
      doc: db.getRunDoc(run.id),
      // Whether a run is live in THIS daemon right now (not merely the persisted status, which
      // can be a stale 'running' from a crashed process — reconcileOnStartup fixes those, but
      // this is the authoritative signal the frontend uses to decide whether to reconnect).
      running: runs.isActive(run.id),
      // A manual /compact still running (see `compacting` above), so a reopened page shows it
      // and holds the composer back until it settles.
      compacting: compacting.has(run.id),
      // Tasks waiting behind the active turn — the server-side message queue, so its chips
      // survive a page reload / reconnect.
      queued: runs.queued(run.id),
      // The active turn's current step checklist (ADR-255), so a reopened session shows live
      // progress immediately without waiting for the next update_todos frame. [] when none.
      todos: runs.todos(run.id),
      // Whether an AGENTS.md is actually loaded for this session (ADR-262's loaded-resources
      // header) — project (<repoRoot>/AGENTS.md) and/or global (~/.turbollm/agents.md). Computed
      // with the SAME lookup persona.ts injects into the prompt, so "shown as loaded" == "actually
      // fed to the model". Both false when the session has no repoRoot.
      hasAgentsMd: run.repoRoot
        ? agentsMdPresence(
          // The worktree when there is one — that is the tree the model's prompt is built from,
          // so "shown as loaded" must be resolved against the same directory persona.ts reads.
          agentCwd(run),
          d.store.dir(),
          d.store.snapshot().code.agentsMdProjectCandidates,
          d.store.snapshot().code.agentsMdGlobalCandidates,
        )
        : { project: false, global: false },
    })
  })

  // ── export (Phase 3, ADR-251) ─────────────────────────────────────────────────
  // GET /api/v1/code/sessions/:id/export?format=markdown — Markdown-only for this pass (HTML is
  // a spec-15-§5 fast-follow; session-export.ts's serializer is written so that fast-follow can
  // reuse this same Markdown through the app's existing renderer instead of a second serializer).
  // Deliberately NOT blocked on an active run (unlike /compact, /archive, /delete above) —
  // exporting mid-generation is safe: this only reads what's already persisted in
  // `conv.messages`, so an in-flight turn's not-yet-saved content is naturally just absent from
  // the export rather than an error case to guard against.
  app.get('/api/v1/code/sessions/:id/export', (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    const conv = db.getConversation(run.convId, true)
    if (!conv) return err(c, 404, 'not_found', 'Session conversation not found.')
    const format = c.req.query('format') === 'html' ? 'html' : 'markdown'
    if (format === 'html') return err(c, 400, 'unsupported_format', 'HTML export is not available yet — use format=markdown.')

    const md = serializeCodeSessionMarkdown(run, conv)
    const filename = codeSessionExportFilename(run.title, run.createdAt, 'md')
    c.header('Content-Disposition', `attachment; filename="${filename}"`)
    c.header('Content-Type', 'text/markdown; charset=utf-8')
    return c.body(md)
  })

  // ── change mode (auto/plan/ask) — live for the ask-approval gate ──────────────
  // A narrow, single-purpose update — kept separate from chat-routes.ts's generic
  // conversation PATCH for the same reason that route's own /folder split exists
  // (see its comment): a growing catch-all body vs. one clear-purpose route.
  // Writing the column here is the whole change: the /messages handler reads
  // `conv.agentMode` fresh to pick a run's START mode, AND runCodeSession's
  // tool_call hook re-reads it fresh on every tool call, so an auto↔ask switch
  // takes effect LIVE within a run already in flight (the founder wanted mode
  // "always switchable"). One structural exception: plan mode's toolset is baked
  // at session creation (mutating tools aren't registered), so switching TO/FROM
  // plan only takes effect on the NEXT run — see code-session.ts's tool_call hook.
  app.patch('/api/v1/code/sessions/:id/mode', async (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    const b = await body<{ mode?: string }>(c)
    const mode = (b.mode ?? '') as CodeMode
    if (!VALID_MODES.has(mode)) return err(c, 400, 'invalid_input', 'mode must be one of: auto, plan, ask.')
    db.setConversationMode(run.convId, mode)
    return c.json({ ok: true, mode })
  })

  // ── thinking budget (terminal-agent sessions only, ADR-284) ────────────────────
  // For a 'turbollm' session, thinking budget is a per-turn argument the composer sends with
  // each message (CodeSessionScreen.tsx's startCodeRun call) — nothing to PATCH server-side.
  // A terminal-agent session (pi/claude/opencode) has no such turn: the CLI drives its own
  // requests directly against the gateway, so the composer's ThinkingBudgetSlider (rendered by
  // TerminalToolbar.tsx) instead sets a LIVE override here that gateway.ts injects into every
  // subsequent request for this session (session-auth.ts) — takes effect immediately, no CLI
  // restart. -1/omitted = unlimited (no override forced), 0 = off, N>0 = a real token cap.
  app.patch('/api/v1/code/sessions/:id/thinking-budget', async (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    const b = await body<{ tokens?: number }>(c)
    const tokens = typeof b.tokens === 'number' && Number.isFinite(b.tokens) ? Math.floor(b.tokens) : -1
    // -1 (unlimited) is stored as "no override" — sessionAuth's getThinkingBudgetForToken
    // returning null already means "don't touch what the CLI sent", the exact same behavior.
    sessionAuth.setThinkingBudget(run.id, tokens === -1 ? null : tokens)
    return c.json({ ok: true, tokens })
  })

  // ── reasoning effort (terminal-agent sessions only) ─────────────────────────────
  // Same live-override mechanism as /thinking-budget above, for Qwen3.8's independent
  // reasoning_effort control (see ReasoningEffortSelect.tsx / session-auth.ts). Absent or
  // unrecognized clears the override (parseReasoningEffort never lets an invalid string reach
  // sessionAuth, since gateway.ts injects this verbatim into chat_template_kwargs).
  app.patch('/api/v1/code/sessions/:id/reasoning-effort', async (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    const b = await body<{ effort?: string }>(c)
    const effort = parseReasoningEffort(b.effort) ?? null
    sessionAuth.setReasoningEffort(run.id, effort)
    return c.json({ ok: true, effort })
  })

  // ── last gateway usage (terminal-agent sessions only, ADR-284) ──────────────────
  // TerminalToolbar.tsx polls this for the same prompt/gen-token + t/s readout the chat
  // composer's footer already shows from lastRealStats — a terminal-agent session has no
  // per-turn message stats of its own (the CLI drives its own requests), so this reads the
  // api_usage rows the gateway attributed to this session instead (gateway.ts, session-auth.ts):
  // `ctxUsed` from the largest, `promptTokens`/`genTokens`/`*Tps` from the most recent — see
  // getLastApiUsageForSession's doc comment for why those are two different rows. `usage: null`
  // (not an error) whenever the session hasn't made a gateway request yet — a perfectly normal,
  // common state right after opening the terminal.
  app.get('/api/v1/code/sessions/:id/last-usage', (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    return c.json({ usage: db.getLastApiUsageForSession(run.id) })
  })

  // ── rename ─────────────────────────────────────────────────────────────────
  // A sibling of the /mode route above, not a merge into it — same one-clear-purpose
  // rationale (see that route's comment): title and mode are unrelated concerns that
  // happen to both live on agent_runs, and a session's title is unrelated to what a
  // NEXT run does, so it doesn't belong folded into a route whose whole contract is
  // "affects the next run's behavior". Mirrors chat's conversation-rename UX exactly.
  app.patch('/api/v1/code/sessions/:id/title', async (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    const b = await body<{ title?: unknown }>(c)
    const title = cleanSessionTitle(b.title)
    if (!title) return err(c, 400, 'invalid_input', 'title is required.')
    // A name the user typed is theirs, exactly as one given at creation: without the flag, renaming
    // before the first successful turn finished gets the new name replaced by the auto-generated one.
    db.updateAgentRun(id, { title, titleAutoSynced: true })
    return c.json({ ok: true, title })
  })

  // ── archive / unarchive ────────────────────────────────────────────────────
  // A session stays fully intact when archived (repo/messages/everything) — this only sets
  // archived_at, which the sidebar list (GET /sessions?filter=) uses to hide it by default.
  // Reuses the SAME agent_runs.archived_at column the older Hitman/background-agent layer
  // added — this is a genuinely separate concern (a Code session isn't a Hitman contract),
  // but the column's semantics ("hidden from the default list, not deleted") line up exactly,
  // so a second column would just be the same bit duplicated.
  app.post('/api/v1/code/sessions/:id/archive', async (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    const b = await body<{ archived?: boolean }>(c)
    const archived = b.archived !== false
    // Only ARCHIVING is blocked while a run is active — same hazard as delete (hiding a
    // still-executing session from the default 'Active' filter makes it easy to lose track
    // of, even though the run itself isn't harmed). Unarchiving is always harmless, so it's
    // never blocked.
    if (archived && runs.isActive(id)) return err(c, 409, 'run_active', 'Stop the current run before archiving this session.')
    db.setAgentRunArchived(id, archived)
    // An archived session's background jobs end (SIGTERM, then the group kill after 3 s): it is closed, as a
    // deleted one is, and nothing would ever end them otherwise but TurboLLM's own stop. Likewise its language servers.
    if (archived) { disposeLspClientsForConv(run.convId); void releaseCodeSessionProcesses(id) }
    return c.json({ ok: true, archived })
  })

  // ── delete ─────────────────────────────────────────────────────────────────
  // Permanent — messages, the working doc, and the agent_run + conversation rows are all
  // gone (db.deleteCodeSession). Blocked while a run is active so a live turn never deletes
  // out from under itself; the client is expected to stop the run first (or the user retries).
  const deleteSession = (id: string) => deleteCodeSessionWithCleanup(db, runs, id, removeWorktree)
  // The retention sweep (chat/retention.ts) deletes a pruned Code routine run's session through this same
  // cleanup, keeping one whose worktree holds uncommitted work. Handed over here because this module is loaded
  // lazily, and never on Android.
  d.deleteCodeSession = (id) => deleteCodeSessionWithCleanup(db, runs, id, removeWorktree, { keepWhenWorktreeStays: true })
  app.delete('/api/v1/code/sessions/:id', async (c) => {
    const result = await deleteSession(c.req.param('id'))
    if (!result.deleted) {
      return result.reason === 'not_found'
        ? err(c, 404, 'not_found', 'Session not found.')
        : err(c, 409, 'run_active', 'Stop the current run before deleting this session.')
    }
    return c.json(result.worktreeNote ? { ok: true, worktreeNote: result.worktreeNote } : { ok: true })
  })

  // ── manual /compact ────────────────────────────────────────────────────────
  // Summarizes history-so-far into one summary (code-session.ts's compactCodeSession) so future
  // turns replay the summary instead of every raw message. Blocked while a run is active — it's
  // a separate, tool-less pi session so it wouldn't corrupt anything, but compacting history
  // out from under a turn that's mid-flight against the OLD history is confusing UX regardless.
  //
  // ALSO blocked while the session is /clear'd (found by review, not by hand): resolveEffectiveHistory
  // restricts a cleared session to only the post-clear messages, so compacting here would summarize
  // ONLY those and persist a new compactionUpToMessageId past the clear point — a later /resume
  // would then fall through to that (partial) compaction instead of the full raw history, silently
  // and permanently losing everything before the clear despite /resume's "restores exactly as it
  // was" contract. Requiring /resume before /compact keeps that contract airtight: compaction only
  // ever sees full history, and resume only ever undoes a clear, never a compaction that happened
  // to run while cleared.
  app.post('/api/v1/code/sessions/:id/compact', async (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    if (!run.repoRoot) return err(c, 400, 'invalid_input', 'Session has no repo root.')
    if (runs.isActive(id)) return err(c, 409, 'run_active', 'Stop or wait for the current run before compacting.')
    if (run.clearedUpToMessageId) return err(c, 409, 'session_cleared', 'Resume this session before compacting — compacting a cleared session would lose the hidden history.')
    const b = await body<{ instructions?: string; model?: string }>(c)
    const notString = nonStringField(b, ['instructions', 'model'])
    if (notString) return err(c, 400, 'invalid_input', `${notString} must be a string.`)
    // Same Turbo Link branch as the turn route: a session whose history was generated on a
    // linked machine is compacted BY that machine, so this machine's engine state is not what
    // decides whether compaction can run.
    const requestedModel = (b.model ?? '').trim() || undefined
    const remoteRoute = requestedModel ? d.modelRouter.resolveRemoteTarget(requestedModel) : undefined
    if (remoteRoute && 'status' in remoteRoute) return err(c, 503, 'remote_unavailable', remoteRoute.message)
    const noModel = remoteRoute ? null : await localModelRefusal(c, d)
    if (noModel) return noModel
    // Checked and claimed with no await in between, so two /compact calls racing past the body
    // read above cannot both start one. A turn is asked about again here: the check at the top ran
    // before that read, and a turn sent during it was taken (nothing was claimed yet), so this
    // compaction would have run beside it.
    if (compacting.has(id)) return compactionInProgress(c)
    if (runs.isActive(id)) return err(c, 409, 'run_active', 'Stop or wait for the current run before compacting.')
    compacting.add(id)
    // A local compaction's summary call goes straight to this machine's engine (code-upstream.ts), and nothing else
    // held the engine's generation count meanwhile, as a turn does: the idle watchdog could unload the model under it,
    // and GET /api/v1/activity's engineGenerating (which the Android app reads as busy) said idle. A Turbo Link one
    // runs on the linked machine.
    const local = !remoteRoute
    if (local) d.manager.generationStart()
    try {
      const result = await compactCodeSession({
        d, convId: run.convId, sessionId: id, repoRoot: agentCwd(run),
        customInstructions: b.instructions?.trim() || undefined,
        model: requestedModel,
      })
      return c.json({ ok: true, ...result })
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (message === 'nothing_to_compact') return err(c, 400, 'nothing_to_compact', 'Nothing to compact yet — history is already short enough.')
      if (message === 'session_cleared') return err(c, 409, 'session_cleared', 'Resume this session before compacting — compacting a cleared session would lose the hidden history.')
      return err(c, 500, 'compact_failed', message)
    } finally {
      compacting.delete(id)
      if (local) d.manager.generationEnd()
    }
  })

  // ── /clear + /resume ───────────────────────────────────────────────────────
  // /clear hides the conversation so far (a blank slate for the model AND the transcript UI)
  // WITHOUT touching the session's repo/worktree/branch or deleting anything — it DEACTIVATES
  // (is_active=0) every message up to and including the current last one (v34/ADR-261, the SAME
  // mechanism /revert uses), so getMessages()/getConversation() drop them from every consumer at
  // the source (the model's replay via resolveEffectiveHistory, session export, and the transcript
  // alike); clearedUpToMessageId records the cut so /resume knows the range. /resume REACTIVATES
  // (is_active=1) that same prefix and nulls the marker — the messages were never deleted, so it
  // restores the conversation exactly as it was. Both blocked while a run is active, same rationale
  // as /compact: clearing/resuming out from under a turn mid-flight against the OLD history frame
  // is confusing regardless of whether it would technically corrupt anything. ALSO blocked while
  // reverted (v33) — /clear and revert are two independent resumable hidden-states; stacking them
  // on one session would leave /resume ambiguous about which one it's undoing.
  app.post('/api/v1/code/sessions/:id/clear', (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    if (runs.isActive(id)) return err(c, 409, 'run_active', 'Stop or wait for the current run before clearing.')
    if (compacting.has(id)) return compactionInProgress(c)
    if (run.revertedFromMessageId) return err(c, 409, 'session_reverted', 'Resume this session before clearing — it currently has a reverted message pending.')
    const conv = db.getConversation(run.convId, true)
    const lastMsg = (conv?.messages ?? []).at(-1)
    if (!lastMsg) return err(c, 400, 'nothing_to_clear', 'Nothing to clear yet.')
    if (run.clearedUpToMessageId === lastMsg.id) return err(c, 400, 'nothing_to_clear', 'Already cleared up to the latest message.')
    // Real deactivation (v34, ADR-261): is_active=0 on the whole prefix up to AND including the
    // current last message — the SAME mechanism /revert uses — so cleared history disappears from
    // getMessages()/getConversation() at the source (session export, the model's own replay via
    // resolveEffectiveHistory, and the transcript), not just a client-side display slice that left
    // the rows is_active=1 (the export-leak bug this fixes). clearedUpToMessageId still records the
    // cut so /resume knows the exact range to reactivate.
    db.deactivateMessagesUpTo(run.convId, lastMsg.id)
    db.setClearedUpToMessageId(id, lastMsg.id)
    return c.json({ ok: true, clearedUpToMessageId: lastMsg.id })
  })

  app.post('/api/v1/code/sessions/:id/resume', (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    if (runs.isActive(id)) return err(c, 409, 'run_active', 'Stop or wait for the current run before resuming.')
    if (compacting.has(id)) return compactionInProgress(c)
    // Undoes whichever of the two independent resumable hidden-states is active (v33) — they're
    // mutually exclusive (see /clear and /revert's own guards), so at most one is ever set.
    if (run.revertedFromMessageId) {
      db.reactivateMessagesFrom(run.convId, run.revertedFromMessageId)
      db.setRevertedFromMessageId(id, null)
      return c.json({ ok: true })
    }
    if (!run.clearedUpToMessageId) return err(c, 400, 'not_cleared', 'This session has not been cleared.')
    // Real reactivation (v34) — is_active=1 on the same prefix /clear deactivated, the mirror of the
    // /revert branch above. A turn added AFTER the clear has a higher seq than the cut, so it's
    // untouched; only the originally-cleared history comes back.
    db.reactivateMessagesUpTo(run.convId, run.clearedUpToMessageId)
    db.setClearedUpToMessageId(id, null)
    return c.json({ ok: true })
  })

  // ── revert to a user message ──────────────────────────────────────────────────
  // Rewinds the transcript to just before `messageId` by DEACTIVATING (is_active=0) it and every
  // message after it — ConversationStore.deactivateMessagesFrom, the same mechanism Chat's own
  // branching already relies on (getMessages() filters is_active=1 unconditionally, so a
  // deactivated message disappears from every consumer — transcript, resolveEffectiveHistory,
  // revertFileEdits below — with no separate cut-logic needed anywhere). Nothing is deleted;
  // /resume reactivates the same range. Returns messageId's original text so the caller can
  // refill the composer with it.
  //
  // Corrected 2026-07-17 (same day, live-tested against a real 40-message session): a first pass
  // reused clearedUpToMessageId (the /clear + /resume cursor) instead. That mechanism can only
  // express "hide everything BEFORE a point, show everything after" — backwards from what revert
  // needs (discard the reverted message and everything AFTER it, keep everything before), and
  // structurally incapable of that for any message that isn't already at the very end: reverting
  // to the session's actual last user message left that message's own reply orphaned and visible
  // with nothing above it, and reverting to an EARLIER message (the revert affordance appears on
  // every user message, not just the last — CodeTranscript.tsx) would have hidden the wrong half
  // of history entirely. Real per-message deactivation fixes both, and generalizes correctly to
  // any revert target, not just the last message.
  //
  // Optionally (revertFiles) also reverse-applies every 'edit' tool call's stored patch for the
  // discarded messages, walking any touched file back to its pre-edit content — see revert.ts.
  // ALSO blocked while cleared (v33) — same mutual-exclusion rationale as /clear's own guard.
  // ── fork from a message (GitHub #323) ─────────────────────────────────────────
  // A new session on the same repo with this one's settings and its shown transcript up to and including
  // `messageId` (ConversationStore.forkConversation; the mode comes along with the conversation). The original is
  // never changed. A worktree session forks onto a NEW worktree branched from the original's branch, so the two
  // never edit one working tree: it starts from that branch's last commit, so changes the original has not
  // committed are not in the fork. Not while a run or a compaction is going: the transcript is still being written.
  // The fork may run in another shell (`shell`): that is how a session whose shell has gone carries on (BQ-2).
  app.post('/api/v1/code/sessions/:id/fork', async (c) => {
    const id = c.req.param('id')
    const b = await body<Partial<ForkCodeSessionRequest>>(c)
    const notString = nonStringField(b, ['messageId', 'shell'])
    if (notString) return err(c, 400, 'invalid_input', `${notString} must be a string.`)
    const messageId = (b.messageId ?? '').trim()
    if (!messageId) return err(c, 400, 'invalid_input', 'messageId is required.')

    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    // A terminal agent (Claude Code, opencode, the pi CLI) keeps its own history: it would never see the copied
    // transcript, so its fork would look like the original and act like a new session.
    if ((run.codeAgent ?? 'turbollm') !== 'turbollm') return err(c, 400, 'invalid_input', 'Only a session the built-in agent runs can be forked.')
    if (runs.isActive(id)) return err(c, 409, 'run_active', 'Stop or wait for the current run before forking.')
    if (compacting.has(id)) return compactionInProgress(c)
    // Before any worktree is made: a bad id must not create (and remove) a real worktree and branch.
    const from = db.getMessage(messageId)
    if (!from || from.convId !== run.convId || !from.isActive) return err(c, 404, 'not_found', 'That message is not in this session.')
    // Before any worktree too: a refused shell leaves no worktree or branch behind.
    const shell = await chooseForkShell(c, d, b.shell, run.shell)
    if (!shell.ok) return err(c, shell.status, shell.code, shell.message)

    let worktreePath: string | undefined
    let worktreeBranch: string | undefined
    if (run.worktreePath && run.worktreeBranch && run.repoRoot) {
      const created = await createSessionWorktree({ repoRoot: run.repoRoot, branch: `${run.worktreeBranch}-fork`, base: run.worktreeBranch })
      if (!created.ok) return err(c, 400, created.code, created.message)
      worktreePath = created.path
      worktreeBranch = created.branch
    }

    // Whatever fails from here takes the new worktree and the copied conversation with it: nothing half-made stays.
    let forkedConvId: string | undefined
    let done = false
    try {
      const forked = db.forkConversation(run.convId, messageId)
      if (!forked.ok) return err(c, 404, 'not_found', forked.reason === 'conversation_not_found' ? 'Session conversation not found.' : 'That message is not in this session.')
      forkedConvId = forked.conversation.id
      const fork = db.createAgentRun({
        convId: forked.conversation.id,
        title: forkTitle(run.title),
        allowedTools: run.allowedTools,
        agentId: run.agentId,
        repoRoot: run.repoRoot,
        repoBranch: run.repoBranch,
        useWorktree: worktreePath ? true : run.useWorktree,
        worktreeBranch: worktreeBranch ?? run.worktreeBranch,
        worktreeBase: worktreePath ? run.worktreeBranch : run.worktreeBase,
        worktreePath,
        codeAgent: run.codeAgent,
        shell: shell.ref,
      })
      // A Code session's compaction lives on its run (resolveEffectiveHistory reads it there), not the conversation:
      // carry it over when its cut is among the copied messages, pointed at the copy. Not past a /clear, which
      // replays nothing before it and so leaves the cut nothing to stand for.
      const cut = run.compactionUpToMessageId ? forked.copiedIds.get(run.compactionUpToMessageId) : undefined
      if (cut && run.compactionSummary && !run.clearedUpToMessageId) {
        db.updateAgentRun(fork.id, { compactionSummary: run.compactionSummary, compactionUpToMessageId: cut, compactionTokensBefore: run.compactionTokensBefore })
      }
      done = true
      return c.json({ sessionId: fork.id, convId: forked.conversation.id }, 201)
    } finally {
      if (!done) {
        if (forkedConvId) db.deleteConversation(forkedConvId)
        // The branch too: unlike a deleted session's, a fork that never came to be has no work on it.
        if (worktreePath && run.repoRoot) {
          const removed = await removeWorktree(run.repoRoot, worktreePath)
          if (removed.ok && worktreeBranch) await runGit(run.repoRoot, ['branch', '-D', worktreeBranch])
        }
      }
    }
  })

  app.post('/api/v1/code/sessions/:id/revert', async (c) => {
    const id = c.req.param('id')
    const b = await body<{ messageId?: string; revertFiles?: boolean }>(c)
    if (nonStringField(b, ['messageId'])) return err(c, 400, 'invalid_input', 'messageId must be a string.')
    const messageId = (b.messageId ?? '').trim()
    if (!messageId) return err(c, 400, 'invalid_input', 'messageId is required.')

    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    if (!run.repoRoot) return err(c, 400, 'invalid_input', 'Session has no repo root.')
    if (runs.isActive(id)) return err(c, 409, 'run_active', 'Stop or wait for the current run before reverting.')
    // Same reason as during a run: a revert now would hide messages the compaction is summarizing,
    // and its cut (stored when it settles) would then point at a hidden message, so the next turn
    // would get the summary of the reverted steps back alongside every message still shown.
    if (compacting.has(id)) return compactionInProgress(c)
    if (run.clearedUpToMessageId) return err(c, 409, 'session_cleared', 'Resume this session before reverting — it currently has cleared messages pending.')
    // A second revert while one is already pending SUPERSEDES it rather than 409ing (founder
    // feedback, 2026-07-24 — the earlier hard stop cost real friction on "revert, try again,
    // doesn't work, revert further back", a common iterative-debugging pattern). Safe by
    // construction, not just by convention: the revert affordance only ever renders on a message
    // getMessages() actually returned, which filters is_active=1 — so any messageId this handler
    // receives is necessarily STILL ACTIVE, which by definition means it sits BEFORE the current
    // revertedFromMessageId cut (that cut and everything after it is already is_active=0 and thus
    // unreachable through the normal UI). "Revert again" can therefore only ever mean "revert
    // further back," never forward into already-hidden history — deactivateMessagesFrom below is
    // idempotent-safe to call again with an earlier cutoff.
    // /compact and /clear keep their own hard stop while reverted (line 381 above, and the
    // clearedUpToMessageId guard above) — losing hidden history to a compaction/clear is a bigger,
    // less-reversible deal than superseding one revert cursor with another.
    const conv = db.getConversation(run.convId, true)
    if (!conv) return err(c, 404, 'not_found', 'Session conversation not found.')

    const messages = conv.messages ?? []
    const cut = resolveRevertCut(messages, messageId)
    if (!cut.ok) {
      if (cut.error === 'not_found') return err(c, 404, 'not_found', 'Message not found.')
      if (cut.error === 'not_a_user_message') return err(c, 400, 'invalid_input', 'Can only revert to a user message.')
      return err(c, 400, 'invalid_input', 'This is the first message in the session — nothing before it to revert to.')
    }

    let revertedFiles: string[] = []
    let failedFiles: string[] = []
    if (b.revertFiles) {
      // NOT messages.slice(idx) — `messages` came from getConversation's is_active=1 filter, so
      // it silently EXCLUDES any range a PRIOR revert already deactivated. Superseding a prior
      // chat-only revert (revertFiles=false) with a further-back one that DOES ask for file
      // reverts must still reach that earlier range's edit patches, or files it touched are
      // silently left edited on disk while the success toast below claims otherwise (found in
      // Opus PR review, pre-release gate for v1.9.0). getMessagesFromIncludingInactive walks the
      // real seq-ordered row range regardless of is_active — the same range deactivateMessagesFrom
      // itself operates on below.
      const rangeMessages = db.getMessagesFromIncludingInactive(run.convId, messageId)
      // Stores the edits it undid flagged `reverted`, so a later revert reaching them skips them.
      const result = revertFileEdits(rangeMessages, agentCwd(run), (msgId, toolCalls) => { db.updateMessage(msgId, { toolCalls }) })
      revertedFiles = result.reverted
      failedFiles = result.failed
    }

    db.deactivateMessagesFrom(run.convId, messageId)
    db.setRevertedFromMessageId(id, messageId)
    return c.json({ ok: true, revertedFromMessageId: messageId, revertText: cut.revertText, revertedFiles, failedFiles })
  })

  // ── git status / commit / push / PR-link (Phase 3, ADR-259) ───────────────────────────────
  // Real `git` subprocess calls in the session's own repoRoot — see git-actions.ts's own header
  // for the full scope note (commit+push only, no gh/GitHub-API call, push never forces).
  //
  // /git/status is read-only against the filesystem, so — unlike commit/push below — it does NOT
  // gate on runs.isActive(id): a live agent turn's own bash/edit tool calls are already reading
  // and writing that same working tree concurrently, and a `git status` racing with them is no
  // different from a human running one in a second terminal (same as a plain read, not a
  // conflicting mutation). Deliberately NOT gated on clearedUpToMessageId/revertedFromMessageId
  // either — those are conversation-history hidden-states, an orthogonal concern from the actual
  // git working tree.
  app.get('/api/v1/code/sessions/:id/git/status', async (c) => {
    const run = db.getAgentRun(c.req.param('id'))
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    if (!run.repoRoot) return err(c, 400, 'invalid_input', 'Session has no repo root.')
    const status = await getGitStatus(agentCwd(run))
    return c.json({ ok: true, status })
  })

  // Commit and push DO gate on runs.isActive(id) — same discipline as /compact, /clear, /revert
  // above: a live turn's own edit/write tool calls mutate this exact working tree, so staging or
  // committing concurrently risks capturing a file mid-write. (The pi tool-call approval gate,
  // waitForToolApproval/resolveToolApproval, is a different mechanism for a different shape of
  // action — it exists to gate the MODEL interrupting a live turn to ask permission for a tool
  // call; these are plain user-triggered REST actions with no live turn or toolCallId involved at
  // all, so the run_active 409 below — the same guard every other repo-mutating Code route already
  // uses — is the correct fit, not a bypass of the approval gate.)
  app.post('/api/v1/code/sessions/:id/git/commit', async (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    if (!run.repoRoot) return err(c, 400, 'invalid_input', 'Session has no repo root.')
    if (runs.isActive(id)) return err(c, 409, 'run_active', 'Stop or wait for the current run before committing.')
    const b = await body<{ message?: string; files?: string[] }>(c)
    if (nonStringField(b, ['message'])) return err(c, 400, 'invalid_input', 'message must be a string.')
    // Staged one by one: a string was staged character by character, a number threw (500).
    if (badContextFiles(b.files)) return err(c, 400, 'invalid_input', 'files must be an array of strings.')
    try {
      const result = await commitGitChanges(agentCwd(run), b.message ?? '', b.files)
      return c.json({ ok: true, ...result })
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Commit failed.'
      if (/commit message is required/i.test(message)) return err(c, 400, 'invalid_input', message)
      if (/not a git repository/i.test(message)) return err(c, 400, 'not_a_git_repo', message)
      if (/nothing to commit|nothing staged/i.test(message)) return err(c, 400, 'nothing_to_commit', message)
      if (/outside the repo/i.test(message)) return err(c, 400, 'invalid_input', message)
      if (/outside this folder are already staged/i.test(message)) return err(c, 409, 'staged_outside_folder', message)
      return err(c, 500, 'git_commit_failed', message)
    }
  })

  app.post('/api/v1/code/sessions/:id/git/push', async (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    if (!run.repoRoot) return err(c, 400, 'invalid_input', 'Session has no repo root.')
    if (runs.isActive(id)) return err(c, 409, 'run_active', 'Stop or wait for the current run before pushing.')
    const result = await pushGitBranch(agentCwd(run))
    if (!result.ok) {
      const status = result.reason === 'diverged' ? 409 : 400
      return err(c, status, result.reason, result.message)
    }
    const compareUrl = await getGithubCompareUrl(agentCwd(run), result.branch)
    return c.json({ ok: true, remote: result.remote, branch: result.branch, compareUrl })
  })

  // Standalone lookup (independent of push) — lets the UI offer "Create PR" for a branch that
  // was already pushed by a previous session/turn, without pushing again.
  app.get('/api/v1/code/sessions/:id/git/compare-url', async (c) => {
    const run = db.getAgentRun(c.req.param('id'))
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    if (!run.repoRoot) return err(c, 400, 'invalid_input', 'Session has no repo root.')
    const status = await getGitStatus(agentCwd(run))
    if (!status.isRepo || status.detached || !status.branch) return c.json({ ok: true, compareUrl: null })
    const compareUrl = await getGithubCompareUrl(agentCwd(run), status.branch)
    return c.json({ ok: true, compareUrl })
  })

  // `!command` / `!!command` shell escape (ADR-258) — the USER runs a shell command in the session
  // repoRoot (via the same robust-bash wrapper the agent's own bash tool uses). Gated on
  // runs.isActive, same discipline as commit/push/compact/revert: a user command can mutate the
  // working tree, and `feedToModel` additionally writes a conversation message that a live turn's
  // history is mid-use of. `feedToModel` (the `!` variant) persists the command + its output as a
  // user message so the model sees it as context on the next turn (seedPriorHistory replays a user
  // message's content verbatim); `!!` passes false — the output is returned for a transcript-only
  // peek and nothing is persisted.
  app.post('/api/v1/code/sessions/:id/exec', async (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    if (!run.repoRoot) return err(c, 400, 'invalid_input', 'Session has no repo root.')
    if (runs.isActive(id)) return err(c, 409, 'run_active', 'Stop or wait for the current run before running a command.')
    const b = await body<{ command?: string; feedToModel?: boolean }>(c)
    if (nonStringField(b, ['command'])) return err(c, 400, 'invalid_input', 'command must be a string.')
    const command = (b.command ?? '').trim()
    if (!command) return err(c, 400, 'invalid_input', 'A command is required.')
    const feedToModel = b.feedToModel !== false // default true (the `!` variant); `!!` sends false

    // The session's own shell, as its agent's bash tool uses (ADR-491); a shell that has gone is refused, not swapped.
    const shell = await resolveSessionShell(d, run)
    if (!shell.ok) return err(c, shellRefusalStatus(shell.code, 409), shell.code, shell.message)

    let result: Awaited<ReturnType<typeof runShellCommand>>
    try {
      result = await runShellCommand(command, agentCwd(run), id, { launch: shell.spec })
    } catch (e) {
      return err(c, 500, 'exec_failed', e instanceof Error ? e.message : 'Command failed to run.')
    }

    let messageId: string | undefined
    if (feedToModel) {
      const msg = db.addMessage(run.convId, 'user', shellContextText(result), {
        toolCalls: [{
          id: `shell-${Date.now()}`,
          name: 'shell',
          args: { command, exitCode: result.exitCode, timedOut: result.timedOut },
          result: result.output,
        }],
      })
      messageId = msg.id
    }
    return c.json({
      ok: true,
      command,
      output: result.output,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      truncated: result.truncated,
      messageId,
    }, 200)
  })

  // ── stop the in-flight run (+ drop the queue) ─────────────────────────────────
  app.post('/api/v1/code/sessions/:id/stop', (c) => {
    const id = c.req.param('id')
    runs.stop(id)
    return c.json({ ok: true })
  })

  // ── "Send now" on a queued follow-up: stop the active turn, promote this one to run next ──
  // Unlike /stop, this does NOT drop the rest of the queue — see CodeRunManager.sendNow's own
  // comment for why a naive stop-then-requeue can't do this atomically with 2+ queued turns.
  app.post('/api/v1/code/sessions/:id/queue/:userMsgId/send-now', (c) => {
    const id = c.req.param('id')
    const userMsgId = c.req.param('userMsgId')
    const ok = runs.sendNow(id, userMsgId)
    return c.json({ ok })
  })

  // ── start / queue a turn (daemon-owned; returns JSON, NOT a stream) ────────────
  // This ONLY starts (or queues) the run in CodeRunManager and returns immediately. The event
  // stream is fetched separately via GET /stream, so the run's lifetime is decoupled from any
  // one HTTP request — closing the tab or dropping the POST connection never aborts it.
  //
  // If a run is already active for the session, the new turn is QUEUED server-side (no 409):
  // that is how a follow-up submitted mid-run survives a disconnect and still fires in order.
  app.post('/api/v1/code/sessions/:id/messages', async (c) => {
    const id = c.req.param('id')
    const b = await body<{ content?: string; promptOverride?: string; contextFiles?: string[]; thinkingBudget?: number; reasoningEffort?: string; kind?: string; model?: string }>(c)
    // How to deliver this message when a run is already active (Phase 1, ADR-246): 'steer'
    // redirects the CURRENTLY ACTIVE turn, 'followUp' queues a fresh turn behind it. Anything
    // else — including the field being omitted by the not-yet-updated frontend — defaults to
    // 'followUp', which is byte-for-byte today's behavior (zero change for existing callers).
    const kind: SteerKind = b.kind === 'steer' ? 'steer' : 'followUp'

    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')
    const conv = db.getConversation(run.convId, true)
    if (!conv) return err(c, 404, 'not_found', 'Session conversation not found.')
    if (!run.repoRoot) return err(c, 400, 'invalid_input', 'Session has no repo root.')
    // Before anything is stored: a turn queued now would run on the history the compaction is
    // about to replace, and its message would land past the cut it is computing.
    if (compacting.has(id)) return compactionInProgress(c)
    if (badContextFiles(b.contextFiles)) return err(c, 400, 'invalid_input', 'contextFiles must be an array of strings.')
    const notString = nonStringField(b, ['content', 'promptOverride', 'model'])
    if (notString) return err(c, 400, 'invalid_input', `${notString} must be a string.`)
    // Refused here, as `!command` is, rather than as the turn's stream error: the web opens its stream only after this
    // answers, and a turn that fails at once has ended by then, so the frame would reach nobody (QA F-1). A shell that
    // goes while a turn waits in the queue still fails that turn with the stream error, to a stream already open.
    // A steer into a live turn starts nothing: that turn keeps the launch spec it was built with (review 2 m3).
    const steersLiveTurn = kind === 'steer' && runs.isActive(id)
    if (!steersLiveTurn) {
      const shell = await resolveSessionShell(d, run)
      if (!shell.ok) return err(c, shellRefusalStatus(shell.code, 409), shell.code, shell.message)
    }

    // Fail fast with a clear message if there is nothing to run against right now. (A turn
    // that queues while a model is loaded but is then unloaded before it runs fails cleanly
    // inside the run instead — see code-run-manager.ts's turn executor.)
    //
    // Turbo Link (ADR-376): a turn pointed at a linked machine must NOT be judged by this
    // machine's engine — the whole point is a box with no GPU of its own driving one that has
    // it, where 'Load a model first' would refuse the only configuration the feature exists to
    // serve. `resolveRemoteTarget` is the router's own resolution (never an `includes('/')`
    // test), so a local key carrying its own slash still takes the local path below.
    const requestedModel = (b.model ?? '').trim() || undefined
    const remoteRoute = requestedModel ? d.modelRouter.resolveRemoteTarget(requestedModel) : undefined
    if (remoteRoute && 'status' in remoteRoute) return err(c, 503, 'remote_unavailable', remoteRoute.message)
    const noModel = remoteRoute ? null : await localModelRefusal(c, d)
    if (noModel) return noModel

    // The task for this turn: an explicit message body wins; otherwise the last user message
    // (the seeded task on the first run).
    const newContent = (b.content ?? '').trim()
    let userMsgId: string
    let task: string
    if (newContent) {
      userMsgId = db.addMessage(run.convId, 'user', newContent, { textAttachments: b.contextFiles }).id
      // promptOverride lets the CALLER separate "what's stored/shown" from "what's actually
      // prompted this turn" — the founder's own literal message must never be silently rewritten
      // (see CodeSessionScreen.tsx's skill-invocation picker, the one caller of this today), but
      // the model still needs an explicit nudge to invoke a picked skill. Future turns' history
      // replay always uses the STORED message (newContent), never the override, so past turns read
      // back as what the user actually said, not the synthetic nudge that steered that one turn.
      task = contextFilesBlock(b.contextFiles) + ((b.promptOverride ?? '').trim() || newContent)
    } else {
      const lastUser = (conv.messages ?? []).filter((m) => m.role === 'user').at(-1)
      if (!lastUser) return err(c, 400, 'no_task', 'No task to run.')
      userMsgId = lastUser.id
      task = contextFilesBlock(lastUser.textAttachments) + lastUser.content
    }

    // 'steer' tries to inject into the live turn (falling back to the queue if there's nothing to
    // steer); 'followUp' (the default) queues a fresh turn exactly as before. `steered` tells the
    // caller which happened — the frontend renders an injected message inline instead of as a
    // pending "Queued" chip.
    // agentCwd, NOT repoRoot. This is the site every ordinary turn goes through, and getting it
    // wrong is what made the first version of this feature worse than not having it: the agent
    // edited the user's real working tree while git status/commit/push pointed at the worktree, so
    // commits silently did nothing while the repo went dirty. (The site fixed first was /compact —
    // a different one.) Caught by the pre-release review gate, which is why worktrees were cut
    // from v1.9.6 rather than shipped half-wired.
    // ownsUserMsg: the row was stored just above for this message alone, so a Stop that drops the
    // turn from the queue deletes it too (CodeRunManager.stop). A re-run of the last user message
    // (no content) only points at a row that was already there, and that row is left alone; its
    // history stops at that row (rerun, see CodeRunManager.pump).
    const enqueueParams = { convId: run.convId, repoRoot: agentCwd(run), task, userMsgId, ownsUserMsg: Boolean(newContent), rerun: !newContent, thinkingBudget: b.thinkingBudget, reasoningEffort: parseReasoningEffort(b.reasoningEffort), model: requestedModel }
    if (kind === 'steer') {
      const { steered, queued } = await runs.steer(id, enqueueParams)
      return c.json({ ok: true, queued, steered, userMessageId: userMsgId }, 202)
    }
    const { queued } = runs.enqueue(id, enqueueParams)
    return c.json({ ok: true, queued, steered: false, userMessageId: userMsgId }, 202)
  })

  // ── (re)connect to a session's run stream (SSE) ───────────────────────────────
  // A GET the client opens on load (when a run is live) OR after POSTing a turn, and reopens
  // after any drop. `fromSeq` is the last event seq the client already saw; the manager replays
  // buffer.since(fromSeq) then live-tails. Disconnecting only closes this subscriber — the run
  // keeps executing server-side. When the session goes idle the stream ends and the client falls
  // back to the DB-persisted transcript (GET /sessions/:id).
  app.get('/api/v1/code/sessions/:id/stream', (c) => {
    const id = c.req.param('id')
    const run = db.getAgentRun(id)
    if (!run) return err(c, 404, 'not_found', 'Session not found.')

    const fromSeqRaw = Number.parseInt(c.req.query('fromSeq') ?? '', 10)
    const fromSeq = Number.isFinite(fromSeqRaw) && fromSeqRaw >= 0 ? fromSeqRaw : 0

    // holdOpen: the key that let it in can be revoked while the turn runs (see endStaleStreams).
    return streamSSE(c, holdOpen(c, async (stream) => {
      const sub = runs.subscribe(id, fromSeq)
      stream.onAbort(() => { sub.close() })

      // Synthesize a `meta` frame for the in-flight turn up front, so a reconnect whose real
      // meta has aged out of the ring buffer still learns the active assistant message id
      // (idempotent if the buffer replays the real one too).
      const meta = runs.activeMeta(id)
      if (meta) await stream.writeSSE({ event: 'meta', data: JSON.stringify(meta) })
      // Current server-side queue snapshot, so the client's "Queued" chips are correct on connect.
      await stream.writeSSE({ event: 'queue', data: JSON.stringify({ queued: runs.queued(id) }) })
      // Current step checklist snapshot (ADR-255), so a mid-turn (re)connect shows live progress up
      // front. Only when non-empty — no point emitting an empty checklist on every connect.
      const currentTodos = runs.todos(id)
      if (currentTodos.length > 0) await stream.writeSSE({ event: 'todos', data: JSON.stringify({ todos: currentTodos }) })

      for await (const ev of sub) {
        // The `id:` field carries the seq so the client can reconnect with ?fromSeq=<last id>.
        await stream.writeSSE({ id: String(ev.seq), event: ev.event, data: JSON.stringify(ev.data) })
      }
    }))
  })
}
