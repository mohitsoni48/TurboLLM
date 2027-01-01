import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Moon, Sun, Monitor, Save, ExternalLink, ShieldAlert, RefreshCw, Check, X, Loader2, AlertTriangle, SlidersHorizontal, Boxes, ShieldCheck, Wifi, Cpu, ChevronRight, FlaskConical, Mic, Sparkles } from 'lucide-react'
import { getPersonalization, savePersonalization, type Personalization } from '../lib/personas'
import { ScreenHeader } from '../components/common'
import { AppUpdateSettingsBlock } from '../components/AppUpdateControl'
import { Button } from '../components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../components/ui/collapsible'
import { cn } from '../lib/utils'
import { SETTINGS_STACK_GAP } from '../components/settings/settings-section'
import { useUiStore, type Theme } from '../stores/ui'
import {
  useComfyGate,
  useDaemonRestart,
  useHfTokenTest,
  useModelDirs,
  useModelMutations,
  useNetworkInfo,
  useSettings,
  useStatus,
  useTelemetryPreview,
  useTelemetryLog,
  useRegenerateMachineId,
  useAppUpdate,
  useEngines,
  useSysInfo,
} from '../lib/queries'
import { ModelDirs } from './models/ModelDirs'
import { ToolPermissionsSection } from './settings/ToolPermissionsSection'
import { CodeContextSection } from './settings/CodeContextSection'
import { CodeAgentSection } from './settings/CodeAgentSection'
import { useCodeFeatureEnabled } from '../lib/platform'
import { MemorySection } from './settings/MemorySection'
import { ExperimentalSection } from './settings/ExperimentalSection'
import { TurboLinkSection } from './settings/TurboLinkSection'
import { RemoteAccessSection } from './settings/RemoteAccessSection'
import { HardwareSection } from './settings/HardwareSection'
import { RetentionSection } from './settings/RetentionSection'
import { VoiceSection } from './settings/VoiceSection'
import { MediaGenerationSection } from '../media/MediaGenerationSection'
import { WorkflowsSection } from '../media/workflows/WorkflowsSection'
import { MediaStatusBlock } from '../media/MediaStatusBlock'
import { ComfyUiStartFields } from '../media/ComfyUiStartFields'
import { useMgenText } from '../media/mgen-strings'

import { ApiError, authHeaders, getAuthToken, track, type DaemonSettings, type DaemonSettingsPatch, type TelemetryLevel } from '../lib/api'
import { TELEMETRY_UI_ENABLED } from '../lib/flags'
import { useDocumentScroll } from '../lib/scroll-mode'
import { toast } from '../components/ui/sonner'
import { SETTING_DESCRIPTION_CLASS, SETTING_ROW_CLASS, SETTING_TITLE_CLASS } from '../components/SettingRow'

/** localStorage key for the client-only default thinking budget: -1 = unlimited
 *  (default), 0 = off, N>0 = a real sampler-enforced token cap — same key ChatScreen's
 *  and CodeComposer's own ThinkingBudgetSlider fall back to when a conversation/session
 *  has no per-entity value of its own yet. Supersedes the old boolean-only ADR-042 key. */
const THINKING_DEFAULT_KEY = 'tllm.thinkingBudget.default'
const THINKING_MAX_BUDGET = 16_000

/** localStorage key for the client-only "confirm before deleting a conversation"
 *  preference. When ON, deleting a conversation shows a confirmation dialog first;
 *  when OFF, deletes immediately. Default ON when unset. */
const CONFIRM_DELETE_KEY = 'tllm.confirmDeleteConversation'

/** A controlled numeric input that doesn't fight the user mid-edit. A raw
 *  `value={number}` with `Number(e.target.value) || min` snaps an emptied field
 *  straight back to a number, so you can't clear it to retype and every partial
 *  value gets clamped on each keystroke. This keeps a local text draft: the field
 *  may be empty or intermediate while focused, commits finite values up unclamped,
 *  and only clamps to [min,max] on blur / Enter. */
function NumberField({
  value,
  min,
  max,
  step,
  onCommit,
  className,
  ariaLabel,
}: {
  value: number
  min?: number
  max?: number
  step?: number
  onCommit: (n: number) => void
  className?: string
  ariaLabel?: string
}) {
  const [draft, setDraft] = useState(String(value))
  // Re-sync when the upstream value changes (settings load, programmatic update).
  useEffect(() => { setDraft(String(value)) }, [value])

  const clamp = (n: number) => {
    let v = n
    if (min != null) v = Math.max(min, v)
    if (max != null) v = Math.min(max, v)
    return v
  }

  return (
    <input
      type="number"
      inputMode="numeric"
      aria-label={ariaLabel}
      min={min}
      max={max}
      step={step}
      value={draft}
      onChange={(e) => {
        const raw = e.target.value
        setDraft(raw) // allow empty / partial input without snapping back
        if (raw.trim() === '') return
        const n = Number(raw)
        if (Number.isFinite(n)) onCommit(n) // commit unclamped so typing isn't fought
      }}
      onBlur={() => {
        const n = Number(draft)
        const next = draft.trim() === '' || !Number.isFinite(n) ? value : clamp(n)
        setDraft(String(next))
        onCommit(next)
      }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      className={className}
    />
  )
}

const clampN = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(n)))

/** window.location.hostname of a page the daemon trusts as the host itself (no key needed). */
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Settings categories for the two-pane layout. Each maps to one pane of sections. */
type CatId = 'general' | 'models' | 'voice' | 'tools' | 'network' | 'media_generation' | 'experimental' | 'system'

const SETTINGS_CATS: { id: CatId; label: string; icon: React.ElementType }[] = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'models', label: 'Models & loading', icon: Boxes },
  { id: 'voice', label: 'Voice', icon: Mic },
  { id: 'tools', label: 'Tools & safety', icon: ShieldCheck },
  { id: 'network', label: 'Network & sharing', icon: Wifi },
  // Its label is media generation's own string (mgen.settings.title), shown through its catalogue (MGEN-C-001, C-083).
  { id: 'media_generation', label: 'mgen.settings.title', icon: Sparkles },
  { id: 'experimental', label: 'Experimental', icon: FlaskConical },
  { id: 'system', label: 'System', icon: Cpu },
]

/** A labeled range slider with a live formatted value (mirrors the per-model Slider in
 *  ModelDetailDialog.tsx). */
function Slider({ label, hint, value, min, max, step, onChange, fmt }: {
  label: string; hint?: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; fmt?: (v: number) => string
}) {
  return (
    <div className="py-2">
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[14px] font-medium text-ink">{label}</span>
        <span className="font-mono text-[12px] text-muted">{fmt ? fmt(value) : value}</span>
      </div>
      {hint && <div className="mb-1.5 text-[12px] text-muted">{hint}</div>}
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
    </div>
  )
}

/** The main Save form's draft values as seeded from `settings` (same defaults as `dirty`). */
function draftsFrom(s: DaemonSettings) {
  return {
    ttl: s.idleTtlMinutes,
    vramHeadroom: s.vramHeadroomMb ?? 1024,
    port: s.port ?? 6996,
    autoTitle: s.autoGenerateTitles,
    openBrowser: s.openBrowserOnStart,
    autoLoad: s.autoLoadOnStart ?? false,
    showAllEngineModels: s.showAllEngineModels ?? false,
    defCtx: s.modelDefaults?.ctx ?? 8192,
    defNgl: s.modelDefaults?.ngl ?? 99,
    defImageMax: s.modelDefaults?.imageMaxTokens ?? 0,
    defMaxTokens: s.modelDefaults?.maxTokens ?? 0,
    defKvK: s.modelDefaults?.kvTypeK ?? '',
    defKvV: s.modelDefaults?.kvTypeV ?? '',
    telemetry: (s.telemetryLevel ?? 'off') as TelemetryLevel,
    lanBind: s.lanBind ?? false,
    requireApiKey: s.requireApiKey ?? true,
    comfyEnabled: s.comfyui?.enabled ?? false,
    comfyUrl: s.comfyui?.url ?? '',
    comfyReverseGate: s.comfyui?.reverseGate ?? false,
    gatewayAutoSwap: s.gateway?.autoSwap ?? true,
    gatewayKeepN: s.gateway?.keepN ?? 1,
  }
}

