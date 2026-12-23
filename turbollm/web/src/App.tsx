import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { TooltipProvider } from './components/ui/tooltip'
import { Toaster } from './components/ui/sonner'
import { Shell } from './components/Shell'
import { UnreachableOverlay } from './components/UnreachableOverlay'
import { AuthGate } from './components/AuthGate'
import { JevLoadConfirmHost } from './components/JevLoadConfirmHost'
import { useStatus, useSettings, useDownloads, useModels } from './lib/queries'
import { useLiveInvalidation } from './lib/live-events'
import { RevealSetProvider } from './media/nsfw/reveal-set'
import { useVoiceNotices } from './lib/voice/use-tts'
import {
  LEGACY_JEV_PATH,
  TEXT_CLASSIFICATION_PATH,
  jevPresence,
  modelsOnceScanned,
  playgroundAvailable,
  workspaceRedirect,
} from './lib/jev-mode'
import { useJevLoadedToast } from './lib/model-loader'
import type { Status } from './lib/types'
import { useUiStore } from './stores/ui'
import { useOnboardingState } from './lib/onboarding-queries'
import { getAuthToken, hostKeyAccepted, hostKeyCheck, setAuthToken, statusKeyCheck } from './lib/api'
import { classifyStatusError } from './lib/connection-state'
import { subscribeCodeAuthNeeded, isCodeAuthNeeded, clearCodeAuthNeeded, subscribeHostKeyNeeded, isHostKeyNeeded, clearHostKeyNeeded } from './lib/auth-signal'
import { useCodeFeatureEnabled } from './lib/platform'
import { useRoutineNotificationPoller } from './lib/notify-routine'

// Route-level code splitting: each screen loads only when first navigated to.
const WorkspaceScreen = lazy(() => import('./screens/WorkspaceScreen').then((m) => ({ default: m.WorkspaceScreen })))
const CodeHomeScreen = lazy(() => import('./screens/code/CodeHomeScreen').then((m) => ({ default: m.CodeHomeScreen })))
const CodeSessionScreen = lazy(() => import('./screens/code/CodeSessionScreen').then((m) => ({ default: m.CodeSessionScreen })))
const RoutinesPanel = lazy(() => import('./screens/routines/RoutinesPanel').then((m) => ({ default: m.RoutinesPanel })))
const RoutineEditPage = lazy(() => import('./screens/routines/RoutineEditPage').then((m) => ({ default: m.RoutineEditPage })))
const ChatScreen = lazy(() => import('./screens/ChatScreen').then((m) => ({ default: m.ChatScreen })))
const MediaGalleryScreen = lazy(() => import('./media/gallery/MediaGalleryScreen'))
const JevPlaygroundScreen = lazy(() => import('./screens/jev/JevPlaygroundScreen').then((m) => ({ default: m.JevPlaygroundScreen })))
const SkillEditPage = lazy(() => import('./screens/skills/SkillEditPage').then((m) => ({ default: m.SkillEditPage })))
const AgentEditPage = lazy(() => import('./screens/agents/AgentEditPage').then((m) => ({ default: m.AgentEditPage })))
const ModelsScreen = lazy(() => import('./screens/ModelsScreen').then((m) => ({ default: m.ModelsScreen })))
// TokensScreen (Usage) and DeveloperScreen are no longer routed directly — issue #211's
// follow-up folded them into EnginesScreen's "Usage" tab and CustomizeScreen's "Connect" tab
// respectively (both via a static, non-lazy import inside those screens' own chunks).
// MonitorScreen.tsx no longer exists — issue #211's follow-up moved it into EnginesScreen's
// "Monitor" tab (screens/engines/MonitorTab.tsx).
const EnginesScreen = lazy(() => import('./screens/EnginesScreen').then((m) => ({ default: m.EnginesScreen })))
const CustomizeScreen = lazy(() => import('./screens/CustomizeScreen').then((m) => ({ default: m.CustomizeScreen })))
const SettingsScreen = lazy(() => import('./screens/SettingsScreen').then((m) => ({ default: m.SettingsScreen })))
const OnboardingScreen = lazy(() => import('./screens/onboarding/OnboardingScreen').then((m) => ({ default: m.OnboardingScreen })))

