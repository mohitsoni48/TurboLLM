import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { PanelLeft, Pencil } from 'lucide-react'
import { Button } from '../../components/ui/button'
import type { ReasoningEffort } from '../../components/ReasoningEffortSelect'
import { parseStoredReasoningEffort } from '../../lib/reasoning-levels'
import { toast } from '../../components/ui/sonner'
import { getPersonalization } from '../../lib/personas'
import { useIsDesktop } from '../../lib/useIsDesktop'
import { cn, formatDiff } from '../../lib/utils'
import { ApiError, getSettings, track } from '../../lib/api'
import { useGitBranch, useModelActions, useModels, useShowAllEngineModels, useStatus } from '../../lib/queries'
import { useLinks, useRemoteModels } from '../../lib/link-queries'
import { findRemoteChoice, selectModel } from '../../lib/remote-models'
import { chatModelsForPicker } from '../../lib/model-kind'
import { useUiStore } from '../../stores/ui'
import { createCodeSession } from '../../lib/code-api'
import { useCodeStats } from '../../lib/code-queries'
import { useWorkspaceSidebarOpen } from '../../lib/workspace-sidebar'
import type { CodeAgent, CodeStatsRange, ShellOption } from '../../lib/code-types'
import { ConversationSidebar } from '../chat/ConversationSidebar'
import { readSavedSidebarWidth, SIDEBAR_MIN_W, sidebarMaxW, SidebarResizeHandle } from '../chat/SidebarResizeHandle'
import { FsBrowser } from '../engines/FsBrowser'
import { ModelDetailDialog } from '../models/ModelDetailDialog'
import { Skeleton } from '../../components/ui/skeleton'
import { CodeActivityHeatmap } from './CodeActivityHeatmap'
import { CodeComposer } from './CodeComposer'
import { CustomShellDialog } from './CustomShellDialog'
import { ShellPicker, useShellCatalog } from './ShellPicker'
import { AGENT_MODES, STARTER_TASKS } from './code-mock'

/** Recently-used repo folders (this browser only) — a plain path list so the composer's
 *  repo pill has quick options beyond "Browse…" without TurboLLM tracking a project
 *  registry server-side (there isn't one; the picker is just the local filesystem). */
const RECENT_REPOS_KEY = 'tllm.code.recentRepos'
const SESSION_NAME_MAX_LENGTH = 120
function readRecentRepos(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_REPOS_KEY)
    const arr = raw ? JSON.parse(raw) : []
    return Array.isArray(arr) ? arr.filter((p) => typeof p === 'string') : []
  } catch { return [] }
}
function pushRecentRepo(path: string): string[] {
  const next = [path, ...readRecentRepos().filter((p) => p !== path)].slice(0, 6)
  try { localStorage.setItem(RECENT_REPOS_KEY, JSON.stringify(next)) } catch { /* best-effort */ }
  return next
}

// ── Code launchpad (Workspace → Code) ────────────────────────────────────────
//
// The home view of Workspace's Code mode: a task composer pinned to the bottom
// of the viewport (mirrors ChatScreen's own composer mechanism — see the layout
// comments below), with the ambient coding-activity band (greeting, stats,
// session heatmap, recent sessions) scrolling above it. Shares the same
// resizable/collapsible ConversationSidebar column as ChatScreen — the sidebar
// shows this mode's history (code sessions) instead of chat's, based on the
// active route (see ConversationSidebar.tsx's `isCodeMode`), so the two
// histories never co-display.
// Repo, model, and session data are real (fs/browse + git-branch, GET /status, the
// code-routes.ts session API). Model loading reuses ChatScreen.tsx's own
// useModels/useModelActions hooks verbatim — selecting a model here is a real
// load, not a preview stub. The coding-activity stats/heatmap band is real too
// (GET /api/v1/code/stats, db.ts's codeStats) — no more mock CODE_STATS/mockSessionDays.
// Submitting a task creates a real session and hands off to CodeSessionScreen.tsx,
// which renders the SAME CodeComposer for follow-ups — see that file for why.

/** Suggest a worktree branch name from the task text — kebab of the first few
 *  words under a `turbo/` prefix (the naming agent-created branches will use).
 *  Shown as the branch input's placeholder so an empty field means "accept
 *  the suggestion" — zero typing in the common case. */