export function SettingsScreen() {
  // Issue #178: a long, plain list screen — the window scrolls it, not an inner box.
  useDocumentScroll()
  const { theme, setTheme, fontSize, setFontSize, hwBar, setHwBar } = useUiStore()
  const { query: settingsQ, save } = useSettings()
  const settings = settingsQ.data
  const modelDirsQ = useModelDirs()
  const modelDirsMut = useModelMutations()
  const modelDirs = modelDirsQ.data?.dirs ?? []
  const primaryModelDir = modelDirsQ.data?.primaryDir ?? ''

  const [ttl, setTtl] = useState<number>(60)
  const [vramHeadroom, setVramHeadroom] = useState<number>(1024)
  const [port, setPort] = useState<number>(6996)
  const [autoTitle, setAutoTitle] = useState(true)
  const [openBrowser, setOpenBrowser] = useState(true)
  const [autoLoad, setAutoLoad] = useState(false)
  const [showAllEngineModels, setShowAllEngineModels] = useState(false)
  const [defCtx, setDefCtx] = useState<number>(8192)
  const [defNgl, setDefNgl] = useState<number>(99)
  const [defImageMax, setDefImageMax] = useState<number>(0)
  const [defMaxTokens, setDefMaxTokens] = useState<number>(0)
  const [defKvK, setDefKvK] = useState('')
  const [defKvV, setDefKvV] = useState('')
  const [telemetry, setTelemetry] = useState<TelemetryLevel>('off')
  const [lanBind, setLanBind] = useState(false)
  const [requireApiKey, setRequireApiKey] = useState(true)
  const [comfyEnabled, setComfyEnabled] = useState(false)
  const [comfyUrl, setComfyUrl] = useState('')
  const [comfyReverseGate, setComfyReverseGate] = useState(false)
  const [gatewayAutoSwap, setGatewayAutoSwap] = useState(true)
  const [gatewayKeepN, setGatewayKeepN] = useState(1)
  // Client-only default thinking budget; default -1 (unlimited).
  const [thinkingBudget, setThinkingBudget] = useState<number>(() => {
    const v = localStorage.getItem(THINKING_DEFAULT_KEY)
    return v !== null ? Number(v) : -1
  })
  // Client-only "confirm before deleting a conversation" preference; default ON.
  const [confirmDelete, setConfirmDelete] = useState(() => localStorage.getItem(CONFIRM_DELETE_KEY) !== 'false')

  // Full-screen overlay while the daemon re-execs (spec 08 §2).
  const [restartOverlay, setRestartOverlay] = useState(false)

  // Active category for the two-pane settings layout. `?section=<category>` opens on that one: the chat's
  // microphone sends the user here for the Voice setup, and landing on General would leave them to find it.
  // Read from the router's location, which a link inside the app moves (window.location follows only a page load).
  const routeSearch = new URLSearchParams(useLocation().search)
  const wantedSection = routeSearch.get('section')
  const [activeCat, setActiveCat] = useState<CatId>(() => SETTINGS_CATS.find((c) => c.id === wantedSection)?.id ?? 'general')
  // A link to another category while Settings already shows (Settings > ComfyUI from elsewhere) selects it too.
  const [seenSection, setSeenSection] = useState(wantedSection)
  if (wantedSection !== seenSection) {
    setSeenSection(wantedSection)
    const wantedCat = SETTINGS_CATS.find((c) => c.id === wantedSection)?.id
    if (wantedCat) setActiveCat(wantedCat)
  }
  // Set by Settings > Media generation's "Open Settings > ComfyUI", or by a link naming `focus=comfyui` (a chat's setup
  // card, MGCH-C-040.2): the ComfyUI section takes focus when it shows.
  const [focusComfyUi, setFocusComfyUi] = useState(() => routeSearch.get('focus') === 'comfyui')
  const mgenText = useMgenText()

  // Whether the Code-only sections under "Tools & safety" render at all — see the gate there.
  const codeEnabled = useCodeFeatureEnabled()
  // The packaged Android app (bundledEnginesOnly — the same test the daemon uses) cannot restart
  // its daemon: it is the app's own once-per-process Node, so exiting it closes the whole app and
  // nothing brings it back. The daemon answers 501 there; don't offer the button. Termux keeps it.
  const inAndroidApp = !!useSysInfo().data?.bundledEnginesOnly

  // What each draft was last seeded with. Many sections save on their own (tokens, Experimental,
  // Memory, Remote access, …) and every such save swaps in a new `settings` object — so a
  // re-seed only overwrites a draft that still holds its last-seeded value. An unsaved edit
  // anywhere else on the page survives it. After this page's own Save, `sent` (the drafts as
  // they were sent) is the baseline instead: every draft still holding what was sent takes the
  // stored value (server clamps included), and one edited during the round trip keeps the edit.
  const seededRef = useRef<ReturnType<typeof draftsFrom> | null>(null)
  const seedDrafts = (s: DaemonSettings, sent?: ReturnType<typeof draftsFrom>) => {
    const prev = sent ?? seededRef.current
    const next = draftsFrom(s)
    seededRef.current = next
    const keep = <K extends keyof typeof next>(k: K) => (cur: (typeof next)[K]) => (!prev || cur === prev[k] ? next[k] : cur)
    setTtl(keep('ttl'))
    setVramHeadroom(keep('vramHeadroom'))
    setPort(keep('port'))
    setAutoTitle(keep('autoTitle'))
    setOpenBrowser(keep('openBrowser'))
    setAutoLoad(keep('autoLoad'))
    setShowAllEngineModels(keep('showAllEngineModels'))
    setDefCtx(keep('defCtx'))
    setDefNgl(keep('defNgl'))
    setDefImageMax(keep('defImageMax'))
    setDefMaxTokens(keep('defMaxTokens'))
    setDefKvK(keep('defKvK'))
    setDefKvV(keep('defKvV'))
    setTelemetry(keep('telemetry'))
    setLanBind(keep('lanBind'))
    setRequireApiKey(keep('requireApiKey'))
    setComfyEnabled(keep('comfyEnabled'))
    setComfyUrl(keep('comfyUrl'))
    setComfyReverseGate(keep('comfyReverseGate'))
    setGatewayAutoSwap(keep('gatewayAutoSwap'))
    setGatewayKeepN(keep('gatewayKeepN'))
  }

  useEffect(() => {
    if (settings) seedDrafts(settings)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings])

  // Persist the thinking budget immediately (no Save round-trip; it's client-only).
  useEffect(() => {
    localStorage.setItem(THINKING_DEFAULT_KEY, String(thinkingBudget))
  }, [thinkingBudget])

  // Persist the confirm-before-delete preference immediately (client-only).
  useEffect(() => {
    localStorage.setItem(CONFIRM_DELETE_KEY, confirmDelete ? 'true' : 'false')
  }, [confirmDelete])

  // Only the fields edited on this page: each draft against the value it was last seeded with
  // (seededRef). Save used to send every field as this tab last loaded it, and settings are not
  // refetched on focus (main.tsx), so a tab left open since before another tab or the CLI turned
  // "Require an API key" on (or LAN off, or moved the port) put the old value back with its next
  // unrelated Save. The daemon applies each field, and each member of modelDefaults, comfyui and
  // gateway, on its own (PATCH /api/v1/settings), so one left out keeps what is stored. The
  // daemon's host-only check (lanBind, requireApiKey, port) still judges the outcome, not the
  // fields named, so a non-host caller's Save is refused only for a host-only field it changed.
  const settingsPayload = (): DaemonSettingsPatch => {
    const base = seededRef.current
    const edited = <K extends keyof ReturnType<typeof draftsFrom>>(k: K, v: ReturnType<typeof draftsFrom>[K]) => !base || v !== base[k]
    const p: DaemonSettingsPatch = {}
    // Clamp defensively: NumberField commits unclamped while editing and only
    // snaps to range on blur, so guard the final ranges here too (spec 08 §2).
    if (edited('ttl', ttl)) p.idleTtlMinutes = clampN(ttl, 0, 1440)
    // 0 is the distinct "allow VRAM spill" opt-in (VRAM_HEADROOM_SPILL_MB), not a smaller safety
    // margin — clampN(v, 300, 2048) would otherwise clamp it up to 300 and silently discard it.
    if (edited('vramHeadroom', vramHeadroom)) p.vramHeadroomMb = vramHeadroom === 0 ? 0 : clampN(vramHeadroom, 300, 2048)
    if (edited('port', port)) p.port = clampN(port, 1024, 65535)
    if (edited('autoTitle', autoTitle)) p.autoGenerateTitles = autoTitle
    if (edited('openBrowser', openBrowser)) p.openBrowserOnStart = openBrowser
    if (edited('autoLoad', autoLoad)) p.autoLoadOnStart = autoLoad
    if (edited('showAllEngineModels', showAllEngineModels)) p.showAllEngineModels = showAllEngineModels
    if (edited('telemetry', telemetry)) p.telemetryLevel = telemetry
    if (edited('lanBind', lanBind)) p.lanBind = lanBind
    if (edited('requireApiKey', requireApiKey)) p.requireApiKey = requireApiKey
    const md: NonNullable<DaemonSettingsPatch['modelDefaults']> = {}
    if (edited('defCtx', defCtx)) md.ctx = Math.max(256, Math.round(defCtx))
    if (edited('defNgl', defNgl)) md.ngl = clampN(defNgl, 0, 99)
    if (edited('defImageMax', defImageMax)) md.imageMaxTokens = Math.max(0, Math.round(defImageMax))
    if (edited('defMaxTokens', defMaxTokens)) md.maxTokens = Math.max(0, Math.round(defMaxTokens))
    if (edited('defKvK', defKvK)) md.kvTypeK = defKvK
    if (edited('defKvV', defKvV)) md.kvTypeV = defKvV
    if (Object.keys(md).length) p.modelDefaults = md
    const cu: NonNullable<DaemonSettingsPatch['comfyui']> = {}
    if (edited('comfyEnabled', comfyEnabled)) cu.enabled = comfyEnabled
    if (edited('comfyUrl', comfyUrl)) cu.url = comfyUrl.trim()
    if (edited('comfyReverseGate', comfyReverseGate)) cu.reverseGate = comfyReverseGate
    if (Object.keys(cu).length) p.comfyui = cu
    const gw: NonNullable<DaemonSettingsPatch['gateway']> = {}
    if (edited('gatewayAutoSwap', gatewayAutoSwap)) gw.autoSwap = gatewayAutoSwap
    if (edited('gatewayKeepN', gatewayKeepN)) gw.keepN = clampN(gatewayKeepN, 1, 4)
    if (Object.keys(gw).length) p.gateway = gw
    return p
  }

  // The listener moved to a new port — hop the browser over once it's up.
  // Another port is another origin, with its own localStorage: a client off the host that sends a
  // saved API key lands there without it, and the new port asks for the key again (AuthGate). It
  // was not told so before the hop. Say it in the toast and leave time to read it. The key itself
  // is never carried over in the URL. A loopback page needs no key, so it hops as before.
  const followPort = (newPort: number, message: string) => {
    const keyStaysBehind = !!getAuthToken() && !LOOPBACK_HOSTNAMES.has(window.location.hostname)
    if (keyStaysBehind) {
      toast.success(`${message} This browser keeps the API key per port: paste it again on port ${newPort}.`, { duration: 6000 })
    } else {
      toast.success(message)
    }
    setTimeout(() => {
      const u = new URL(window.location.href)
      u.port = String(newPort)
      window.location.href = u.toString()
    }, keyStaysBehind ? 4500 : 1300)
  }

  const handleSave = () => {
    const sent: ReturnType<typeof draftsFrom> = {
      ttl, vramHeadroom, port, autoTitle, openBrowser, autoLoad, showAllEngineModels, defCtx, defNgl, defImageMax, defMaxTokens, defKvK, defKvV, telemetry,
      lanBind, requireApiKey, comfyEnabled, comfyUrl, comfyReverseGate, gatewayAutoSwap, gatewayKeepN,
    }
    save.mutate(settingsPayload(), {
      onSuccess: (res) => {
        seedDrafts(res, sent)
        const rb = res.rebind
        if (rb?.portChanged) {
          followPort(rb.port, `Port changed to ${rb.port} — reconnecting…`)
        } else if (rb) {
          // LAN-only change: applied in place, no restart, model stays loaded.
          toast.success(rb.lanBind ? 'LAN access enabled — applied (no restart needed)' : 'LAN access disabled — applied')
        } else {
          toast.success('Settings saved')
        }
      },
      onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not save settings.'),
    })
  }

  // Restart must persist pending changes FIRST — otherwise a port/LAN toggle the user
  // just flipped is lost and the re-exec'd daemon comes back on the old config.
  // Except a port change: that save already moves the live daemon to the new port, in place, as
  // Save does. The restart overlay polls and reloads this page's own origin, which nothing listens
  // on any more, and it cannot poll the new port instead (another port is another origin, and
  // /api/* answers no cross-origin read from it). A restart would also race that move. So the page
  // follows the port like Save, and the daemon is not restarted: the change needed none.
  const requestRestart = () => {
    save.mutate(settingsPayload(), {
      onSuccess: (res) => {
        const rb = res.rebind
        if (rb?.portChanged) followPort(rb.port, `Port changed to ${rb.port}: applied without a restart. Reconnecting…`)
        else setRestartOverlay(true)
      },
      onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not save settings before restart.'),
    })
  }

  // The daemon-settings draft is dirty when any tracked field diverges from the
  // loaded settings. Drives the single sticky Save bar (Personalization and the HF
  // token keep their own save actions and are intentionally excluded here).
  const dirty =
    !!settings &&
    (ttl !== settings.idleTtlMinutes ||
      vramHeadroom !== (settings.vramHeadroomMb ?? 1024) ||
      port !== (settings.port ?? 6996) ||
      autoTitle !== settings.autoGenerateTitles ||
      openBrowser !== settings.openBrowserOnStart ||
      autoLoad !== (settings.autoLoadOnStart ?? false) ||
      showAllEngineModels !== (settings.showAllEngineModels ?? false) ||
      defCtx !== (settings.modelDefaults?.ctx ?? 8192) ||
      defNgl !== (settings.modelDefaults?.ngl ?? 99) ||
      defImageMax !== (settings.modelDefaults?.imageMaxTokens ?? 0) ||
      defMaxTokens !== (settings.modelDefaults?.maxTokens ?? 0) ||
      defKvK !== (settings.modelDefaults?.kvTypeK ?? '') ||
      defKvV !== (settings.modelDefaults?.kvTypeV ?? '') ||
      telemetry !== (settings.telemetryLevel ?? 'off') ||
      lanBind !== (settings.lanBind ?? false) ||
      requireApiKey !== (settings.requireApiKey ?? true) ||
      comfyEnabled !== (settings.comfyui?.enabled ?? false) ||
      comfyUrl.trim() !== (settings.comfyui?.url ?? '') ||
      comfyReverseGate !== (settings.comfyui?.reverseGate ?? false) ||
      gatewayAutoSwap !== (settings.gateway?.autoSwap ?? true) ||
      gatewayKeepN !== (settings.gateway?.keepN ?? 1))

  return (
    <div className="w-full px-4 py-6 md:px-6">
      <ScreenHeader title="Settings" description="Configure TurboLLM behavior and appearance." />

      {restartOverlay && <RestartOverlay onDismiss={() => setRestartOverlay(false)} />}

      {/* Two-pane on desktop; below md the rail stacks above the content as a
          horizontal, scrollable tab strip (same pattern as Customize). */}
      <div className="relative flex flex-col gap-4 md:flex-row md:gap-6">
        {/* Category nav: vertical rail at md+, horizontal scroller on mobile. */}
        <nav data-testid="settings.sidebar" className="shrink-0 md:w-44">
          {/* Wraps below md rather than scrolling: the three pills need ~430px, so on a 360px
              phone "Tools & safety" was cut to "Tools &" at the screen edge with nothing marking
              the strip as scrollable — a whole settings category you had to guess was there
              (QA_UX_REPORT.md F-05). Three short pills wrap onto two lines and are simply all
              visible; at md+ the rail is a vertical column as before. */}
          <div className="flex flex-wrap gap-1 pb-1 md:flex-col md:flex-nowrap md:pb-0">
            {SETTINGS_CATS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                data-testid={`settings.category.${id}`}
                onClick={() => { track('settings', 'switch_settings_tab'); setFocusComfyUi(false); setActiveCat(id) }}
                className={cn(
                  'flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-left text-[13px] font-medium transition-colors md:w-full',
                  activeCat === id ? 'bg-accent/12 text-accent' : 'text-muted hover:text-ink',
                )}
              >
                <Icon size={15} className="shrink-0" aria-hidden="true" />
                {id === 'media_generation' ? mgenText(label) : label}
              </button>
            ))}
          </div>
        </nav>

        {/* Content pane: only the active category's sections */}
        <div data-testid="settings.content" className={cn('min-w-0 flex-1 flex flex-col', SETTINGS_STACK_GAP)}>
          {activeCat === 'general' && (
            <>
              {/* Theme */}
              <section className="rounded-lg border border-border bg-panel p-4">
                <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-faint">Appearance</h2>
                {/* The reference row of the settings row layout (SettingRow.tsx, MGEN-C-009.4). */}
                <div data-testid="settings.general.theme_row" className={SETTING_ROW_CLASS}>
                  <div>
                    <div data-part="title" className={SETTING_TITLE_CLASS}>Theme</div>
                    <div data-part="description" className={SETTING_DESCRIPTION_CLASS}>Choose light, dark, or follow your system setting</div>
                  </div>
                  <div data-part="control" className="flex overflow-hidden rounded-lg border border-border">
                    {([
                      { value: 'light', label: 'Light', Icon: Sun },
                      { value: 'system', label: 'System', Icon: Monitor },
                      { value: 'dark', label: 'Dark', Icon: Moon },
                    ] as { value: Theme; label: string; Icon: React.ElementType }[]).map(({ value, label, Icon }) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => { track('settings', 'set_theme'); setTheme(value) }}
                        className="flex items-center gap-1.5 px-3 py-2 text-[13px] transition-colors"
                        style={{
                          background: theme === value ? 'var(--accent)' : 'transparent',
                          color: theme === value ? 'var(--on-accent)' : 'var(--muted)',
                        }}
                      >
                        <Icon size={14} />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Font size: same Slider component as VRAM headroom (Models & loading →
                    Advanced), scales the whole app's type via --font-scale (index.css). */}
                <div className="border-t border-border pt-3">
                  <Slider
                    label="Font size"
                    hint="Scale text across the whole app"
                    value={fontSize}
                    min={85}
                    max={130}
                    step={5}
                    onChange={setFontSize}
                    fmt={(v) => `${v}%`}
                  />
                </div>

                {/* Default thinking budget: client-only, default unlimited. Real sampler-enforced
                    token cap (thinking_budget_tokens), not just on/off — see ThinkingBudgetSlider. */}
                <div className="mt-2 border-t border-border pt-3">
                  <Slider
                    label="Thinking budget by default"
                    hint="How much a reasoning model may think before answering in new chats/sessions (you can adjust it per chat or session). 0 = answer directly, faster."
                    value={thinkingBudget < 0 ? THINKING_MAX_BUDGET : Math.min(thinkingBudget, THINKING_MAX_BUDGET)}
                    min={0}
                    max={THINKING_MAX_BUDGET}
                    step={500}
                    onChange={(v) => setThinkingBudget(v >= THINKING_MAX_BUDGET ? -1 : v)}
                    fmt={(v) => (v >= THINKING_MAX_BUDGET ? 'Unlimited' : v === 0 ? 'Off' : `${v.toLocaleString()} tokens`)}
                  />
                </div>

                {/* Confirm before deleting a conversation: client-only, default ON. */}
                <label className="flex cursor-pointer items-center justify-between border-t border-border py-2 pt-3">
                  <div>
                    <div className="text-[14px] font-medium text-ink">Confirm before deleting a conversation</div>
                    <div className="text-[12px] text-muted">Ask for confirmation before a conversation is deleted. Off = delete immediately with no prompt.</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={confirmDelete}
                    onChange={(e) => setConfirmDelete(e.target.checked)}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </label>

                {/* Show hardware monitor (ADR-383): persisted client-side (tllm.hwBar), ON by
                    default. The Shell's bar self-gates on it, and the daemon's sampler
                    idle-stops 6 s after the last subscriber leaves - so turning this off costs
                    the box nothing. */}
                <label className="flex cursor-pointer items-center justify-between border-t border-border py-2 pt-3">
                  <div>
                    <div className="text-[14px] font-medium text-ink">Show hardware monitor</div>
                    <div className="text-[12px] text-muted">Show live CPU, RAM and GPU/VRAM usage in a bar on every screen. Live detail is in the System section below.</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={hwBar}
                    onChange={(e) => setHwBar(e.target.checked)}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </label>
              </section>

              {/* Personalization */}
              <PersonalizationSection />

              {/* Auto-memory (Release 3) — its ORIGINAL location, unchanged. Only unlocked when
                  Settings → Experimental's Memory row is on (2026-07-14): visibility here AND
                  whether extraction actually runs (chat-routes.ts) both gate on that same flag,
                  not just this section's own "remember facts" toggle underneath it. */}
              {settings?.experimental?.memory && <MemorySection />}

              {/* Chat */}
              <section className="rounded-lg border border-border bg-panel p-4">
                <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-faint">Chat</h2>

                <label className="flex cursor-pointer items-center justify-between py-2">
                  <div>
                    <div className="text-[14px] font-medium text-ink">Auto-generate chat titles</div>
                    <div className="text-[12px] text-muted">Uses the model to create a title after the first exchange</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoTitle}
                    onChange={(e) => setAutoTitle(e.target.checked)}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </label>
              </section>

              {/* Startup */}
              <section className="rounded-lg border border-border bg-panel p-4">
                <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-faint">Startup</h2>

                <label className="flex cursor-pointer items-center justify-between py-2">
                  <div>
                    <div className="text-[14px] font-medium text-ink">Open browser on start</div>
                    <div className="text-[12px] text-muted">Automatically open the UI when the daemon starts</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={openBrowser}
                    onChange={(e) => setOpenBrowser(e.target.checked)}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between py-2">
                  <div>
                    <div className="text-[14px] font-medium text-ink">Auto-load last model</div>
                    <div className="text-[12px] text-muted">Reload the last-used model automatically when the daemon starts</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoLoad}
                    onChange={(e) => setAutoLoad(e.target.checked)}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </label>
              </section>
            </>
          )}

          {activeCat === 'models' && (
            <>
              {/* Engine — idle timeout (primary) */}
              <section className="rounded-lg border border-border bg-panel p-4">
                <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-faint">Engine</h2>

                <div className="flex items-center justify-between py-2">
                  <div>
                    <div className="text-[14px] font-medium text-ink">Idle timeout</div>
                    <div className="text-[12px] text-muted">Unload model after this many minutes of inactivity (0 = never)</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <NumberField
                      value={ttl}
                      min={0}
                      max={1440}
                      onCommit={setTtl}
                      ariaLabel="Idle timeout in minutes"
                      className="w-20 rounded-md border border-border bg-bg px-2 py-1 text-right text-[13px] text-ink outline-none"
                    />
                    <span className="text-[12px] text-muted">min</span>
                  </div>
                </div>

                <label className="flex cursor-pointer items-center justify-between py-2">
                  <div>
                    <div className="text-[14px] font-medium text-ink">Show models for every engine</div>
                    <div className="text-[12px] text-muted">
                      List every model, not only those the selected engine can run. A model still loads only on the
                      selected engine, and shows that engine&apos;s error if it can&apos;t run it
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={showAllEngineModels}
                    onChange={(e) => setShowAllEngineModels(e.target.checked)}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </label>
              </section>

              {/* Model Defaults — context length (primary) */}
              <section className="rounded-lg border border-border bg-panel p-4">
                <h2 className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-faint">Model Defaults</h2>
                <p className="mb-3 text-[12px] text-muted">
                  Applied the first time a model is loaded. A model's own saved settings always
                  override these.
                </p>

                <div className="flex items-center justify-between py-2">
                  <div>
                    <div className="text-[14px] font-medium text-ink">Context length</div>
                    <div className="text-[12px] text-muted">Default context window, capped at each model's native max</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <NumberField
                      value={defCtx}
                      min={256}
                      step={512}
                      onCommit={setDefCtx}
                      ariaLabel="Default context length"
                      className="w-24 rounded-md border border-border bg-bg px-2 py-1 text-right text-[13px] text-ink outline-none"
                    />
                    <span className="text-[12px] text-muted">tok</span>
                  </div>
                </div>
              </section>

              {/* Gateway intelligence (v0.6.0) */}
              <GatewaySection
                autoSwap={gatewayAutoSwap}
                setAutoSwap={setGatewayAutoSwap}
                keepN={gatewayKeepN}
                setKeepN={setGatewayKeepN}
              />

              {/* Models — folders */}
              <ModelDirs dirs={modelDirs} primaryDir={primaryModelDir} mut={modelDirsMut} />

              {/* Models — Hugging Face token (spec 10 §4) */}
              <HfTokenSection tokenSet={settings?.hfTokenSet ?? false} onSaved={() => void settingsQ.refetch()} />

              {/* GitHub token (rate limit for branch lookups) */}
              <GitHubTokenSection tokenSet={settings?.ghTokenSet ?? false} onSaved={() => void settingsQ.refetch()} />

              {/* Advanced — expert knobs, collapsed by default (auto-first) */}
              <Collapsible className="rounded-lg border border-border bg-panel p-4">
                <CollapsibleTrigger className="group flex w-full items-center gap-2 text-left">
                  <ChevronRight size={14} className="shrink-0 text-faint transition-transform group-data-[state=open]:rotate-90" />
                  <h2 className="text-[13px] font-semibold uppercase tracking-wide text-faint">Advanced</h2>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="mt-3 border-t border-border pt-1">
                    <Slider
                      label="VRAM headroom"
                      hint={
                        vramHeadroom === 0
                          ? "VRAM spill allowed. For MoE models, auto-tune will keep moving experts onto the GPU past this point as long as it measures a real speed gain — even if that spills the model into slower shared memory. Drag right to restore a safety margin. Automatic loads keep llama.cpp's own 1 GB margin."
                          : "VRAM to keep free during auto-tune and when llama.cpp's auto-fit places a model you haven't tuned, so a later app switch or render job doesn't spill the model into slower shared memory. Drag all the way to the left to instead let auto-tune spill on purpose for more speed."
                      }
                      value={vramHeadroom}
                      min={0}
                      max={2048}
                      step={1}
                      // Snaps straight from 300 to 0 — 0 is a distinct "allow VRAM spill" opt-in
                      // (VRAM_HEADROOM_SPILL_MB), not a smaller safety margin, so 1–299 isn't a
                      // real intermediate value: only the literal minimum position drops to 0.
                      onChange={(v) => setVramHeadroom(v === 0 ? 0 : Math.max(300, v))}
                      fmt={(v) => (v === 0 ? '0 MB — spill allowed' : v >= 1024 ? `${(v / 1024).toFixed(1)} GB` : `${v} MB`)}
                    />
                  </div>

                  <div className="flex items-center justify-between border-t border-border py-2">
                    <div>
                      <div className="text-[14px] font-medium text-ink">GPU layers</div>
                      <div className="text-[12px] text-muted">Layers to offload to the GPU. At 99, a separate NVIDIA or AMD GPU lets llama.cpp fit the model; any other value is used as is for models you haven't tuned. Ignored on CPU-only machines.</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <NumberField
                        value={defNgl}
                        min={0}
                        max={99}
                        onCommit={setDefNgl}
                        ariaLabel="Default GPU layers"
                        className="w-20 rounded-md border border-border bg-bg px-2 py-1 text-right text-[13px] text-ink outline-none"
                      />
                    </div>
                  </div>

                  <KvTypeDefaults k={defKvK} v={defKvV} setK={setDefKvK} setV={setDefKvV} />

                  <div className="flex items-center justify-between border-t border-border py-2">
                    <div>
                      <div className="text-[14px] font-medium text-ink">Image max tokens</div>
                      <div className="text-[12px] text-muted">Per-image token budget for vision models (0 = engine default)</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <NumberField
                        value={defImageMax}
                        min={0}
                        step={256}
                        onCommit={setDefImageMax}
                        ariaLabel="Image max tokens"
                        className="w-24 rounded-md border border-border bg-bg px-2 py-1 text-right text-[13px] text-ink outline-none"
                      />
                      <span className="text-[12px] text-muted">tok</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-border py-2">
                    <div>
                      <div className="text-[14px] font-medium text-ink">Max response tokens</div>
                      <div className="text-[12px] text-muted">Hard cap on tokens generated per reply (0 = unlimited). Also caps Claude Code / API requests.</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <NumberField
                        value={defMaxTokens}
                        min={0}
                        step={256}
                        onCommit={setDefMaxTokens}
                        ariaLabel="Max response tokens"
                        className="w-24 rounded-md border border-border bg-bg px-2 py-1 text-right text-[13px] text-ink outline-none"
                      />
                      <span className="text-[12px] text-muted">tok</span>
                    </div>
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </>
          )}

          {activeCat === 'voice' && <VoiceSection />}

          {activeCat === 'tools' && (
            <>
              {/* Tool permissions — moved here from Developer. */}
              <ToolPermissionsSection />

              {/* Both of these exist only to serve Code, which is cut from the Android release
                  (platform.ts) — so they go with it rather than sitting here configuring a
                  feature with no way to reach it. `=== true` (not truthy) keeps them out of the
                  window where sysinfo hasn't answered: appearing a beat late on desktop beats
                  flashing them onto the Android app. "Tool permissions" above stays on every
                  platform — it governs the chat/agent tool gate, not Code. */}
              {codeEnabled === true && (
                <>
                  {/* Code's AGENTS.md-style standing-context candidate lists. */}
                  <CodeContextSection />

                  {/* Which coding agent new Code sessions launch with. */}
                  <CodeAgentSection />
                </>
              )}
            </>
          )}

          {activeCat === 'network' && (
            <>
              {/* Network (spec 08 §2) */}
              <NetworkSection lanBind={lanBind} setLanBind={setLanBind} requireApiKey={requireApiKey} setRequireApiKey={setRequireApiKey} port={port} setPort={setPort} inAndroidApp={inAndroidApp} />

              {/* ComfyUI GPU coordination */}
              <ComfyUiSection
                enabled={comfyEnabled}
                setEnabled={setComfyEnabled}
                gatePath={settings?.comfyui?.gatePath ?? ''}
                url={comfyUrl}
                setUrl={setComfyUrl}
                reverseGate={comfyReverseGate}
                setReverseGate={setComfyReverseGate}
                takeFocus={focusComfyUi}
              />

              {/* Turbo Link (ADR-376): mint scoped tokens for other machines + manage
                  machines this one has linked to. Only unlocked when Settings → Experimental's
                  Turbo Link row is on — the same two-layer shape MemorySection follows above,
                  and the same one the daemon enforces (link/gate.ts), so a machine with the
                  flag off has no way to reach the surface AND refuses it on the wire. */}
              {settings?.experimental?.turboLink && <TurboLinkSection />}

              {/* Remote access (ADR-422): reach this machine's chat from somewhere else.
                  Same two-layer shape as Turbo Link just above — unlocked only when
                  Settings → Experimental's Remote access row is on. */}
              {settings?.experimental?.remoteAccess && <RemoteAccessSection />}
            </>
          )}

          {activeCat === 'media_generation' && (
            <>
              <MediaGenerationSection onOpenComfyUi={() => { setActiveCat('network'); setFocusComfyUi(true) }} />
              <WorkflowsSection />
            </>
          )}

          {activeCat === 'experimental' && (
            <>
              {/* Memory, Code, Cloud Launch/RunPod — three master on/off rows. Memory's OWN
                  settings (the "remember facts" toggle + facts list) stay in General — this is
                  only the unlock switch, see PersonalizationSection's neighboring block above
                  where MemorySection actually renders. */}
              <ExperimentalSection />
            </>
          )}

          {activeCat === 'system' && (
            <>
              {/* Hardware: static specs + live gauges with ~60 s sparklines (ADR-383). */}
              <HardwareSection />

              {/* Data retention: the daemon's daily sweep of old usage rows and routine runs. */}
              <RetentionSection />

              {/* Privacy & telemetry (spec 09 §5) — hidden for MVP launch (ADR-041);
                  no telemetry uploader ships yet. Re-enable via flags.ts when it does. */}
              {TELEMETRY_UI_ENABLED && <PrivacySection level={telemetry} setLevel={setTelemetry} />}

              {/* Advanced (spec 08 §2): daemon restart */}
              {!inAndroidApp && <AdvancedSection onRestart={requestRestart} />}

              {/* About + app self-update check (F-006) */}
              <AboutSection />

              {/* Help */}
              <HelpSection />
            </>
          )}

          {/* Unified sticky Save bar — only for daemon-settings draft changes.
              Issue #178: this screen now scrolls the DOCUMENT, so the bar sticks against the
              viewport rather than against `main`'s old inner scrollport — and on mobile a plain
              `bottom-0` would park it underneath MobileNav. `--tllm-mobile-nav-h` is that bar's
              height below md while document-scrolling, and 0px everywhere else (index.css).
              + var(--tllm-hw-bar-h): with the ADR-383 status bar mounted in the Shell, the
              document's bottom edge now sits ABOVE that bar too — issue #178's exact failure
              mode (a sticky bar parked under another bar) if this offset is not added. */}
          {dirty && (
            <div className="sticky bottom-[calc(var(--tllm-mobile-nav-h)+var(--tllm-hw-bar-h))] z-20 -mx-4 mt-2 flex items-center justify-between border-t border-border bg-panel px-4 py-3 md:-mx-6 md:px-6">
              <span className="text-[13px] text-muted">Unsaved changes</span>
              <Button onClick={() => { track('settings', 'save_settings'); handleSave() }} disabled={save.isPending || settingsQ.isLoading}>
                <Save size={14} />
                {save.isPending ? 'Saving…' : 'Save settings'}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ── TurboLLM Expert (spec 08 §2): launch an in-app expert chat ─────────────────

// ── ComfyUI GPU coordination (push) ───────────────────────────────────────────
// ComfyUI and the LLM engine both want the GPU's VRAM. A one-time-installed ComfyUI
// node tells TurboLLM the instant a render starts/ends — TurboLLM unloads the model +
// blocks loads while ComfyUI runs, then reloads it. Event-driven; no polling.

function ComfyUiSection({
  enabled,
  setEnabled,
  gatePath,
  url,
  setUrl,
  reverseGate,
  setReverseGate,
  takeFocus,
}: {
  enabled: boolean
  setEnabled: (v: boolean) => void
  gatePath: string
  url: string
  setUrl: (v: string) => void
  reverseGate: boolean
  setReverseGate: (v: boolean) => void
  /** Focus the section once it shows (reached from Settings > Media generation's setup, MGEN-C-002.3). */
  takeFocus: boolean
}) {
  const sectionRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (takeFocus) sectionRef.current?.focus()
  }, [takeFocus])
  const { data: status } = useStatus()
  const { install, uninstall } = useComfyGate()
  const [path, setPath] = useState('')
  const cu = status?.comfyui
  const installed = !!gatePath
  // The custom_nodes dir the node lives in (gatePath is …/custom_nodes/turbollm_gate).
  const customNodesDir = gatePath.replace(/[\\/]turbollm_gate[\\/]?$/, '')

  const doInstall = (p: string) => {
    if (!p.trim()) {
      toast.error('Enter the path to your ComfyUI folder first.')
      return
    }
    track('settings', 'install_comfyui_gate')
    install.mutate(p.trim(), {
      onSuccess: (r) => {
        toast.success(`Gate installed at ${r.path}. ${r.note ?? ''}`.trim())
        setPath('')
      },
      onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not install the gate node.'),
    })
  }
  const doUninstall = () => {
    track('settings', 'uninstall_comfyui_gate')
    uninstall.mutate(undefined, {
      onSuccess: () => toast.success('ComfyUI gate removed.'),
      onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not remove the gate node.'),
    })
  }

  // Live one-liner reflecting the daemon's actual gate state (only once enabled).
  const live = (() => {
    if (!cu?.enabled) return null
    if (!cu.installed) return { color: 'var(--muted)', text: 'Install the gate node in ComfyUI to activate this.' }
    if (cu.held) return { color: 'var(--warn)', text: 'ComfyUI is rendering — the model is unloaded and loads are paused.' }
    if (cu.lastSignalAgoMs == null) return { color: 'var(--muted)', text: 'Installed. Restart ComfyUI, then run a job to connect.' }
    return { color: 'var(--ok)', text: `ComfyUI idle — connected (last signal ${Math.round(cu.lastSignalAgoMs / 1000)}s ago).` }
  })()

  return (
    <section ref={sectionRef} tabIndex={-1} data-testid="settings.comfyui.section" className="rounded-lg border border-border bg-panel p-4 outline-none">
      <h2 className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-faint">ComfyUI</h2>
      {/* Media generation's status, live (MGEN-C-080). */}
      <MediaStatusBlock />
      <p className="mb-3 text-[12px] text-muted">
        Share the GPU with ComfyUI. The instant ComfyUI starts a render, TurboLLM unloads its
        model and pauses new loads so they don't fight over VRAM — then reloads the model when
        ComfyUI's queue is empty. This needs a small one-time setup node installed in ComfyUI.
      </p>

      <label className="flex cursor-pointer items-center justify-between py-2">
        <div>
          <div className="text-[14px] font-medium text-ink">Pause for ComfyUI</div>
          <div className="text-[12px] text-muted">Unload the model and block loads while ComfyUI renders (Save to apply)</div>
        </div>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          className="h-4 w-4 accent-[var(--accent)]"
        />
      </label>

      {enabled && (
        <div className="mt-2 flex flex-col gap-3 border-t border-border pt-3">
          <div className="text-[13px] font-medium text-ink">One-time setup</div>

          {installed ? (
            <>
              <div className="text-[12px] text-muted">
                <span className="inline-flex items-center gap-1.5 text-ink">
                  <Check size={13} style={{ color: 'var(--ok)' }} /> Gate installed
                </span>
                <div className="mt-1 break-all font-mono text-[11px] text-faint">{gatePath}</div>
              </div>
              {cu?.installedVersion != null && cu.installedVersion < (cu.currentVersion ?? Infinity) && (
                <div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2"
                  style={{ borderColor: 'var(--warn)', background: 'color-mix(in srgb, var(--warn) 10%, transparent)' }}>
                  <span className="inline-flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--warn)' }}>
                    <AlertTriangle size={13} />
                    Update available — node v{cu.installedVersion} → v{cu.currentVersion}
                  </span>
                  <Button size="sm" onClick={() => doInstall(customNodesDir)} disabled={install.isPending}>
                    {install.isPending ? <Loader2 size={13} className="animate-spin" /> : 'Update node'}
                  </Button>
                </div>
              )}
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => doInstall(customNodesDir)} disabled={install.isPending}>
                  {install.isPending ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                  Reinstall / update
                </Button>
                <Button variant="outline" size="sm" onClick={doUninstall} disabled={uninstall.isPending}>
                  {uninstall.isPending ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />}
                  Remove
                </Button>
              </div>
              <div className="text-[12px] text-faint">Restart ComfyUI after installing or updating for the gate to take effect.</div>
            </>
          ) : (
            <>
              <div className="text-[12px] text-muted">
                Enter your ComfyUI folder (the one containing <span className="font-mono">custom_nodes</span>), or the
                <span className="font-mono"> custom_nodes</span> folder itself. TurboLLM writes the gate node there, wired to this daemon.
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  type="text"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  placeholder="e.g. D:\\ComfyUI_windows_portable\\ComfyUI"
                  spellCheck={false}
                  autoComplete="off"
                  onKeyDown={(e) => { if (e.key === 'Enter') doInstall(path) }}
                  className="flex-1 rounded-md border border-border bg-bg px-2 py-1.5 font-mono text-[12px] text-ink outline-none"
                />
                <Button size="sm" onClick={() => doInstall(path)} disabled={install.isPending || !path.trim()}>
                  {install.isPending ? <Loader2 size={13} className="animate-spin" /> : 'Install gate'}
                </Button>
              </div>
            </>
          )}

          {/* Reverse gate (F-011): the symmetric direction — when TurboLLM loads a model
              it first asks ComfyUI to drop its VRAM, so whichever app the user is driving
              wins the GPU. Needs ComfyUI's URL to reach its native /free endpoint. */}
          <div className="flex flex-col gap-3 border-t border-border pt-3">
            <label className="flex cursor-pointer items-center justify-between">
              <div>
                <div className="text-[13px] font-medium text-ink">Free ComfyUI when TurboLLM loads</div>
                <div className="text-[12px] text-muted">
                  Before loading a model, tell ComfyUI to unload its VRAM (Save to apply)
                </div>
              </div>
              <input
                type="checkbox"
                checked={reverseGate}
                onChange={(e) => setReverseGate(e.target.checked)}
                className="h-4 w-4 accent-[var(--accent)]"
              />
            </label>
            {reverseGate && (
              <div className="flex flex-col gap-1.5">
                <div className="text-[12px] text-muted">
                  ComfyUI's address — TurboLLM calls its <span className="font-mono">/free</span> endpoint here.
                </div>
                <input
                  type="text"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="http://127.0.0.1:8188"
                  spellCheck={false}
                  autoComplete="off"
                  className="rounded-md border border-border bg-bg px-2 py-1.5 font-mono text-[12px] text-ink outline-none"
                />
              </div>
            )}
          </div>

          {live && (
            <div className="flex items-center gap-2 border-t border-border pt-3 text-[12px] text-muted">
              <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: live.color }} />
              {live.text}
            </div>
          )}
        </div>
      )}

      {/* How media generation starts a stopped ComfyUI on this computer (MGEN-C-003). */}
      <ComfyUiStartFields />
    </section>
  )
}