/** Minimal centered loader shown while a route chunk is fetching. */
function ScreenFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center">
      <div
        className="h-6 w-6 animate-spin rounded-full border-2"
        style={{ borderColor: 'var(--muted)', borderTopColor: 'var(--ink)' }}
        aria-label="Loading"
      />
    </div>
  )
}

/** Platform gate for the Code routes. Three-state on purpose (see useCodeFeatureEnabled):
 *  enabled → render Code; disabled (Android) → land on Chat, which is where every other
 *  dead route in this file already lands; still unknown → hold on the same spinner the
 *  route chunks themselves load behind, since redirecting on a guess would silently
 *  rewrite a desktop user's `/workspace/code/:sessionId` deep link and lose the session id
 *  before sysinfo ever answers. `replace` so the Android bounce doesn't leave a Code URL in
 *  history for the hardware back button to walk straight back into. */
function CodeGate({ children }: { children: ReactNode }) {
  const codeEnabled = useCodeFeatureEnabled()
  if (codeEnabled === undefined) return <ScreenFallback />
  if (!codeEnabled) return <Navigate to="/workspace/chat" replace />
  return <>{children}</>
}

/** ADR-434 (b), (i)(1): a Jev model is an NLI classifier, not a chat model — it cannot answer a
 *  chat, a Code turn or a routine at all. So while one is loaded, Workspace collapses to its one
 *  usable surface, and every other Workspace route redirects into the playground carrying the
 *  notice that says why. It works in reverse too: with no text classification model loaded and none
 *  in the library to load, the playground's own URL goes back to Chat (ADR-444, amended 2026-09-25).
 *  A Laya model opens the playground without taking the Workspace over (ADR-443).
 *
 *  A pathless layout route rather than a per-route wrapper: the rule is about the whole
 *  /workspace/* section, and declaring it once is what stops a route added later from quietly
 *  escaping it. `'unknown'` (neither the status nor the models list has arrived, or a scoped
 *  remote token cannot read /status) never redirects — the same "don't bounce a deep link on a
 *  guess" rule CodeGate above is built on. */
export function WorkspaceModeGate() {
  const statusQ = useStatus()
  const modelsQ = useModels()
  const { pathname } = useLocation()
  const models = modelsOnceScanned(modelsQ.data)
  const redirect = workspaceRedirect(pathname, jevPresence(statusQ.data, models), playgroundAvailable(statusQ.data, models))
  if (!redirect) return <Outlet />
  return <Navigate to={redirect.to} replace state={{ takeoverNotice: redirect.notice }} />
}

/** Onboarding entry predicate (spec 25 §3): redirects to `/onboarding` while
 *  it is unfinished AND the install has never once loaded a model
 *  successfully — `everLoadedModel` is server-authoritative (set only from a
 *  real successful load in `cli.ts`, never client-settable), so this cannot
 *  be tricked into re-showing the wizard by a stale local flag.
 *  While the query hasn't resolved yet, default to NOT redirecting — the same
 *  conservative-default convention `routinesEnabled` already uses above,
 *  so a slow first poll never flashes the wizard over a returning user's app.
 *
 *  `/models` is exempt. Caught by the E2E suite, not by typecheck or unit
 *  tests: ModelStep sends the user to `/models` from several DESIGNED,
 *  in-wizard exits — Pro's Discover handoff (ADR-338 Decision 6b, "the only
 *  branch that leaves the wizard by design"), "use models I already have",
 *  and "pick a different model". A blanket redirect bounced every one of
 *  those straight back to `/onboarding` before the user ever saw Discover —
 *  `onboarding.status` legitimately stays `pending` for all of them, since
 *  visiting Discover is part of finishing the wizard, not leaving it. */
function OnboardingGate({ shouldOnboard, children }: { shouldOnboard: boolean; children: ReactNode }) {
  const location = useLocation()
  const exempt = location.pathname === '/onboarding' || location.pathname === '/models'
  if (shouldOnboard && !exempt) {
    return <Navigate to="/onboarding" replace />
  }
  return <>{children}</>
}