function suggestBranchName(task: string): string {
  const slug = task
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .slice(0, 4)
    .join('-')
  return slug ? `turbo/${slug}` : 'turbo/my-task'
}

/** Eight-ray starburst mark for the greeting — drawn inline so it stays on the
 *  accent token (spec 11 §1: no hardcoded color) and needs no asset. */
function Starburst({ className }: { className?: string }) {
  const rays = Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4
    const r = (v: number) => Math.round((12 + Math.cos(a) * v) * 100) / 100
    const s = (v: number) => Math.round((12 + Math.sin(a) * v) * 100) / 100
    return <line key={i} x1={r(4.4)} y1={s(4.4)} x2={r(9.6)} y2={s(9.6)} />
  })
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" className={className} aria-hidden>
      {rays}
    </svg>
  )
}

/** Same segmented control as the Usage screen (kept local there too). */
function Segmented<T extends string>({
  value, onChange, options,
}: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <div className="flex shrink-0 overflow-hidden rounded-lg border border-border">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => { track('code', 'switch_code_stats_range'); onChange(o.value) }}
          className="px-3 py-1.5 text-[12px] font-medium transition-colors"
          style={{
            background: value === o.value ? 'var(--accent)' : 'transparent',
            color: value === o.value ? 'var(--on-accent)' : 'var(--muted)',
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Stat tile — mirrors the Usage screen's tile exactly, plus a quiet hover. */
function StatTile({ label, value, loading }: { label: string; value: string; loading?: boolean }) {
  return (
    <div className="rounded-lg border border-border bg-panel p-4 transition-colors hover:border-border-strong">
      <div className="text-[12px] text-muted">{label}</div>
      {loading
        ? <Skeleton className="mt-1.5 h-6 w-16" />
        : <div className="mt-1 truncate text-[20px] font-semibold tracking-[-0.01em] text-ink tabular-nums">{value}</div>}
    </div>
  )
}

export function CodeHomeScreen() {
  const navigate = useNavigate()
  const [range, setRange] = useState<CodeStatsRange>('all')
  // Real repo picker: a path chosen via the local filesystem browser (no server-side
  // "known repos" registry — see FsBrowser). null until the user picks one.
  const [repoPath, setRepoPath] = useState<string | null>(null)
  const [recentRepos, setRecentRepos] = useState<string[]>(() => readRecentRepos())
  const [browserOpen, setBrowserOpen] = useState(false)
  // "Add context" — absolute paths picked via a SEPARATE file-mode browser (browserOpen above is
  // the repo picker, folder-mode). Sent as contextFiles alongside the seeded task.
  const [contextFiles, setContextFiles] = useState<string[]>([])
  const [contextBrowserOpen, setContextBrowserOpen] = useState(false)
  const gitQ = useGitBranch(repoPath, !!repoPath)
  const repoBranch = gitQ.data?.isRepo ? gitQ.data.branch : ''
  const repoBranches = gitQ.data?.isRepo ? gitQ.data.branches : []

  const statusQ = useStatus()
  const model = statusQ.data?.model ?? null
  const engineState = statusQ.data?.engine.state
  const engineReady = engineState === 'running' && !!model

  // Real model catalog — identical hooks/handlers to ChatScreen.tsx (ADR-044: only
  // engine-compatible models are offered), so picking a model here triggers a real
  // load (the engine auto-starts), exactly like Chat's own model picker.
  const modelsQ = useModels()
  const showAllEngineModels = useShowAllEngineModels()
  const modelActions = useModelActions()
  const { listed: allModels, hidden: modelsHidden } = chatModelsForPicker(modelsQ.data?.models ?? [], showAllEngineModels)
  const modelBusy =
    modelActions.load.isPending ||
    modelActions.eject.isPending ||
    engineState === 'starting' ||
    engineState === 'stopping'
  const [settingsKey, setSettingsKey] = useState<string | null>(null)

  // Turbo Link (ADR-376): a session can be STARTED against a linked machine's model, which is
  // the case a laptop with no GPU of its own cares about most. Shared with Chat and the session
  // screen via the UI store, so the machine you picked stays picked across screens.
  const linksQ = useLinks()
  const remoteModelsQ = useRemoteModels()
  const remoteModelId = useUiStore((s) => s.remoteModelId)
  const setRemoteModelId = useUiStore((s) => s.setRemoteModelId)
  const remoteChoice = remoteModelId
    ? findRemoteChoice(remoteModelId, linksQ.data ?? [], remoteModelsQ.data ?? [])
    : undefined
  const activeRemoteId = remoteChoice?.id ?? null

  const handleLoadModel = (key: string) => {
    // A remote id names another machine — a routing choice, never a local engine load.
    const choice = selectModel(key, linksQ.data ?? [], remoteModelsQ.data ?? [])
    if (choice.kind === 'remote') { setRemoteModelId(choice.id); return }
    setRemoteModelId(null)
    modelActions.load.mutate(
      { key: choice.key },
      { onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not load model.') },
    )
  }
  const handleEject = () => {
    // Pointed at another machine, Eject means stop using it — not kill this box's engine.
    if (activeRemoteId) { setRemoteModelId(null); return }
    modelActions.eject.mutate(undefined, {
      onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not eject model.'),
    })
  }

  const [mode, setMode] = useState(AGENT_MODES[0])
  const [input, setInput] = useState('')
  const [sessionName, setSessionName] = useState('')
  const shell = useLaunchpadShell()
  const [customShellOpen, setCustomShellOpen] = useState(false)
  // Thinking budget — same control/semantics as ChatScreen's/CodeSessionScreen's own slider.
  // No session exists yet here, so this reads/writes only the shared global default
  // (`tllm.thinkingBudget.default`) — the new session's first run (auto-started by
  // CodeSessionScreen) falls back to that same key since it has no per-session value yet.
  const [thinkingBudget, setThinkingBudgetState] = useState<number>(() => {
    const v = localStorage.getItem('tllm.thinkingBudget.default')
    return v !== null ? Number(v) : -1
  })
  const setThinkingBudget = (val: number) => {
    localStorage.setItem('tllm.thinkingBudget.default', String(val))
    setThinkingBudgetState(val)
  }
  // Reasoning effort (Qwen3.8) — same global-default-only shape as thinkingBudget above; see
  // ChatScreen.tsx for why this is a separate, independent control.
  const [reasoningEffort, setReasoningEffortState] = useState<ReasoningEffort | undefined>(() => parseStoredReasoningEffort(localStorage.getItem('tllm.reasoningEffort.default')))
  const setReasoningEffort = (val: ReasoningEffort) => {
    localStorage.setItem('tllm.reasoningEffort.default', val)
    setReasoningEffortState(val)
  }
  const [submitting, setSubmitting] = useState(false)
  // Worktree tick — off by default: the simple case is running right in the
  // repo folder on the checked-out branch. Ticked, the task gets an isolated
  // worktree on a new branch (name + base picked in the reveal row below).
  const [useWorktree, setUseWorktree] = useState(false)
  const [branchName, setBranchName] = useState('')
  const [baseBranch, setBaseBranch] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const isDesktop = useIsDesktop()

  // Sidebar column — same collapse/resize state shape as ChatScreen.tsx (shared
  // constants/handle via SidebarResizeHandle.tsx) so the two modes feel like one
  // continuous surface, not two independently-behaving screens.
  const [sidebarOpen, setSidebarOpen] = useWorkspaceSidebarOpen()
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useState(() => Math.min(Math.max(readSavedSidebarWidth(), SIDEBAR_MIN_W), sidebarMaxW()))
  const sidebarRef = useRef<HTMLDivElement>(null)

  const userName = getPersonalization().userName.trim()
  const statsQ = useCodeStats(range)
  const stats = statsQ.data

  // The launchpad's job is starting a task — put the cursor there on arrival.
  // Desktop only: autofocus on mobile would pop the keyboard over the page.
  useEffect(() => {
    if (isDesktop) inputRef.current?.focus()
  }, [isDesktop])

  // The worktree's base branch defaults to the picked repo's checked-out branch (the base a
  // worktree normally branches from), and resets with every repo pick. It used to change only
  // when a non-empty branch came in, so the base of the previous repo could stay (a repo with a
  // detached HEAD, or one on a branch of the same name): the session was then asked to branch
  // off a name this repo may not have, which the daemon refuses (base_unavailable). Empty is the
  // current checkout.
  useEffect(() => {
    setBaseBranch(repoBranch)
  }, [repoPath, repoBranch])

  const chooseRepo = (path: string) => {
    setRepoPath(path)
    setBranchName('')
    setRecentRepos(pushRecentRepo(path))
  }

  // "New session" (sidebar's New chat-equivalent in Code mode) fires this via
  // onNew below. There's nowhere to navigate TO — we're already on the blank
  // launchpad — so instead it resets the task-specific fields (the text just
  // submitted, and the worktree naming that was derived from it) while keeping
  // the picked repo and agent mode, which are more "current session defaults"
  // than "this task's text" and are more convenient left alone.
  const resetComposer = () => {
    setInput('')
    setSessionName('')
    setUseWorktree(false)
    setBranchName('')
    inputRef.current?.focus()
  }

  const fillTask = (text: string) => {
    setInput(text)
    inputRef.current?.focus()
  }

  // Composer commands like /compact only make sense against an EXISTING session's real
  // history — CodeSessionScreen.tsx's composer handles them; this launchpad composer starts a
  // brand-new session, so typing one here as if it were a task would silently create a
  // nonsense session titled "/compact" and navigate away with no compaction having happened
  // (confirmed live — this exact thing happened before this guard existed). Catch it explicitly
  // rather than letting it become a real, confusing session.
  const KNOWN_SESSION_COMMANDS = new Set(['compact'])
  const slashCommandMatch = /^\/([a-z0-9-]+)\b/i.exec(input.trim())

  const send = async () => {
    const task = input.trim()
    if (!task || submitting) return
    if (slashCommandMatch && KNOWN_SESSION_COMMANDS.has(slashCommandMatch[1].toLowerCase())) {
      toast.error(`/${slashCommandMatch[1]} only works inside an existing session — start a task first, then use it as a follow-up.`)
      return
    }
    if (!repoPath) { toast.error('Choose a repository first.'); return }
    // A remote model is already up on the other machine — there is nothing to load here, so the
    // local engine's state must not gate starting the session.
    if (!activeRemoteId && (!engineReady || !model)) { toast.error('Load a model first.'); return }

    setSubmitting(true)
    try {
      const { sessionId } = await createCodeSession({
        repoRoot: repoPath,
        repoBranch: repoBranch || undefined,
        modelKey: activeRemoteId ?? model?.key,
        mode: mode.id,
        task,
        title: sessionName.trim() || undefined,
        useWorktree,
        worktreeBranch: useWorktree ? (branchName.trim() || suggestBranchName(task)) : undefined,
        worktreeBase: useWorktree ? baseBranch : undefined,
        contextFiles: contextFiles.length ? contextFiles : undefined,
        shell: shell.offered ? shell.requestShell : undefined,
      })
      navigate(`/workspace/code/${sessionId}`)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not start the task.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
    {/* Outer row mirrors ChatScreen.tsx's top-level shape exactly: a resizable/
        collapsible ConversationSidebar column on the left (its own content driven
        by the active route — code sessions here, chat history on /workspace/chat)
        plus this screen's own column on the right. */}
    <div className="flex h-full overflow-hidden">
      {!isDesktop && mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
          onClick={() => { track('code', 'toggle_sidebar_collapsed'); setMobileSidebarOpen(false) }}
          aria-hidden
        />
      )}
      <div
        ref={sidebarRef}
        className={cn(
          'tllm-chat-sidebar',
          isDesktop
            ? sidebarOpen ? 'shrink-0' : 'w-10 shrink-0'
            : cn(
                'fixed inset-y-0 left-0 z-40 w-[84vw] max-w-[300px] shadow-[var(--shadow-2)]',
                mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full',
              ),
        )}
        style={isDesktop && sidebarOpen ? { width: sidebarWidth } : undefined}
      >
        <ConversationSidebar
          activeId={null}
          onSelect={(id) => { navigate(`/workspace/chat/${id}`); if (!isDesktop) setMobileSidebarOpen(false) }}
          onNew={() => { resetComposer(); if (!isDesktop) setMobileSidebarOpen(false) }}
          collapsed={isDesktop ? !sidebarOpen : false}
          onToggle={isDesktop ? () => setSidebarOpen((o) => !o) : () => setMobileSidebarOpen(false)}
        />
      </div>
      {isDesktop && sidebarOpen && <SidebarResizeHandle sidebarRef={sidebarRef} onCommit={setSidebarWidth} />}

    {/* Same mechanism as ChatScreen.tsx's own thread column: a fixed-height flex
        column with overflow-hidden, a `min-h-0 flex-1 overflow-y-auto` scroller
        for content, and the composer as a plain sibling AFTER the scroller.
        Because the scroller absorbs all remaining flex space, the composer's
        natural height lands pinned at the bottom of the viewport — no
        position:fixed needed. */}
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      {/* Top bar — mirrors ChatScreen's h-12 shrink-0 header: chrome that stays
          visible above the scroll area, not page content that scrolls away. */}
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border px-3 md:gap-3 md:px-8">
        {/* Mobile: open the conversation drawer (off-canvas below md, same as
            ChatScreen's own trigger). */}
        <Button
          size="icon"
          variant="ghost"
          className="h-8 w-8 shrink-0 md:hidden"
          onClick={() => { track('code', 'toggle_sidebar_collapsed'); setMobileSidebarOpen(true) }}
          title="History"
          aria-label="Open sidebar"
        >
          <PanelLeft size={16} />
        </Button>
        {/* No Chat|Code|Routines mode switch here — the sidebar's pill (ConversationSidebar.tsx)
            is the single place to switch modes; duplicating it in this header too was
            redundant chrome. Routines used to get its own shortcut button here specifically
            because it was NOT one of the sidebar pill's options (just a link pinned above the
            session list) — now that it's a real peer mode with its own tab in that same pill,
            the same "no redundant chrome" reasoning above applies to it too. */}
      </div>

      {/* Scrollable content — mirrors ChatScreen's `scrollerRef` div exactly. No
          max-width cap, same as ChatScreen's own message column: full-width flow,
          bounded only by px-4/md:px-8 padding. */}
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="flex w-full flex-col px-4 py-6 md:px-8">
          {/* Greeting */}
          <div className="tllm-rise flex flex-col items-center text-center">
            <Starburst className="h-9 w-9 text-accent" />
            <h1 className="mt-4 text-[28px] font-semibold leading-tight tracking-[-0.02em] text-ink">
              What&rsquo;s up next{userName ? `, ${userName}` : ''}?
            </h1>
            <p className="mt-1.5 text-[13px] text-muted">
              Hand a coding task to an agent that runs entirely on your machine.
            </p>
          </div>

          {/* Coding activity */}
          <div className="tllm-rise mt-12" style={{ animationDelay: '50ms' }}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[13px] font-semibold uppercase tracking-wide text-faint">Coding activity</h2>
              <Segmented
                value={range}
                onChange={setRange}
                options={[{ value: 'all', label: 'All' }, { value: '30d', label: '30d' }, { value: '7d', label: '7d' }]}
              />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
              <StatTile label="Sessions" value={(stats?.sessions ?? 0).toLocaleString()} loading={statsQ.isLoading} />
              <StatTile label="Tasks shipped" value={(stats?.tasksShipped ?? 0).toLocaleString()} loading={statsQ.isLoading} />
              <StatTile label="Files touched" value={(stats?.filesTouched ?? 0).toLocaleString()} loading={statsQ.isLoading} />
              <StatTile label="Diff shipped" value={formatDiff(stats?.diffAdded ?? 0, stats?.diffRemoved ?? 0)} loading={statsQ.isLoading} />
              <StatTile label="Active days" value={(stats?.activeDays ?? 0).toLocaleString()} loading={statsQ.isLoading} />
              <StatTile label="Current streak" value={`${stats?.currentStreak ?? 0}d`} loading={statsQ.isLoading} />
              <StatTile label="Longest streak" value={`${stats?.longestStreak ?? 0}d`} loading={statsQ.isLoading} />
              <StatTile label="Favorite model" value={stats?.favoriteModel ?? '—'} loading={statsQ.isLoading} />
            </div>
            <div className="mt-3 rounded-lg border border-border bg-panel p-4">
              <div className="mb-3 flex items-baseline justify-between gap-3">
                <span className="text-[13px] font-medium text-ink">Session activity</span>
                <span className="text-[11px] text-faint">one box = one day</span>
              </div>
              {statsQ.isLoading
                ? <Skeleton className="h-[122px] w-full" />
                : <CodeActivityHeatmap days={stats?.heatmap ?? []} />}
              {!!stats && stats.diffAdded > 0 && (
                <p className="mt-3 text-center text-[12px] italic text-muted">
                  Agents have added {stats.diffAdded.toLocaleString()} line{stats.diffAdded === 1 ? '' : 's'} here.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Composer — static bottom bar, mirrors ChatScreen's composer wrapper
          exactly (px-3 pb-3 md:px-8 md:pb-5, no max-width, natural-height sibling
          after the flex-1 scroller above — that's what pins it to the bottom). */}
      <div className="shrink-0 px-3 pb-3 md:px-8 md:pb-5">
        {/* Starter tasks: kept beside the composer they populate (quick-fill chips
            read best right next to the input, and the founder's brief only named
            greeting/stats/heatmap/sessions as content that flows into the scroll
            area) rather than up with the greeting. */}
        <div className="mb-3 flex flex-wrap justify-center gap-2">
          {STARTER_TASKS.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => { track('code', 'use_starter_task'); fillTask(t) }}
              className="rounded-full border border-border bg-panel px-3 py-1.5 text-[12px] text-muted transition-all hover:-translate-y-px hover:border-[color:var(--accent)] hover:text-ink"
            >
              {t}
            </button>
          ))}
        </div>

        <label
          title="Name this session — leave empty to name it after the task"
          className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-border bg-panel-2 px-2.5 py-1 text-[12px] leading-none text-muted transition-colors focus-within:border-[color:var(--accent)]"
        >
          <Pencil size={12} className="shrink-0" />
          <input
            value={sessionName}
            onChange={(e) => setSessionName(e.target.value)}
            placeholder="Session name (optional)"
            aria-label="Session name (optional)"
            maxLength={SESSION_NAME_MAX_LENGTH}
            spellCheck={false}
            autoComplete="off"
            className="w-[190px] bg-transparent text-ink placeholder:text-faint md:w-[260px]"
            style={{ outline: 'none' }}
          />
        </label>
        {shell.offered && (
          <span className="mb-2 ml-2 inline-flex">
            <ShellPicker
              value={shell.choice}
              options={shell.catalog?.shells ?? []}
              canUseCustom={shell.catalog?.canUseCustom ?? false}
              loading={shell.detecting}
              onChange={shell.choose}
              onRefresh={shell.redetect}
              onCustom={() => setCustomShellOpen(true)}
              extraOption={shell.customOption}
            />
          </span>
        )}
        {shell.offered && shell.missingDefault && (
          <p className="mb-2 text-[12px] text-muted">
            {shell.hostOnlyDefault
              ? 'Your default shell is a custom one that only the host computer can use. Using Automatic.'
              : `Your default shell (${shell.missingDefault}) was not found. Using Automatic.`}
          </p>
        )}

        <CodeComposer
          inputRef={inputRef}
          value={input}
          onValueChange={setInput}
          onSubmit={() => { track('code', 'send_code_message'); void send() }}
          placeholder="Describe a task or ask a question…"
          repo={{
            repoPath,
            recentRepos,
            onChoose: chooseRepo,
            onBrowse: () => setBrowserOpen(true),
            branchLabel: gitQ.isFetching ? '…' : gitQ.data?.isRepo ? (repoBranch || 'no commits') : 'no git',
            branchTitle: gitQ.isFetching ? 'Reading branch…' : gitQ.data?.isRepo ? `Checked-out branch: ${repoBranch || '(no commits yet)'}` : 'Not a git repository — no branch info',
            useWorktree,
            onWorktreeChange: setUseWorktree,
            branchName,
            onBranchNameChange: setBranchName,
            branchNamePlaceholder: suggestBranchName(input),
            baseBranch,
            onBaseBranchChange: setBaseBranch,
            repoBranches,
            currentBranch: repoBranch,
          }}
          mode={mode}
          onModeChange={setMode}
          models={allModels}
          modelsHidden={modelsHidden}
          links={linksQ.data ?? []}
          remoteModels={remoteModelsQ.data ?? []}
          loadedKey={activeRemoteId ?? model?.key ?? null}
          loadedName={remoteChoice ? `${remoteChoice.name} — ${remoteChoice.machine}` : (model?.name ?? null)}
          modelPending={modelBusy}
          ejecting={modelActions.eject.isPending}
          onLoadModel={handleLoadModel}
          onEjectModel={handleEject}
          thinkingBudget={thinkingBudget}
          onThinkingBudgetChange={setThinkingBudget}
          reasoningEffort={reasoningEffort}
          onReasoningEffortChange={setReasoningEffort}
          remoteReasoningLevels={remoteChoice?.levels}
          onModelSettings={(key) => setSettingsKey(key)}
          ctxUsed={0}
          ctxMax={model?.ctx ?? 0}
          sendDisabled={!input.trim() || !repoPath || (!engineReady && !activeRemoteId) || submitting}
          onAddContext={() => setContextBrowserOpen(true)}
          contextFiles={contextFiles}
          onRemoveContextFile={(p) => setContextFiles((cf) => cf.filter((x) => x !== p))}
          /* The full line needs ~440px and the footer truncates what doesn't fit, so on a 360px
             phone it cut off mid-sentence at "…your code never leaves t" — losing exactly the
             privacy promise it exists to make (QA_UX_REPORT.md F-03). Better to drop the keybind
             half on mobile, where there's no physical keyboard to use it anyway, and keep the
             claim whole. */
          hintText={isDesktop
            ? 'Enter to start · Shift+Enter for newline · 100% local — your code never leaves this machine'
            : '100% local — your code never leaves this device'}
        />
      </div>
    </div>
    </div>
    <FsBrowser
      open={browserOpen}
      onOpenChange={setBrowserOpen}
      onSelect={(p) => { track('code', 'select_code_repo'); chooseRepo(p) }}
      mode="folder"
      title="Choose a repository"
      description="Open the project folder you want the agent to work in, then click Select this folder."
    />
    <FsBrowser
      open={contextBrowserOpen}
      onOpenChange={setContextBrowserOpen}
      onSelect={(p) => { track('code', 'add_code_context_file'); setContextFiles((cf) => (cf.includes(p) ? cf : [...cf, p])) }}
      mode="file"
      startPath={repoPath ?? undefined}
      title="Add context"
      description="Pick a file to point the agent at — it'll read it if relevant to the task."
    />
    <ModelDetailDialog modelKey={settingsKey} onClose={() => setSettingsKey(null)} />
    <CustomShellDialog open={customShellOpen} onClose={() => setCustomShellOpen(false)} onValidated={shell.acceptCustom} />
    </>
  )
}

/** The Shell choice for a new session (GitHub #52 item 4). Offered only when new sessions launch the
 *  built-in agent, the only one whose commands TurboLLM runs. Detection never blocks the launchpad:
 *  until the daemon answers, the choice is Automatic. */
function useLaunchpadShell() {
  const agent = useNewSessionAgent()
  const offered = agent === 'turbollm'
  const { catalog, detecting, redetect } = useShellCatalog(offered)
  const [choice, setChoice] = useState('auto')
  const [settled, setSettled] = useState(false)
  const [customOption, setCustomOption] = useState<ShellOption>()
  const defaultAdopted = useRef(false)

  useEffect(() => {
    if (!catalog || defaultAdopted.current) return
    defaultAdopted.current = true
    setSettled(true)
    if (catalog.defaultAvailable) setChoice((picked) => (picked === 'auto' ? catalog.default : picked))
  }, [catalog])

  const choose = (ref: string) => {
    setChoice(ref)
    setSettled(true)
  }

  const acceptCustom = (option: ShellOption) => {
    setCustomOption(option)
    choose(option.ref)
  }

  return {
    offered,
    catalog,
    detecting,
    choice,
    /** What Start sends: nothing until the catalog answered or the user picked, so the daemon's
     *  default applies instead of an Automatic the user never saw. */
    requestShell: settled ? choice : undefined,
    choose,
    redetect,
    customOption,
    acceptCustom,
    missingDefault: catalog && !catalog.defaultAvailable ? catalog.default : null,
    /** The default is a custom path and this device is not the host: it exists, but only the host may run it, and its
     *  path (the host's) is not shown here. */
    hostOnlyDefault: !!catalog && !catalog.defaultAvailable && !catalog.canUseCustom && catalog.default.startsWith('custom:'),
  }
}

/** Which agent a session started here launches with, read from the daemon's settings. Unknown (still
 *  loading, or the daemon could not be read) counts as not the built-in agent, so no shell is sent. */
function useNewSessionAgent(): CodeAgent | null {
  const [agent, setAgent] = useState<CodeAgent | null>(null)
  useEffect(() => {
    let mounted = true
    getSettings()
      .then((settings) => { if (mounted) setAgent(settings.code?.defaultAgent ?? 'turbollm') })
      .catch(() => {})
    return () => { mounted = false }
  }, [])
  return agent
}