// ── Gateway intelligence (v0.6.0): auto model-swap + keep-N pool ─────────────

function GatewaySection({
  autoSwap,
  setAutoSwap,
  keepN,
  setKeepN,
}: {
  autoSwap: boolean
  setAutoSwap: (v: boolean) => void
  keepN: number
  setKeepN: (v: number) => void
}) {
  return (
    <section className="rounded-lg border border-border bg-panel p-4">
      <h2 className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-faint">Gateway</h2>
      <p className="mb-3 text-[12px] text-muted">
        Controls how the OpenAI / Anthropic gateway handles the <code className="font-mono">model</code> field.
        Auto-swap loads the requested model on demand; keep-N holds multiple models hot simultaneously.
      </p>

      <label className="flex cursor-pointer items-center justify-between py-2">
        <div>
          <div className="text-[14px] font-medium text-ink">Auto model-swap</div>
          <div className="text-[12px] text-muted">Auto-load the model named in each API request (Save to apply)</div>
        </div>
        <input
          type="checkbox"
          checked={autoSwap}
          onChange={(e) => setAutoSwap(e.target.checked)}
          className="h-4 w-4 accent-[var(--accent)]"
        />
      </label>

      <div className="flex items-center justify-between py-2">
        <div>
          <div className="text-[14px] font-medium text-ink">Keep-N models loaded</div>
          <div className="text-[12px] text-muted">Max simultaneous hot models (1 = pure swap, 2–4 = pool with LRU eviction)</div>
        </div>
        <NumberField
          value={keepN}
          min={1}
          max={4}
          onCommit={setKeepN}
          ariaLabel="Keep-N models"
          className="w-16 rounded-md border border-border bg-bg px-2 py-1 text-right text-[13px] text-ink outline-none"
        />
      </div>
    </section>
  )
}