/** ModelStep's Discover handoff (Pro, "pick a different model", "nothing fits this
 *  machine") sends the user to `/models?tab=discover` by design — the `/models`
 *  exemption above is exactly what lets that happen without bouncing straight back.
 *  But nothing then brings them back once they've actually started (and finished) a
 *  download there — found live: the download completed with no next action, leaving
 *  onboarding stranded mid-wizard. Watches for a download's `downloading`→`done`
 *  transition (not just "a done download exists", which would also fire on stale rows
 *  from a completely unrelated earlier session) and returns to `/onboarding` only while
 *  genuinely still mid-wizard and away from it. The wizard's own machine resumes from
 *  whatever step it saved to localStorage before the handoff — LoadStep matches the
 *  finished download on its own (see its header comment), no extra plumbing needed here. */
function useResumeOnboardingAfterDiscoverDownload(shouldOnboard: boolean) {
  const location = useLocation()
  const navigate = useNavigate()
  // `useDownloads()`'s own refetchInterval is tuned for DownloadsPanel's live progress bar —
  // it self-disables the moment nothing is 'downloading'/'queued', INCLUDING "nothing has
  // started yet." A small/fast download (or, found live, a raw API enqueue with no network
  // latency) can go directly from nonexistent straight to 'done' between two polls, so this
  // watcher needs its OWN unconditional poll — otherwise it may never observe the completion
  // at all, not just miss the transient 'active' state.
  const downloadsQ = useDownloads()
  // The query observer's refetch is stable for the component's lifetime, so the poll restarts only with shouldOnboard.
  const refetchDownloads = downloadsQ.refetch
  useEffect(() => {
    if (!shouldOnboard) return
    const id = setInterval(() => void refetchDownloads(), 2000)
    return () => clearInterval(id)
  }, [shouldOnboard, refetchDownloads])

  // Baseline, not transition-from-active: seeded with whatever is ALREADY 'done' on the
  // first observation (so a pre-existing completed download never fires this on mount),
  // then anything that becomes 'done' AFTER that baseline counts as "just finished" —
  // regardless of whether an 'active' state was ever actually observed for it.
  const seenDoneIds = useRef<Set<string> | null>(null)
  useEffect(() => {
    const downloads = downloadsQ.data?.downloads
    if (!downloads) return
    const doneIds = downloads.filter((d) => d.status === 'done').map((d) => d.id)
    if (seenDoneIds.current === null) {
      seenDoneIds.current = new Set(doneIds)
      return
    }
    const justFinished = doneIds.some((id) => !seenDoneIds.current!.has(id))
    for (const id of doneIds) seenDoneIds.current.add(id)
    if (justFinished && shouldOnboard && location.pathname !== '/onboarding') {
      navigate('/onboarding')
    }
  }, [downloadsQ.data, shouldOnboard, location.pathname, navigate])
}

/** The API key prompt (AuthGate) over the whole app, and when it shows. Its own hook so
 *  App.auth.test.tsx can drive it; App is its only caller. */
