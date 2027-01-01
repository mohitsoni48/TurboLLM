// The Code API entry point: one registration per Code route group (code/routes/). It is its own tsup entry and is
// reached only through server.ts's dynamic import, so pi stays out of the main and Android bundles: nothing reachable
// from cli.js's static graph may import a module under code/routes/.
//
// A run belongs to the daemon (CodeRunManager), not to an HTTP request: POST /messages starts or queues a turn and
// answers at once, and GET /stream is a separate stream the client can close and reopen without stopping the run.
// Tool-call approvals reuse POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve.
import type { Hono } from 'hono'
import type { ConversationStore } from '../chat/db'
import type { CodeSessionDeletion, Deps } from '../deps'
import { CodeRunManager } from './code-run-manager'
import { disposeLspClientsForConv } from './code-session'
import type { CodeRouteContext } from './routes/code-route-support'
import { registerEnvironmentRoutes } from './routes/environment-routes'
import { registerGitCommandRoutes } from './routes/git-command-routes'
import { registerSessionHistoryRoutes } from './routes/session-history-routes'
import { registerSessionRoutes } from './routes/session-routes'
import { registerTurnRoutes } from './routes/turn-routes'
import { releaseSessionProcesses } from './shells/session-release'
import { removeSessionWorktree } from './worktree'

export { contextFilesBlock, resolveRevertCut, toSessionStatus } from './routes/session-view'

/** `codeRuns` is the shared run registry a caller already built (cli.ts, so routines and this UI see the same
 *  sessions), or one built here; it is reconciled once here, as this runs once per app. `seams` is for the route
 *  tests: what the delete route removes a session's worktree with. */
export function registerCodeRoutes(app: Hono, d: Deps, codeRuns?: CodeRunManager, seams: { removeSessionWorktree?: typeof removeSessionWorktree } = {}): void {
  const runs = codeRuns ?? new CodeRunManager(d)
  runs.reconcileOnStartup()
  const removeWorktree = seams.removeSessionWorktree ?? removeSessionWorktree
  const ctx: CodeRouteContext = { d, db: d.db, runs, compacting: new Set<string>(), removeWorktree, cachedShellLabel: (ref) => d.shells?.cachedLabel(ref) }
  // The retention sweep (chat/retention.ts) deletes a pruned routine run's session through the same cleanup, keeping
  // one whose worktree holds uncommitted work. Handed over here because this module is loaded lazily, never on Android.
  d.deleteCodeSession = (id) => deleteCodeSessionWithCleanup(d.db, runs, id, removeWorktree, { keepWhenWorktreeStays: true })
  registerSessionRoutes(app, ctx, (id) => deleteCodeSessionWithCleanup(d.db, runs, id, removeWorktree))
  registerEnvironmentRoutes(app, ctx)
  registerSessionHistoryRoutes(app, ctx)
  registerGitCommandRoutes(app, ctx)
  registerTurnRoutes(app, ctx)
}

/** What a Code session's agent left running in the background (its bash jobs, held in the session's scope by
 *  util/tether.ts, and what its WSL commands left in the distro) ends when the session is archived or deleted: the
 *  release a routine's session gets at the end of its run (session-release.ts). */
export function releaseCodeSessionProcesses(sessionId: string): Promise<void> {
  return releaseSessionProcesses(sessionId)
}

/** Permanently deletes a Code session with what it holds outside the database: its LSP clients, its agent's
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
  // The jobs end before the worktree is removed: one whose cwd is the worktree stops Windows removing the directory,
  // and on POSIX could keep writing into it, so `git worktree remove` refused for its untracked files.
  await releaseCodeSessionProcesses(id)
  // `git worktree remove` (without --force) refuses while the worktree has uncommitted changes, so unmerged work is
  // reported, never lost; committed work stays on its branch either way.
  let worktreeNote: string | undefined
  if (run.worktreePath && run.repoRoot) {
    const removed = await removeWorktree(run.repoRoot, run.worktreePath)
    if (!removed.ok) worktreeNote = removed.message
  }
  if (worktreeNote && keepWhenWorktreeStays) return { deleted: false, reason: 'worktree_kept', worktreeNote }
  // The rows go regardless (an undeletable session would strand the user); the note says what is still on disk.
  db.deleteCodeSession(id)
  return worktreeNote ? { deleted: true, worktreeNote } : { deleted: true }
}