// ── Network (spec 08 §2): LAN expose toggle ───────────────────────────────────

function NetworkSection({
  lanBind,
  setLanBind,
  requireApiKey,
  setRequireApiKey,
  port,
  setPort,
  inAndroidApp,
}: {
  lanBind: boolean
  setLanBind: (v: boolean) => void
  requireApiKey: boolean
  setRequireApiKey: (v: boolean) => void
  port: number
  setPort: (v: number) => void
  inAndroidApp: boolean
}) {
  // hasApiKey + the reachable LAN URL come from the daemon (server-derived IP/port).
  const { data: net } = useNetworkInfo()
  const lanUrl = net?.lanUrl ?? ''
  const hasApiKey = net?.hasApiKey ?? false

  return (
    <section className="rounded-lg border border-border bg-panel p-4">
      <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-faint">Network</h2>

      {/* No Port row in the packaged Android app: it pins 7000 (its --port, WebView URL and native
          calls), and its WebView refuses the hop to any other 127.0.0.1 port, so a change would
          strand the page on a daemon that has moved away. The LAN toggle keeps the bound port. */}
      {!inAndroidApp && (
        <div className="flex items-center justify-between py-2">
          <div>
            <div className="text-[14px] font-medium text-ink">Port</div>
            <div className="text-[12px] text-muted">Port the daemon listens on (1024–65535)</div>
          </div>
          <NumberField
            value={port}
            min={1024}
            max={65535}
            onCommit={setPort}
            ariaLabel="Daemon port"
            className="w-24 rounded-md border border-border bg-bg px-2 py-1 text-right text-[13px] text-ink outline-none"
          />
        </div>
      )}

      <label className="flex cursor-pointer items-center justify-between py-2">
        <div>
          <div className="text-[14px] font-medium text-ink">Expose on local network (LAN)</div>
          <div className="text-[12px] text-muted">Allow other devices on your network to reach the API</div>
        </div>
        <input
          type="checkbox"
          checked={lanBind}
          onChange={(e) => setLanBind(e.target.checked)}
          className="h-4 w-4 accent-[var(--accent)]"
        />
      </label>

      {lanBind && (
        <div className="mt-2 flex flex-col gap-3 border-t border-border pt-3">
          {lanUrl && (
            <div className="text-[13px]">
              <span className="text-muted">LAN URL: </span>
              <span className="font-mono text-ink">{lanUrl}</span>
            </div>
          )}

          <label className="flex cursor-pointer items-center justify-between">
            <div>
              <div className="text-[14px] font-medium text-ink">Require an API key</div>
              {/* "Any website": with the key off, a foreign Host is let in like a LAN peer, so a
                  page that re-points (DNS-rebinds) its own name at this machine gets in keyless. */}
              <div className="text-[12px] text-muted">
                When off, any device on your network, and any website opened in a browser on it,
                can use this TurboLLM with no key
              </div>
            </div>
            <input
              type="checkbox"
              checked={requireApiKey}
              onChange={(e) => setRequireApiKey(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]"
            />
          </label>

          <div
            className="flex items-start gap-2 rounded-md border p-2.5 text-[12px]"
            style={{
              borderColor: 'color-mix(in srgb, var(--warn) 40%, var(--border))',
              background: 'color-mix(in srgb, var(--warn) 8%, transparent)',
            }}
          >
            <ShieldAlert size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--warn)' }} />
            <div className="text-muted">
              {requireApiKey ? (
                <>
                  Other devices can reach the API, but a valid API key is required.
                  {!hasApiKey && (
                    <>
                      {' '}
                      No API key exists yet — create one under{' '}
                      <span className="font-medium text-ink">Customize → Connect → API keys</span>.
                    </>
                  )}
                </>
              ) : (
                <>
                  <span className="font-medium text-ink">Open access:</span> any device on your
                  network, and any website opened in a browser on it, can use this TurboLLM with no
                  key. Only enable this on a network you trust.
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Port + LAN binding apply in place on Save — the listener re-binds without a
          full restart, so the model stays loaded (spec 08 §2). No port clause in the Android
          app, which has no Port row (above). */}
      <div className="mt-2 border-t border-border pt-3 text-[12px] text-faint">
        Click <span className="font-medium text-ink">Save settings</span> to apply. The
        listener re-binds in place (no restart, model stays loaded)
        {inAndroidApp ? '.' : '; a port change reconnects this page automatically.'}
      </div>
    </section>
  )
}

// ── Models — Hugging Face token (spec 10 §4) ───────────────────────────────────

function HfTokenSection({ tokenSet, onSaved }: { tokenSet: boolean; onSaved: () => void }) {
  const { query: settingsQ, save } = useSettings()
  const test = useHfTokenTest()
  const [token, setToken] = useState('')
  // Tri-state test result: null = untested, then the daemon's {ok, name}.
  const [tested, setTested] = useState<{ ok: boolean; name?: string } | null>(null)

  // Reset the test result whenever the field changes (the prior result is stale).
  const onChange = (v: string) => {
    setToken(v)
    setTested(null)
  }

  const runTest = () => {
    if (!token.trim()) return
    test.mutate(token.trim(), {
      onSuccess: (r) => setTested(r),
      onError: () => setTested({ ok: false }),
    })
  }

  const handleSaveToken = () => {
    save.mutate(
      { hfToken: token.trim() },
      {
        onSuccess: () => {
          toast.success(token.trim() ? 'Hugging Face token saved' : 'Hugging Face token cleared')
          setToken('')
          setTested(null)
          onSaved()
        },
        onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not save the token.'),
      },
    )
  }

  return (
    <section className="rounded-lg border border-border bg-panel p-4">
      <h2 className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-faint">Models</h2>
      <p className="mb-3 text-[12px] text-muted">
        A Hugging Face access token lets you download gated models (e.g. Llama). Accept the
        model's license on huggingface.co, then paste a read token here.{' '}
        <a
          href="https://huggingface.co/settings/tokens"
          target="_blank"
          rel="noopener noreferrer"
          className="text-ink underline-offset-2 hover:underline"
        >
          Create a token
        </a>
        .
      </p>

      <div className="flex items-center justify-between py-1">
        <div className="text-[13px] text-muted">
          {tokenSet ? (
            <span className="inline-flex items-center gap-1.5 text-ink">
              <Check size={13} style={{ color: 'var(--ok)' }} />A token is configured
            </span>
          ) : (
            'No token configured'
          )}
        </div>
      </div>

      <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          type="password"
          value={token}
          onChange={(e) => onChange(e.target.value)}
          placeholder={tokenSet ? 'Enter a new token to replace the current one' : 'hf_…'}
          autoComplete="off"
          className="flex-1 rounded-md border border-border bg-bg px-2 py-1.5 font-mono text-[13px] text-ink outline-none"
        />
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => { track('settings', 'test_hf_token'); runTest() }} disabled={!token.trim() || test.isPending}>
            {test.isPending ? <Loader2 size={13} className="animate-spin" /> : 'Test'}
          </Button>
          <Button size="sm" onClick={() => { track('settings', 'save_hf_token'); handleSaveToken() }} disabled={save.isPending || settingsQ.isFetching}>
            {token.trim() ? 'Save token' : 'Clear token'}
          </Button>
        </div>
      </div>

      {tested && (
        <div className="mt-2 text-[12px]">
          {tested.ok ? (
            <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--ok)' }}>
              <Check size={13} />
              Valid{tested.name ? ` — signed in as ${tested.name}` : ''}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--err)' }}>
              <X size={13} />
              Invalid or unauthorized token
            </span>
          )}
        </div>
      )}
    </section>
  )
}