export function useKeyPrompt(statusQ: Pick<UseQueryResult<Status>, 'isError' | 'error' | 'isSuccess'>) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  // A 401 isn't a lost connection — the daemon is up but (LAN-exposed) wants an API
  // key. Show the key prompt instead of the misleading "lost connection" overlay.
  // Code has its OWN always-on key gate independent of the global one (auth.ts's codeAuth) —
  // /status itself never 401s for it, so code-api.ts marks this separate signal instead (and
  // terminal-connection.ts, on the POST /api/v1/code/sessions/:id/terminal that creates a
  // terminal). It counts only where Code requests come from: a Code screen, and a routine's page,
  // whose run view embeds a Code-flavor run's session (RoutineEditPage's CodeSessionScreen). A Code
  // poll still out when the prompt was put off answered 401 after the move to Chat, marked the
  // signal again and brought the prompt back over Chat. Opened again, Code asks at once if it is
  // still set.
  const onCodeScreen = pathname === '/workspace/code' || pathname.startsWith('/workspace/code/')
  const onRoutinePage = pathname.startsWith('/workspace/routines/')
  // The routine's page where "Not now" put Code's prompt off: its run view polls on, and each 401
  // would bring the prompt straight back. Forgotten once the user leaves that page.
  const [codePutOffOn, setCodePutOffOn] = useState<string | null>(null)
  useEffect(() => { setCodePutOffOn(null) }, [pathname])
  const codeAuthNeeded = useSyncExternalStore(subscribeCodeAuthNeeded, isCodeAuthNeeded)
    && (onCodeScreen || (onRoutinePage && codePutOffOn !== pathname))
  // Nor does it for a host-only setting or "Always Allow" that the daemon refused for want of a
  // key while requireApiKey is off (auth-signal.ts's host-key signal): the same prompt, which
  // can be put off, as Code's can, since everything else here works without a key.
  const hostKeyNeeded = useSyncExternalStore(subscribeHostKeyNeeded, isHostKeyNeeded)
  // C2 (Phase 5 final-review-fix re-review, ADR-422): `scopedTokenLimited` (403) is neither
  // "wrong/no credential" (401 — needsAuth) nor "daemon unreachable" — it is a capability-
  // scoped remote-access token that can chat (auth.ts's requiredCapability deliberately never
  // grants it config:read, since /status carries the engine's launchCommand and raw stderr,
  // real filesystem detail). Before this, a phone opening a URL with a fresh, correctly-scoped
  // token watched the status poll 403 three times in a row and landed on the same
  // non-dismissible "Lost connection" overlay a genuinely dead daemon shows — the chat surface
  // itself was reachable the whole time. There is nothing to prompt the user for here (unlike
  // 401 — no key would fix this, a different token scope would), so this only ever suppresses
  // App's unreachable overlay; the rest of the app renders normally with `statusQ.data` unset.
  const { needsAuth: needsAuthFromStatus, scopedTokenLimited } = classifyStatusError(statusQ.isError, statusQ.error)
  const needsAuth = needsAuthFromStatus || codeAuthNeeded || hostKeyNeeded

  // Latch the auth prompt once we've seen a 401, and keep it up until a poll finally
  // SUCCEEDS. Without this, a flaky LAN link (common on the remote machine where you're
  // pasting the key) flips an occasional poll from 401 → generic network error, which
  // would tear the dialog down, swap in the "lost connection" overlay, and wipe the
  // half-typed key. Sticky mount = the input keeps its value + focus while you type.
  // Or until /status answers 403 (scopedTokenLimited): a remote-access token, a key the daemon
  // took, which is never given config:read, so no poll with it succeeds. A remote-access token
  // pasted at a 401 there was stored, and the prompt then stayed up for good, with no "Not now",
  // until a reload: on a phone opening the tunnel's URL for the first time, say.
  const [authLatched, setAuthLatched] = useState(false)
  useEffect(() => {
    if (needsAuth) setAuthLatched(true)
    else if (statusQ.isSuccess || scopedTokenLimited) setAuthLatched(false)
  }, [needsAuth, statusQ.isSuccess, scopedTokenLimited])

  // A pasted key is checked before it replaces the stored one. That one can be a remote-access
  // token, shown once when remote access started and never again: one with models:load is refused
  // 403 api_key_required for a preset whose launch flags are its own, and storing whatever was
  // pasted then replaced a working token with a typo for good, locking this browser out of the
  // tunnel. Code's prompt is held to the same rule: Code answers 401 (auth.ts codeAuth) to a stale
  // or revoked key on an open LAN, where /status still succeeds. A remote-access token never gets
  // that far: through a tunnel lanAuth answers it 403 forbidden on every Code route, which opens no
  // prompt. So the check is the one that fits what the prompt is up for, sent with the pasted key
  // (api.ts): the host gate, which is also Code's gate, for a host-only change or Code; lanAuth
  // through /status for a 401 there, where a remote-access token is a key that works. A key it
  // refuses is not stored and AuthGate says it was rejected. Nor is one it got no answer about
  // (api.ts KeyCheck 'unchecked': a dropped connection, a tunnel's 502 while the daemon restarts,
  // no answer in 10 s), which says nothing about the key: AuthGate asks to try again.
  const forHostGate = !needsAuthFromStatus && (hostKeyNeeded || codeAuthNeeded)
  const prompt = authLatched ? (
    <AuthGate
      // The key this browser has can work, but not for this (a remote-access token at a host-only
      // change): say so instead of asking for "an API key", which reads as if that one were wrong and
      // invites pasting over it. The text allows for a stale or revoked key too, which the host gate
      // refuses the same way and which is the one a Code 401 comes with.
      fullKeyNeeded={forHostGate && getAuthToken() !== null}
      onConnect={async (key) => {
        const check = await (forHostGate ? hostKeyCheck(key) : statusKeyCheck(key))
        if (check !== 'accepted') return check
        setAuthToken(key)
        void qc.invalidateQueries()
        // A key the check took is stored, and the prompt a 401 from /status or Code opened goes
        // once a request with it succeeds (or /status answers 403, above); a wrong key never gets
        // here, as the check refused it. The host-key signal has no such request: the refused
        // change is made again only when the user makes it.
        // Clearing the signal on any key closed the prompt on a mistyped or revoked key too, so
        // the hint never showed and the next attempt was refused again. So it is cleared only once
        // the host gate has taken the key: checked above (api.ts hostKeyCheck) unless the prompt
        // was up for /status too, and then with hostKeyAccepted.
        if (hostKeyNeeded && (forHostGate || (await hostKeyAccepted()))) clearHostKeyNeeded()
        return check
      }}
      // "Not now" (and Escape) whenever the rest of the app works without a key: for a host-only
      // change, and for Code, whose gate asks for a key even where nothing else does (auth.ts
      // codeAuth). Code's prompt had none, so a keyless open-LAN browser that opened Code was shut
      // out of Chat as well until it had a key. Code stays gated: a Code screen would only ask again
      // at its next poll, so putting it off there goes back to Chat, replacing the Code entry so
      // Back does not walk into the prompt again. A routine's page shows the routine and its runs
      // without a key, all but a Code-flavor run's session, so putting it off there stays on the
      // page, with Code's prompt put off until the user leaves it. Opened again, Code asks again.
      // Not with a 401 from /status, which nothing works without.
      onDismiss={forHostGate
        ? () => {
            clearHostKeyNeeded()
            if (codeAuthNeeded) {
              clearCodeAuthNeeded()
              if (onCodeScreen) navigate('/workspace/chat', { replace: true })
              else setCodePutOffOn(pathname)
            }
            setAuthLatched(false)
          }
        : undefined}
    />
  ) : null
  return { authLatched, needsAuth, scopedTokenLimited, prompt }
}