// ── GitHub token ───────────────────────────────────────────────────────────────

function GitHubTokenSection({ tokenSet, onSaved }: { tokenSet: boolean; onSaved: () => void }) {
  const { save } = useSettings()
  const [token, setToken] = useState('')

  const handleSaveToken = () => {
    save.mutate(
      { ghToken: token.trim() },
      {
        onSuccess: () => {
          toast.success(token.trim() ? 'GitHub token saved' : 'GitHub token cleared')
          setToken('')
          onSaved()
        },
        onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not save the token.'),
      },
    )
  }

  return (
    <section className="rounded-lg border border-border bg-panel p-4">
      <h2 className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-faint">GitHub</h2>
      <p className="mb-3 text-[12px] text-muted">
        A GitHub token removes rate limits (60 → 5,000 req/hour) for branch lookups when
        building from source. Token is write-only — never echoed back.{' '}
        <a
          href="https://github.com/settings/tokens"
          target="_blank"
          rel="noopener noreferrer"
          className="text-ink underline-offset-2 hover:underline"
        >
          Create a token
        </a>
        .
      </p>

      <div className="flex items-center justify-between py-1">
        <div className="text-[13px] text-muted">
          {tokenSet ? (
            <span className="inline-flex items-center gap-1.5 text-ink">
              <Check size={13} style={{ color: 'var(--ok)' }} />A token is configured
            </span>
          ) : (
            'No token configured'
          )}
        </div>
      </div>

      <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={tokenSet ? 'Enter a new token to replace the current one' : 'ghp_…'}
          autoComplete="off"
          className="flex-1 rounded-md border border-border bg-bg px-2 py-1.5 font-mono text-[13px] text-ink outline-none"
        />
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => { track('settings', 'save_gh_token'); handleSaveToken() }} disabled={save.isPending}>
            {token.trim() ? 'Save token' : 'Clear token'}
          </Button>
        </div>
      </div>
    </section>
  )
}

// ── Privacy & telemetry (spec 09 §5): on by default, changeable any time ──────

function PrivacySection({ level, setLevel }: { level: TelemetryLevel; setLevel: (v: TelemetryLevel) => void }) {
  const [showPreview, setShowPreview] = useState(false)
  const { data: preview, isFetching } = useTelemetryPreview(showPreview ? level : null)
  // Developer request log body capture (issue #211 follow-up): a separate privacy choice from
  // telemetry above (nothing here is ever transmitted — it's an in-memory RAM buffer read only
  // from Engines → Monitor → Requests) but the same KIND of choice ("should this app remember
  // what I typed"), so it lives in this section rather than under Engines/Developer. Called
  // fresh here rather than threaded through as a prop: this is the only place in Settings that
  // needs it.
  const { query: settingsQ, save } = useSettings()
  const captureBodies = settingsQ.data?.requestLog?.captureBodies ?? false

  const options: { value: TelemetryLevel; label: string; desc: string }[] = [
    // The Off copy is deliberately literal (ADR-299 Decision 5). Choosing Off
    // sends ONE contentless ping recording that choice — no machine id, no
    // hardware, no timestamp — and nothing else, ever. The previous wording
    // ("Send nothing") became false when that ping shipped, and in a
    // source-available client anyone can diff the claim against the code.
    { value: 'off', label: 'Off', desc: 'Sends only your choice, once. Nothing else, ever.' },
    { value: 'anon', label: 'Anonymous usage + benchmarks', desc: 'Which features you use, hardware specs, model name, settings, and speed — no prompts or files.' },
    { value: 'full', label: 'Usage + benchmarks + crash reports', desc: 'Adds error fingerprints, never your content.' },
  ]

  return (
    <section className="rounded-lg border border-border bg-panel p-4">
      <h2 className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-faint">Privacy &amp; telemetry</h2>
      <p className="mb-3 text-[12px] text-muted">
        On by default (Usage + benchmarks + crash reports, below), so setup problems and
        real-hardware speed get found and fixed. Change your level any time — switching to Off
        records that one choice and nothing else, ever. Never sent: your conversations, prompts,
        files, paths, or keys.
      </p>

      <div className="flex flex-col gap-1">
        {options.map((o) => (
          <label key={o.value} className="flex cursor-pointer items-start gap-3 rounded-md px-1 py-2">
            <input
              type="radio"
              name="telemetry"
              value={o.value}
              checked={level === o.value}
              onChange={() => setLevel(o.value)}
              className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
            />
            <div>
              <div className="text-[14px] font-medium text-ink">{o.label}</div>
              <div className="text-[12px] text-muted">{o.desc}</div>
            </div>
          </label>
        ))}
      </div>

      <div className="mt-3 border-t border-border pt-3">
        <Button variant="outline" size="sm" onClick={() => { track('settings', 'toggle_telemetry_preview'); setShowPreview((s) => !s) }}>
          {showPreview ? 'Hide preview' : 'Preview what we send'}
        </Button>
        {showPreview && (
          <div className="mt-2">
            <p className="mb-1 text-[12px] text-faint">
              Illustrative example for “{options.find((o) => o.value === level)?.label}”. Nothing is
              transmitted from this screen.
            </p>
            <pre className="max-h-64 overflow-auto rounded-md border border-border bg-panel-2 p-2.5 font-mono text-[11px] text-muted">
              {isFetching
                ? 'Building preview…'
                : preview
                  ? JSON.stringify(preview.payload, null, 2)
                  : '—'}
            </pre>
          </div>
        )}
      </div>

      {/* Developer request log body capture (issue #211 follow-up) — see this component's own
          comment above `captureBodies` for why it lives here rather than under Engines. Same
          checkbox-row pattern as "Show hardware monitor" above; also reachable from the gear
          menu on Engines → Monitor → Requests itself, which patches the same setting. */}
      <label className="mt-3 flex cursor-pointer items-start justify-between gap-3 border-t border-border pt-3">
        <div>
          <div className="text-[14px] font-medium text-ink">Log prompts and responses</div>
          <div className="text-[12px] text-muted">
            Engines → Monitor → Requests shows every completion this daemon serves (API clients,
            Code, Chat) with sampling params, timings and token counts, regardless of this
            setting. Turning this on ALSO captures the full prompt/response text for each one —
            in memory on this machine only, never written to disk and never sent anywhere. Off by
            default.
          </div>
        </div>
        <input
          type="checkbox"
          checked={captureBodies}
          onChange={(e) => { track('settings', 'toggle_request_log_bodies'); save.mutate({ requestLog: { captureBodies: e.target.checked } }) }}
          className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
        />
      </label>

      <SubmissionLog />
    </section>
  )
}