export function App() {
  // The one invalidation stream (GET /api/v1/events): mounted here, for the app's lifetime, so the polls it
  // turns into safety nets slow down on every screen (live-events.ts).
  useLiveInvalidation()
  // Read aloud says when a reply is in a language this device has no voice for (lib/voice/use-tts.ts).
  useVoiceNotices()
  const statusQ = useStatus()
  // Turbo Link (ADR-382): the daemon owns which machine this install is pointed at, so mirror
  // its value into the UI store on every status poll. Mounted HERE, once for the app's lifetime,
  // because the screens that read the selection unmount on navigation — hydrating in one of them
  // would make the value depend on which screen you happened to open first. The store ignores
  // this while a pick of its own is in flight.
  const syncRemoteModelId = useUiStore((s) => s.syncRemoteModelId)
  const daemonRemoteModel = statusQ.data?.selectedRemoteModel
  useEffect(() => {
    if (daemonRemoteModel === undefined) return // older daemon / not loaded yet — leave the cache alone
    syncRemoteModelId(daemonRemoteModel || null)
  }, [daemonRemoteModel, syncRemoteModelId])
  const onboardingQ = useOnboardingState()
  const shouldOnboard =
    onboardingQ.data !== undefined &&
    onboardingQ.data.status === 'pending' &&
    !onboardingQ.data.everLoadedModel
  useResumeOnboardingAfterDiscoverDownload(shouldOnboard)

  // Routines is experimental, off by default (Settings → Experimental, config.ts's
  // `daemon.experimental.routines`). `?? false` while settings hasn't loaded yet is the
  // conservative default this whole gate is built around — the feature stays hidden until it's
  // positively confirmed on, never flashes on during a loading state.
  const settingsQ = useSettings().query
  const routinesEnabled = settingsQ.data?.experimental?.routines ?? false

  // Best-effort browser notifications for routine results (spec 20 §7). Mounted here so it lives
  // exactly once for the app's lifetime, independent of which route is showing. Reads the same
  // query keys Shell's nav badge and the Routines panel already poll, so it costs no extra
  // requests, and it is purely supplementary — the durable channel is the run history in the
  // Routines panel, which works whether or not a notification ever fires. Stops polling entirely
  // while the experimental flag is off.
  useRoutineNotificationPoller(undefined, routinesEnabled)

  // Announces a Jev load THIS browser started, once the model is really running (ADR-434 (i)(3)).
  // Mounted here, once, because the screen that fired the load has usually closed by then.
  useJevLoadedToast()

  // Count consecutive failed polls; show the unreachable overlay after 3 (spec 08 §1).
  const [failCount, setFailCount] = useState(0)
  const lastUpdated = useRef(0)
  useEffect(() => {
    if (statusQ.isSuccess) {
      setFailCount(0)
    } else if (statusQ.isError && statusQ.errorUpdatedAt !== lastUpdated.current) {
      lastUpdated.current = statusQ.errorUpdatedAt
      setFailCount((c) => c + 1)
    }
  }, [statusQ.isSuccess, statusQ.isError, statusQ.dataUpdatedAt, statusQ.errorUpdatedAt])

  const online = statusQ.isSuccess
  const { authLatched, needsAuth, scopedTokenLimited, prompt: keyPrompt } = useKeyPrompt(statusQ)

  // While the key prompt is up, or a scoped token is simply missing a capability it was never
  // meant to have, the "lost connection" overlay must yield.
  const unreachable = !authLatched && !needsAuth && !scopedTokenLimited && failCount >= 3
  const version = statusQ.data?.version ? `v${statusQ.data.version}` : 'v0.0.0-dev'

  return (
    <TooltipProvider delayDuration={300}>
      {/* What this tab has revealed of blurred media (media-generation/nsfw-blur): above the routes, so it lasts while
          moving between chat and gallery, and is gone with the tab. */}
      <RevealSetProvider>
      <Shell status={statusQ.data} online={online} version={version}>
        <Suspense fallback={<ScreenFallback />}>
          <OnboardingGate shouldOnboard={shouldOnboard}>
          <Routes>
            <Route path="/onboarding" element={<OnboardingScreen />} />
            {/* Every /workspace* route sits under one Jev mode gate (ADR-434 (i)(1)) — declared
                once here so a route added later cannot quietly escape it. `/chat/:convId` stays
                OUTSIDE it on purpose: it is a standalone LAN share link, not a Workspace route,
                and its send path gets the daemon's own 409 instead. */}
            <Route element={<WorkspaceModeGate />}>
            <Route path="/workspace" element={<Navigate to="/workspace/chat" replace />} />
            <Route path="/workspace/chat" element={<WorkspaceScreen />} />
            <Route path="/workspace/chat/:convId" element={<WorkspaceScreen />} />
            {/* Code — Workspace's second mode, not a separate nav item. Generally available
                (ADR-280) — no longer gated behind an experimental-feature flag.
                Cut from the Android release (platform.ts): Code drives git + a coding-agent CLI
                over a checked-out repo, which is not a phone workflow. Gated HERE and not only
                on the sidebar's mode tab for the same reason routines are — a bookmarked or
                hand-typed URL must not be a backdoor around a hidden feature. It also catches
                the one in-app link we can't gate at its source: onboarding's Developer payoff
                hands off to `/workspace/code` (PayoffStep), which lands on Chat here instead.
                `undefined` (sysinfo still loading) renders the same chunk-loading spinner the
                Suspense boundary already shows, NOT a redirect — see useCodeFeatureEnabled's
                header for why guessing "disabled" for one frame would destroy a desktop deep
                link, while guessing "enabled" would briefly render Code on Android. */}
            <Route path="/workspace/code" element={<CodeGate><CodeHomeScreen /></CodeGate>} />
            <Route path="/workspace/code/:sessionId" element={<CodeGate><CodeSessionScreen /></CodeGate>} />
            {/* Routines — Workspace's THIRD mode (spec 20 §2.1), a peer of Chat/Code rather than
                nested under Code — moved off /workspace/code/routines/* so the mode switch and
                the URL agree about what's selected. `/routines/new` is declared before
                `/routines/:routineId` for readability only: React Router ranks the static
                "new" segment above the dynamic one regardless of declaration order, so the
                create page is never swallowed by the detail route.
                Experimental (Settings → Experimental), off by default: every one of these routes
                bounces to Chat until `routinesEnabled` is true, same "hidden, not just unlinked"
                treatment as ConversationSidebar's mode tab and Shell's nav badge — a bookmarked or
                hand-typed URL must not be a backdoor around the flag. */}
            <Route path="/workspace/routines" element={routinesEnabled ? <RoutinesPanel /> : <Navigate to="/workspace/chat" replace />} />
            <Route path="/workspace/routines/new" element={routinesEnabled ? <RoutineEditPage /> : <Navigate to="/workspace/chat" replace />} />
            <Route path="/workspace/routines/:routineId" element={routinesEnabled ? <RoutineEditPage /> : <Navigate to="/workspace/chat" replace />} />
            {/* No back-compat redirect from /workspace/code/routines/* — this feature was built
                and has lived entirely within this dev cycle, never shipped under the old path,
                so there is nothing external pointing at it to preserve. */}
            {/* Media — the gallery of every generated image and video (media-generation/gallery MGGL-W-001); the optional
                segment opens the viewer over the grid, one screen for both so the grid keeps its scroll. */}
            <Route path="/workspace/media/:mediaId?" element={<MediaGalleryScreen />} />
            {/* Back-compat: the old Workspace → Agent tab is gone; land on Chat instead. */}
            <Route path="/workspace/agent" element={<Navigate to="/workspace/chat" replace />} />
            <Route path="/workspace/agent/:convId" element={<Navigate to="/workspace/chat" replace />} />
            {/* Workspace's only mode while a Jev model is loaded (ADR-434 (b)), and a page beside
                chat while a Laya model is (ADR-443). Inside the gate so that reaching it with no text
                classification model loaded or in the library lands on Chat instead. */}
            <Route path={TEXT_CLASSIFICATION_PATH} element={<JevPlaygroundScreen />} />
            {/* Back-compat: the playground's URL before ADR-444, so a bookmark of it still lands there. */}
            <Route path={LEGACY_JEV_PATH} element={<Navigate to={TEXT_CLASSIFICATION_PATH} replace />} />
            </Route>
            {/* Back-compat: /chat → Workspace; /chat/:convId stays a standalone view
                so existing LAN share links (baked as /chat/<id>) keep working. */}
            <Route path="/chat" element={<Navigate to="/workspace/chat" replace />} />
            <Route path="/chat/:convId" element={<ChatScreen />} />
            {/* Skills: managed from within Customize; this route is just the create/edit page. */}
            <Route path="/skills/:skillId" element={<SkillEditPage />} />
            {/* Agents: managed from within Customize; this route is just the create/edit page. */}
            <Route path="/agents/:agentId" element={<AgentEditPage />} />
            <Route path="/models" element={<ModelsScreen />} />
            <Route path="/engines" element={<EnginesScreen />} />
            {/* Issue #211 follow-up: Monitor and Usage folded into Engines' own tabs, Developer
                into Customize's — these three redirects keep every pre-existing bookmark, doc
                link, and ADR-409 deep link resolving instead of 404ing to Workspace. */}
            <Route path="/monitor" element={<Navigate to="/engines?tab=monitor" replace />} />
            <Route path="/usage" element={<Navigate to="/engines?tab=usage" replace />} />
            <Route path="/developer" element={<Navigate to="/customize?tab=connect" replace />} />
            <Route path="/customize" element={<CustomizeScreen />} />
            <Route path="/settings" element={<SettingsScreen />} />
            <Route path="*" element={<Navigate to="/workspace/chat" replace />} />
          </Routes>
          </OnboardingGate>
        </Suspense>
      </Shell>
      </RevealSetProvider>
      {/* The app's one notification region: part of the app, so every screen and every rendering of App shows toasts. */}
      <Toaster />
      {/* Renders nothing until a Jev load actually has something to interrupt (ADR-434 (i)(3)).
          App-level because ModelDetailDialog closes itself in the same click that fires the load. */}
      <JevLoadConfirmHost />
      {keyPrompt}
      {unreachable && <UnreachableOverlay />}
    </TooltipProvider>
  )
}