/**
 * The local submission log (ADR-299).
 *
 * The preview above shows what we *would* send; this shows what actually left
 * the machine, verbatim. That distinction is the entire point — a preview is a
 * claim, this is the receipt. Deliberately rendered as raw JSON rather than a
 * friendly summary, because a summary is another claim the user would have to
 * take on trust.
 */
function SubmissionLog() {
  const [open, setOpen] = useState(false)
  const logQ = useTelemetryLog(open)
  const regenerate = useRegenerateMachineId()
  const entries = logQ.data?.entries ?? []

  return (
    <div className="mt-3 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => { track('settings', 'toggle_submission_log'); setOpen((s) => !s) }}>
          {open ? 'Hide what was sent' : 'What was actually sent'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={regenerate.isPending}
          onClick={() => { track('settings', 'regenerate_machine_id'); regenerate.mutate() }}
        >
          {regenerate.isPending ? 'Regenerating…' : 'New anonymous ID'}
        </Button>
      </div>

      {open && (
        <div className="mt-2">
          <p className="mb-1 text-[12px] text-faint">
            Every event this machine has transmitted, newest first, exactly as it was sent. If
            something here surprises you, that is a bug — please report it.
          </p>
          {logQ.isFetching && entries.length === 0 ? (
            <p className="text-[12px] text-muted">Reading log…</p>
          ) : entries.length === 0 ? (
            <p className="text-[12px] text-muted">Nothing has been sent from this machine.</p>
          ) : (
            <pre className="max-h-64 overflow-auto rounded-md border border-border bg-panel-2 p-2.5 font-mono text-[11px] text-muted">
              {entries.map((e) => `${e.sentAt}  ${JSON.stringify(e.event)}`).join('\n')}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

// ── Advanced (spec 08 §2): daemon restart ─────────────────────────────────────

function AdvancedSection({ onRestart }: { onRestart: () => void }) {
  return (
    <section className="rounded-lg border border-border bg-panel p-4">
      <h2 className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-faint">Advanced</h2>
      <p className="mb-3 text-[12px] text-muted">
        Restart the daemon to apply a new port or LAN binding without killing the terminal.
        Any loaded model is unloaded by a restart and must be reloaded afterward.
      </p>
      <div className="flex items-center justify-between">
        <div>
          <div className="text-[14px] font-medium text-ink">Restart daemon</div>
          <div className="text-[12px] text-muted">Stops the engine, then re-launches the daemon process</div>
        </div>
        <Button data-testid="settings.advanced.restart" variant="outline" size="sm" onClick={() => { track('settings', 'restart_daemon'); onRestart() }}>
          <RefreshCw size={13} />
          Restart daemon
        </Button>
      </div>
    </section>
  )
}

// ── Restart overlay (spec 08 §2): fires the restart, then polls /status until the
// new daemon answers and reloads the page. Tolerates the down window (fetch throws
// → keep polling). Uses a raw fetch (not the query cache) since the socket drops. ──

function RestartOverlay({ onDismiss }: { onDismiss: () => void }) {
  const restart = useDaemonRestart()
  const [phase, setPhase] = useState<'restarting' | 'failed'>('restarting')
  // When the 202 arrived (monotonic clock); null until then. The OLD daemon keeps answering
  // /status until its teardown ends (cli.ts requestRestart: stopping a loaded engine alone can take
  // ~8 s on Windows), so an OK is only the new daemon's when its uptime is shorter than the time
  // since then: the replacement starts after the restart was accepted (at least the route's 200 ms
  // later), the old daemon before it. uptimeSec is whole seconds, rounded down, so this tells
  // them apart for any old daemon that had been up over a second when the restart was clicked.
  const [acceptedAt, setAcceptedAt] = useState<number | null>(null)
  const started = useRef(false)
  const mounted = useRef(false)

  // Split up so React StrictMode (npm run dev) works: it mounts, unmounts and remounts every
  // effect. One effect that both fired the restart (once, behind `started`) and owned the poll
  // timers had its first run's cleanup set `cancelled`, and the remount returned early at
  // `started`: the overlay never polled, never reloaded and never gave up. Now the restart fires
  // once, and the poll effect below starts its own timers whenever it runs after the 202.
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    if (started.current) return
    started.current = true
    restart.mutate(undefined, {
      onSuccess: () => setAcceptedAt(performance.now()),
      onError: (e) => {
        if (!mounted.current) return
        setPhase('failed')
        toast.error(e instanceof ApiError ? e.message : 'Could not restart the daemon.')
      },
    })
    // Intentionally run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (acceptedAt === null) return
    let cancelled = false
    let pollTimer: ReturnType<typeof setTimeout> | undefined

    const poll = async () => {
      if (cancelled) return
      try {
        // With this client's key, like every other API call: a LAN client's unauthenticated poll
        // gets 401 from the new daemon too, and the overlay would only ever end on "failed".
        const res = await fetch('/api/v1/status', { headers: { Accept: 'application/json', ...authHeaders() } })
        // A body cut off by the old daemon closing its connections has no uptime: keep polling.
        const status = res.ok ? ((await res.json().catch(() => null)) as { uptimeSec?: unknown } | null) : null
        const uptimeSec = status?.uptimeSec
        if (typeof uptimeSec === 'number' && uptimeSec * 1000 < performance.now() - acceptedAt) {
          // The new daemon is up — full reload so the SPA reconnects to it.
          if (!cancelled) window.location.reload()
          return
        }
      } catch {
        // Daemon still down (socket refused) — expected mid-restart; keep polling.
      }
      if (!cancelled) pollTimer = setTimeout(poll, 700)
    }

    // Give the old process a beat to release the socket, then poll for the new one.
    pollTimer = setTimeout(poll, 700)
    // If it hasn't come back in 20s, surface a manual fallback.
    const giveUpTimer = setTimeout(() => {
      if (!cancelled) setPhase('failed')
    }, 20_000)

    return () => {
      cancelled = true
      if (pollTimer) clearTimeout(pollTimer)
      clearTimeout(giveUpTimer)
    }
  }, [acceptedAt])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-bg/90 backdrop-blur-sm">
      <div className="flex max-w-sm flex-col items-center gap-3 rounded-lg border border-border bg-panel p-6 text-center">
        {phase === 'restarting' ? (
          <>
            <Loader2 size={28} className="animate-spin" style={{ color: 'var(--accent)' }} />
            <div className="text-[15px] font-medium text-ink">Restarting daemon…</div>
            <div className="text-[12px] text-muted">
              Applying your changes. The page will reload automatically when the daemon is back.
            </div>
          </>
        ) : (
          <>
            <ShieldAlert size={28} style={{ color: 'var(--warn)' }} />
            <div className="text-[15px] font-medium text-ink">Daemon is taking a while</div>
            <div className="text-[12px] text-muted">
              It may have moved to a new port. Try reloading, or check the terminal where you
              started TurboLLM.
            </div>
            <div className="mt-1 flex gap-2">
              <Button variant="outline" size="sm" onClick={() => { track('settings', 'dismiss_restart_overlay'); onDismiss() }}>
                Dismiss
              </Button>
              <Button size="sm" onClick={() => { track('settings', 'reload_after_restart'); window.location.reload() }}>
                Reload now
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ── Personalization ───────────────────────────────────────────────────────────

function PersonalizationSection() {
  const [p, setP] = useState<Personalization>(() => getPersonalization())
  const [saved, setSaved] = useState(false)

  const handleSave = () => {
    savePersonalization(p)
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  return (
    <section className="rounded-lg border border-border bg-panel p-4">
      <h2 className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-faint">Personalization</h2>
      <p className="mb-3 text-[12px] text-muted">
        Applied as hidden context in every new conversation, on top of whichever agent is selected. Manage
        agents — including the default one for new chats — under Customize → Agents.
      </p>

      <div className="flex flex-col gap-4">
        {/* Assistant name */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="shrink-0">
            <div className="text-[14px] font-medium text-ink">Assistant name</div>
            <div className="text-[12px] text-muted">What the assistant calls itself (empty = model default)</div>
          </div>
          <input
            type="text"
            value={p.assistantName}
            onChange={(e) => setP((prev) => ({ ...prev, assistantName: e.target.value }))}
            placeholder="e.g. Aria"
            className="w-full rounded-md border border-border bg-bg px-2 py-1 text-[13px] text-ink outline-none placeholder:text-faint sm:w-40"
          />
        </div>

        {/* User name */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="shrink-0">
            <div className="text-[14px] font-medium text-ink">Your name</div>
            <div className="text-[12px] text-muted">How the assistant addresses you (empty = not set)</div>
          </div>
          <input
            type="text"
            value={p.userName}
            onChange={(e) => setP((prev) => ({ ...prev, userName: e.target.value }))}
            placeholder="e.g. Alex"
            className="w-full rounded-md border border-border bg-bg px-2 py-1 text-[13px] text-ink outline-none placeholder:text-faint sm:w-40"
          />
        </div>

        {/* Custom instructions */}
        <div className="flex flex-col gap-1.5">
          <div>
            <div className="text-[14px] font-medium text-ink">Custom instructions</div>
            <div className="text-[12px] text-muted">Extra instructions added to every new conversation</div>
          </div>
          <textarea
            rows={3}
            value={p.customInstructions}
            onChange={(e) => setP((prev) => ({ ...prev, customInstructions: e.target.value }))}
            placeholder="e.g. Always respond in Spanish. Prefer functional programming style."
            className="w-full resize-none rounded-md border border-border bg-bg px-2 py-1.5 text-[13px] text-ink outline-none placeholder:text-faint"
          />
        </div>

        <div className="flex justify-end">
          <Button onClick={() => { track('settings', 'save_personalization'); handleSave() }} size="sm">
            {saved ? <><Check size={13} /> Saved</> : <><Save size={13} /> Save personalization</>}
          </Button>
        </div>
      </div>
    </section>
  )
}

// ── About + app self-update (F-006, ADR-031; spec 29 B.3/B.4) ─────────────────
// Shows the running version. Everything below it — the "update available" block, the
// update dialog, and the off|notify|auto policy — is `AppUpdateSettingsBlock`, the SAME
// component the NavRail's version pill mounts. Two mounts, one implementation: the whole
// point (spec 29 B.3) is that these two surfaces cannot disagree about whether an update
// exists or what pressing the button does, which two hand-kept copies would eventually do.
//
// This section used to own that markup itself, and could only offer a command to copy.

function AboutSection() {
  // The running version always comes from /status (present immediately); the npm
  // comparison rides the separate, offline-first app-update check.
  const { data: status } = useStatus()
  const { data: update } = useAppUpdate()
  const installed = update?.installed || status?.version || ''

  return (
    <section className="rounded-lg border border-border bg-panel p-4">
      <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-faint">About</h2>

      <div className="flex items-center justify-between py-1">
        <div>
          <div className="text-[14px] font-medium text-ink">Version</div>
          <div className="text-[12px] text-muted">The TurboLLM version this daemon is running</div>
        </div>
        <span className="font-mono text-[13px] text-ink">{installed ? `v${installed}` : '—'}</span>
      </div>

      <AppUpdateSettingsBlock />
    </section>
  )
}

// ── Help ──────────────────────────────────────────────────────────────────────

function HelpSection() {
  return (
    <section className="rounded-lg border border-border bg-panel p-4">
      <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-faint">Help</h2>
      <div className="flex flex-col gap-2">
        <a
          href="https://github.com/mohitsoni48/TurboLLM/issues/new"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 text-[13px] text-muted hover:text-ink transition-colors"
        >
          <ExternalLink size={13} />
          Report a bug
        </a>
        <a
          href="https://github.com/mohitsoni48/TurboLLM/discussions"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 text-[13px] text-muted hover:text-ink transition-colors"
        >
          <ExternalLink size={13} />
          Send feedback
        </a>
      </div>
    </section>
  )
}

/** Model defaults' K and V cache types (GitHub #288). Offers what the selected engine lists, as the
 *  model dialog does; '' is automatic. A stored type that engine does not list stays selectable so
 *  opening Settings never changes it, and a model loading on such an engine runs at f16. */
function KvTypeDefaults({ k, v, setK, setV }: { k: string; v: string; setK: (t: string) => void; setV: (t: string) => void }) {
  const enginesQ = useEngines()
  const active = enginesQ.data?.engines.find((e) => e.id === enginesQ.data?.activeEngineId)
  const listed = active?.capabilities.kvTypes ?? []
  const options = (cur: string) => [...new Set(['', ...listed, ...(cur ? [cur] : [])])]
  const picker = (label: string, value: string, onChange: (t: string) => void) => (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="rounded-md border border-border bg-bg px-2 py-1 text-[13px] text-ink outline-none"
    >
      {options(value).map((t) => (
        <option key={t} value={t}>
          {t === '' ? 'Automatic' : listed.includes(t) ? t : `${t} (not on this engine)`}
        </option>
      ))}
    </select>
  )
  return (
    <div className="flex items-center justify-between border-t border-border py-2">
      <div>
        <div className="text-[14px] font-medium text-ink">KV cache type</div>
        <div className="text-[12px] text-muted">
          K and V cache types for llama.cpp engines. q8_0 roughly halves KV memory, q4_0 quarters it. Automatic is f16 (q4_0 on Android).
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-[12px] text-muted">K</span>
        {picker('Default K cache type', k, setK)}
        <span className="text-[12px] text-muted">V</span>
        {picker('Default V cache type', v, setV)}
      </div>
    </div>
  )
}
