import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { ChevronDown, ExternalLink, Gauge, MoreHorizontal, RotateCcw, Save, X, Zap } from 'lucide-react'
import { ApiError, downloadBenchLog, track } from '../../lib/api'
import { useModelLoader } from '../../lib/model-loader'
import { useBenchActions, useBenchState, useEngines, useModelActions, useModelDetail, useModelPresetMutations, useModelPresets, useModels, useStatus } from '../../lib/queries'
import type { CardSampling, LoadProfile, ModelPreset, SysGpu, UserSetProfile } from '../../lib/types'
import { userSetPayload, userSetView, withUserGroupValue, withUserSet, withUserValue } from '../../lib/user-set-profile'
import { Input } from '../../components/ui/input'
import { defaultGpu, defaultLitertLm, defaultVllm } from '../../lib/types'
import { loadModeFor } from '../../lib/load-mode'
import { LAZY_AUTO_THRESHOLD_BYTES, loadsTableIntoRam, locksTableIntoRam, MMAP_LOCKING_LOAD_MODES, MMAP_OFF_LOAD_MODES, turnsMmapOff } from '../../lib/per-layer-embd'
import { isChatModel } from '../../lib/model-kind'
import { estimateVram, gpuBudgetMb } from '../../lib/vram'
import { engineSupportsFit, fitBlocker, fullGpuProfile, pinWhereOffloadNumbersSet } from '../../lib/offload'
import { tokenizeExtraArgs } from '../../lib/argv'
import { Button } from '../../components/ui/button'
import { CopyButton } from '../../components/ui/copy-button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../components/ui/sheet'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../components/ui/alert-dialog'
import { toast } from '../../components/ui/sonner'


/** The "leave it to the engine" entry in the `--load-mode` dropdown (GitHub #222), mapping to an
 *  empty `LoadProfile.loadMode` so no flag is emitted. It sits in the same list as the engine's
 *  own probed values, so it must never collide with one: the probe only accepts values made of
 *  letters, digits, `_` and `-` (plus `+` in a bullet list, e.g. `mmap+mlock`; probe.ts), and the
 *  space here can't appear in one. */
const ENGINE_DEFAULT_OPTION = 'engine default'

/** Friendly dropdown labels for the three `--lazy-mode` values llama.cpp documents; any other value
 *  (a fork's extra mode) is shown raw. The values themselves still come from the engine's `--help`. */
const LAZY_MODE_LABELS: Record<string, string> = {
  on: 'Disk (read on demand)',
  off: 'RAM (keep loaded)',
  auto: 'Auto (disk if over 4 GiB)',
}

// ── Presets panel (ADR-353) ───────────────────────────────────────────────────
// Named load configs per model. Selecting a preset pins it (POST /apply) and merges it
// into the draft — it does NOT load; the Load button stays the only thing that loads.
function PresetsPanel({
  modelKey,
  userSet,
  onApplyPreset,
  activeEngineId,
}: {
  modelKey: string
  /** What the user set in the dialog: all a new preset captures (user-set-profile.ts). */
  userSet: UserSetProfile
  onApplyPreset: (profile: UserSetProfile) => void
  activeEngineId?: string
}) {
  const presetsQ = useModelPresets(modelKey)
  const presets = presetsQ.data?.presets ?? []
  const pinnedId = presetsQ.data?.pinnedId ?? null
  const m = useModelPresetMutations(modelKey)
  const enginesQ = useEngines()
  const engineName = (id: string) => enginesQ.data?.engines.find((e) => e.id === id)?.name ?? id

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [menuId, setMenuId] = useState<string | null>(null)
  const [nameDialog, setNameDialog] = useState<{ mode: 'save' | 'rename'; presetId?: string } | null>(null)
  const [nameValue, setNameValue] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<ModelPreset | null>(null)

  // The selection MIRRORS the server pin rather than being tracked independently. `selectedId`
  // used to start null on every mount and no endpoint returned the pin, so the dropdown read
  // "No preset applied" every time the panel opened — even though that pin is exactly what
  // getModelProfile serves on the next load. Deriving it from the pin also removes the need to
  // guess when to clear: a profile save/reset that drops the pin, an auto-tune that sets one, or
  // a delete of the pinned preset all invalidate this query and flow through here.
  useEffect(() => {
    setSelectedId(pinnedId)
  }, [pinnedId])

  const selected = presets.find((p) => p.id === selectedId) ?? null
  const mismatch = !!selected && selected.engineId !== '' && selected.engineId !== activeEngineId

  const select = (p: ModelPreset) => {
    setOpen(false)
    setMenuId(null)
    track('models', 'apply_model_preset')
    // The preset reaches the draft and the dropdown only once the pin is accepted. The daemon
    // refuses the pin to a caller without a key when the preset's flags or files are not what the
    // model loads with now (preset-routes.ts, launchFieldsRefusal). Merged up front, with only the
    // selection undone on the refusal, the draft kept the preset's flags under a dropdown reading
    // "No preset applied", and the next Save and Load sent them and were refused again, for flags
    // the user never typed. A refusal changes no pin, so the selection, which mirrors it, stays.
    m.apply.mutate(p.id, {
      onSuccess: () => {
        setSelectedId(p.id)
        onApplyPreset(p.profile)
      },
      onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not apply preset.'),
    })
  }

  const openSaveAs = () => {
    setNameValue('')
    setNameDialog({ mode: 'save' })
  }
  const openRename = (p: ModelPreset) => {
    setMenuId(null)
    setNameValue(p.name)
    setNameDialog({ mode: 'rename', presetId: p.id })
  }
  const confirmName = () => {
    const name = nameValue.trim()
    if (!name || !nameDialog) return
    // The Enter path keeps the dialog open until the mutation settles, so two quick presses
    // would fire two POSTs and create two identically-named presets (only ids are unique).
    if (m.create.isPending || m.update.isPending) return
    if (nameDialog.mode === 'save') {
      track('models', 'create_model_preset')
      m.create.mutate(
        { name, engineId: activeEngineId ?? '', profile: userSetPayload(userSet) },
        {
          // A just-saved preset IS the panel's current settings, so it becomes the active one —
          // selected in the dropdown AND pinned server-side. Without the pin this desyncs: the
          // dropdown would read "No preset applied" right after saving, and the next non-UI load
          // (gateway auto-swap, `turbollm launch --model`) would ignore what was just saved,
          // because POST /presets deliberately only creates — /apply is what pins.
          onSuccess: (created) => {
            setNameDialog(null)
            setSelectedId(created.id)
            m.apply.mutate(created.id, {
              // Creation succeeded; only the pin failed. Drop the selection so the dropdown does
              // not claim an active preset the server has no pin for.
              onError: () => setSelectedId(null),
            })
          },
          onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not save preset.'),
        },
      )
    } else {
      track('models', 'rename_model_preset')
      m.update.mutate(
        { id: nameDialog.presetId ?? '', patch: { name } },
        {
          onSuccess: () => setNameDialog(null),
          onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not rename preset.'),
        },
      )
    }
  }

  const confirmDelete = () => {
    const t = deleteTarget
    if (!t) return
    track('models', 'delete_model_preset')
    m.remove.mutate(t.id, {
      onSuccess: () => {
        if (selectedId === t.id) setSelectedId(null)
        setDeleteTarget(null)
      },
      onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not delete preset.'),
    })
  }

  return (
    <>
      <div className="rounded-md border border-border bg-panel-2 px-3 py-2.5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-[12px] font-medium text-muted">Presets</span>
          <button type="button" onClick={openSaveAs} className="text-[12px] font-medium text-accent hover:underline" title="Capture the current settings as a new preset">
            Save as…
          </button>
        </div>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex w-full items-center justify-between gap-2 rounded-md border border-border bg-bg px-2 py-1.5 text-[13px] text-ink"
        >
          <span className="truncate">{selected ? selected.name : 'No preset applied'}</span>
          <ChevronDown size={14} className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
        </button>
        {open && (
          <div className="mt-1 flex flex-col gap-0.5">
            {presets.length === 0 && (
              <div className="px-2 py-1.5 text-[12px] text-faint">No presets yet — Save as… captures the current settings.</div>
            )}
            {presets.map((p) => (
              <div key={p.id} className="group flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => select(p)}
                  className="flex-1 rounded-md px-2 py-1 text-left text-[13px] text-ink hover:bg-bg"
                >
                  <span className="flex items-center gap-1.5">
                    <span className="truncate">{p.name}</span>
                    {p.origin === 'autotune' && p.benchTps != null && (
                      <span className="shrink-0 rounded bg-panel px-1 py-px text-[10px] font-medium text-muted">{p.benchTps.toFixed(1)} tok/s</span>
                    )}
                  </span>
                  <span className="block text-[11px] text-faint">{p.engineId ? `Tuned on ${engineName(p.engineId)}` : 'Any engine'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMenuId(menuId === p.id ? null : p.id)}
                  className="rounded-md p-1 text-faint opacity-0 hover:bg-bg hover:text-ink group-hover:opacity-100"
                  title="Rename or delete"
                >
                  <MoreHorizontal size={14} />
                </button>
                {menuId === p.id && (
                  <div className="flex shrink-0 gap-1">
                    <button type="button" onClick={() => openRename(p)} className="rounded-md px-1.5 py-1 text-[11px] text-muted hover:bg-bg">Rename</button>
                    <button type="button" onClick={() => setDeleteTarget(p)} className="rounded-md px-1.5 py-1 text-[11px] text-[color:var(--err)] hover:bg-bg">Delete</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {mismatch && selected && (
          <p className="mt-1.5 text-[11px] text-faint">
            Tuned on {engineName(selected.engineId)}{activeEngineId ? ` — the active engine is ${engineName(activeEngineId)}` : ''}.
          </p>
        )}
      </div>

      {/* Save-as and Rename share one dialog — only the title and initial value differ. */}
      <AlertDialog open={!!nameDialog} onOpenChange={(o) => { if (!o) setNameDialog(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{nameDialog?.mode === 'save' ? 'Save preset' : 'Rename preset'}</AlertDialogTitle>
            <AlertDialogDescription>Name this load config.</AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            value={nameValue}
            onChange={(e) => setNameValue(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') confirmName() }}
            placeholder="Preset name"
            autoFocus
          />
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setNameDialog(null)}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); confirmName() }}
              disabled={m.create.isPending || m.update.isPending}
            >
              {nameDialog?.mode === 'save' ? 'Save' : 'Rename'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => { if (!o) setDeleteTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete preset</AlertDialogTitle>
            <AlertDialogDescription>Delete “{deleteTarget?.name}” from this model?</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setDeleteTarget(null)}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** The shared loader's last failure, and only when it is this model's: the dialog's own
 *  mutation observer never sees one, because it closes itself in the same click. */
function failureOf(failure: { key: string; message: string } | null, modelKey: string | undefined): string | null {
  return failure && failure.key === modelKey ? failure.message : null
}

export function ModelDetailDialog({
  modelKey,
  onClose,
  onViewRepo,
}: {
  modelKey: string | null
  onClose: () => void
  /** Open the model's Hugging Face page (card + quants) for the given repo. */
  onViewRepo?: (repo: string) => void
}) {
  // Resolve the active engine first: the model detail (resolved profile + VRAM fit) is
  // per-engine (issue #35), so useModelDetail needs the engine id to fetch that engine's
  // saved profile. '*' is the server-side fallback when no engine is active.
  const enginesQ = useEngines()
  const activeEngine = enginesQ.data?.engines.find((e) => e.id === enginesQ.data?.activeEngineId)
  const detailQ = useModelDetail(modelKey, activeEngine?.id)
  const actions = useModelActions()
  const loader = useModelLoader()
  const bench = useBenchActions()
  const benchState = useBenchState()
  const [pendingBenchKey, setPendingBenchKey] = useState<string | null>(null)
  const [draft, setDraft] = useState<LoadProfile | null>(null)
  // What the user set: the saved profile's own fields, then every control moved here. The draft shows
  // the full profile; Load, Save, Save as… and Auto-tune send only this (user-set-profile.ts).
  const [userSet, setUserSet] = useState<UserSetProfile>({})
  const [advanced, setAdvanced] = useState(false)
  const [remember, setRemember] = useState(true)

  const detail = detailQ.data
  const statusQ = useStatus()
  const modelsQ = useModels()
  useEffect(() => {
    if (!detail) return
    setDraft(structuredClone(detail.profile))
    setUserSet(structuredClone(detail.saved ?? {}))
  }, [detail])

  // While the panel is open, mark <html> so the app shell pads to the right by the
  // panel width (.app-shell in index.css) — content resizes instead of overlapping.
  // On desktop only; on mobile the panel is a full-screen takeover (no padding).
  // Also restore a previously dragged width (see ConfigResizeHandle).
  useEffect(() => {
    if (!modelKey) return
    const root = document.documentElement
    const saved = parseInt(readSavedConfigWidth() ?? '', 10)
    if (saved > 0) {
      // Clamp against the current viewport — a width saved on a wider screen must
      // not overflow a narrower one.
      const w = Math.min(Math.max(saved, CONFIG_MIN_W), configMaxW())
      root.style.setProperty('--tllm-config-w', `${w}px`)
    }
    root.classList.add('tllm-config-open')
    return () => root.classList.remove('tllm-config-open')
  }, [modelKey])

  // After "Stop & benchmark", the eject takes a moment to drain the engine. Once the
  // model list catches up and reports it no longer loaded, fire the deferred sweep (the
  // runner 409s while busy). Watches THIS model's own `loaded` flag — not the primary
  // engine's state — because eject (ModelRouter.stopExplicit, ADR-389) may target an
  // extra pool slot without touching the primary at all: an embedding model ejected this
  // way never moves the primary to 'stopped', so waiting on that state left the sweep
  // wedged in `pending` forever. `loadedModelKeys()` already covers both the primary and
  // every extra slot, so this one check is correct for either case.
  useEffect(() => {
    if (!pendingBenchKey) return
    // `?? true`, not `false`: an unresolved models query (a cold cache — this effect can
    // run before `useModels()` has ever fetched) must read as "still loaded, don't know
    // yet," never as "confirmed stopped" — the latter fired the sweep on the same tick as
    // the eject, before the model could possibly have actually stopped.
    const stillLoaded = modelsQ.data?.models.find((m) => m.key === pendingBenchKey)?.loaded ?? true
    if (!stillLoaded) {
      bench.start.mutate({ key: pendingBenchKey, base: userSetPayload(userSet) })
      setPendingBenchKey(null)
    }
  }, [pendingBenchKey, modelsQ.data, bench.start])

  const kvTypes = activeEngine?.capabilities.kvTypes ?? ['f16']

  // Speculative-decoding options: require BOTH engine capability AND model support
  // (spec 05 §8). MTP is a Gemma-4 feature; NextN is a Qwen3 feature; draft works
  // with any model (separate small draft GGUF).
  const flags = activeEngine?.capabilities.flags ?? []
  const hasFlag = (f: string) => flags.length === 0 || flags.includes(f)
  // Strict, unlike hasFlag: an engine that did not probe --fit gets pinned numbers, so it shows no Auto-fit toggles.
  const engineFits = engineSupportsFit(flags)
  // Whether the engine accepts a given `--spec-type` value (probe captures these
  // as `spec-type:<value>`). Official llama.cpp lacks `nextn`; forks may add it.
  const specAccepts = (v: string) => flags.length === 0 || flags.includes(`spec-type:${v}`)
  // GitHub #222: `--load-mode`'s accepted values, read from this engine's own --help scrape
  // (`Capabilities.flagInfo`, ADR-328) instead of a hardcoded list — an upstream rename or a
  // fork's extra mode then needs no change here. `flagInfo` is legitimately absent on engines
  // registered before the field existed and on kinds that skip the --help probe (mlx/vllm/
  // sglang), and the probe's classifier only reports an enum when it actually parsed one, so
  // an empty list means "nothing to show" and the control simply doesn't render. This is a
  // curated, per-flag reader — deliberately NOT the generic all-flags panel removed in
  // v1.10.2 for being overwhelming (ADR-329).
  const loadModeValues = hasFlag('--load-mode')
    ? activeEngine?.capabilities.flagInfo?.find((f) => f.name === '--load-mode')?.enumValues ?? []
    : []
  // Per-layer embeddings (`--lazy-mode`): same per-flag reader as `--load-mode` above; the control
  // additionally needs a model that actually has a per-layer embedding table.
  const lazyModeValues = hasFlag('--lazy-mode')
    ? activeEngine?.capabilities.flagInfo?.find((f) => f.name === '--lazy-mode')?.enumValues ?? []
    : []
  const perLayerEmbdBytes = detail?.perLayerEmbdBytes ?? 0
  // With mmap off, an engine that can't read the table lazily loads all of it into RAM. Another registered engine
  // whose probed flags include --lazy-mode (an explicit match: no flags means unprobed) is the way out.
  const engineLacksLazyMode = !hasFlag('--lazy-mode')
  // A carried-over value for a flag this engine doesn't expose must not raise a warning.
  const effectiveMemory = {
    noMmap: hasFlag('--no-mmap') ? draft?.noMmap : undefined,
    loadMode: hasFlag('--load-mode') ? draft?.loadMode : undefined,
    lazyMode: draft?.lazyMode,
  }
  const engineWithLazyMode = engineLacksLazyMode
    ? enginesQ.data?.engines.find((e) => e.id !== activeEngine?.id && e.capabilities.flags.includes('--lazy-mode'))
    : undefined
  const arch = (detail?.arch ?? '').toLowerCase()
  const modelName = (detail?.name ?? '').toLowerCase()
  // MTP uses a SEPARATE Gemma-4 assistant head GGUF the user supplies, so it's gated
  // on arch (an opt-in the user configures with --mtp-head). NextN uses the model's
  // OWN built-in head, so it's gated on real GGUF metadata (`nextn_predict_layers`).
  const modelSupportsMtp = /gemma4/.test(arch) || /gemma[ _-]?4/.test(modelName)
  const modelSupportsNextn = (detail?.nextnLayers ?? 0) > 0
  const specOptions: Array<LoadProfile['speculative']> = ['off']
  if (hasFlag('--spec-type') && hasFlag('--mtp-head') && modelSupportsMtp) specOptions.push('mtp')
  // NextN = the model's built-in head as a self-draft. The fork's spec-type is
  // `nextn`; mainline llama.cpp's equivalent is `draft-mtp`; ik_llama.cpp calls the
  // same self-contained mechanism `mtp` (confirmed against its real --help) — accept any.
  if (
    hasFlag('--spec-type') &&
    hasFlag('--model-draft') &&
    modelSupportsNextn &&
    (specAccepts('nextn') || specAccepts('draft-mtp') || specAccepts('mtp'))
  )
    specOptions.push('nextn')
  // Draft is dropped at launch (profile.ts) by an engine that has --spec-type but no draft value captured.
  if (hasFlag('--model-draft') && (!hasFlag('--spec-type') || specAccepts('draft-simple') || specAccepts('draft')))
    specOptions.push('draft')
  // DFlash = adaptive speculative decoding with a separate draft GGUF, same as `draft`
  // but with its own --spec-type value. Not fork-specific — mainline llama.cpp and every
  // fork we've probed exposes it, so (like `draft`) it's gated on engine capability only,
  // never on model arch. Naming varies by fork: mainline/beellama/TurboQuant alias
  // --spec-draft-model to --model-draft and use the enum value `draft-dflash`; ik_llama.cpp
  // only has --model-draft (no --spec-draft-model alias) and its own bare `dflash` value —
  // accept either name/value pair rather than hardcode mainline's.
  if (
    hasFlag('--spec-type') &&
    (hasFlag('--spec-draft-model') || hasFlag('--model-draft')) &&
    (specAccepts('draft-dflash') || specAccepts('dflash'))
  )
    specOptions.push('dflash')

  // Whether this load really uses llama.cpp's fit (the daemon's planOffload, mirrored in lib/offload.ts).
  // Read from the draft with the pin a set offload number implies, as the daemon resolves it.
  const asLoaded = draft && pinWhereOffloadNumbersSet(draft, userSet)
  const fitOn = !!detail && !!asLoaded && fitBlocker(asLoaded, detail, flags) === null
  const fit = useMemo(() => {
    if (!detail || !draft) return null
    // In fit mode llama.cpp places the model itself, so the bar estimates the whole model on the GPU (ADR-190).
    const estimated = fitOn ? fullGpuProfile(draft, detail) : draft
    // Budget spans all GPUs the chosen split uses (ADR-054), not just GPU 0.
    return estimateVram(estimated, detail, gpuBudgetMb(detail.gpus ?? [], draft.gpu))
  }, [detail, draft, fitOn])

  // Every control writes the draft (what the dialog shows) and the user's own choice (what it sends).
  const set = <K extends keyof LoadProfile>(k: K, v: LoadProfile[K]) => {
    setDraft((d) => (d ? { ...d, [k]: v } : d))
    setUserSet((u) => withUserValue(u, k, v))
  }
  const setS = <K extends keyof LoadProfile['sampling']>(k: K, v: LoadProfile['sampling'][K]) => {
    setDraft((d) => (d ? { ...d, sampling: { ...d.sampling, [k]: v } } : d))
    setUserSet((u) => withUserGroupValue(u, 'sampling', k, v))
  }
  // A Min P the user saved, which a LiteRT-LM model cannot apply (its panel has no Min P slider): shown with a Clear.
  const savedMinP = typeof userSet.sampling?.minP === 'number' ? userSet.sampling.minP : 0
  const clearMinP = () => {
    setUserSet((u) => {
      const { minP: _dropped, ...sampling } = u.sampling ?? {}
      return { ...u, sampling }
    })
  }
  const setG = <K extends keyof LoadProfile['gpu']>(k: K, v: LoadProfile['gpu'][K]) => {
    setDraft((d) => (d ? { ...d, gpu: { ...(d.gpu ?? defaultGpu()), [k]: v } } : d))
    setUserSet((u) => withUserGroupValue(u, 'gpu', k, v))
  }
  const setV = <K extends keyof LoadProfile['vllm']>(k: K, v: LoadProfile['vllm'][K]) => {
    setDraft((d) => (d ? { ...d, vllm: { ...(d.vllm ?? defaultVllm()), [k]: v } } : d))
    setUserSet((u) => withUserGroupValue(u, 'vllm', k, v))
  }

  const setL = <K extends keyof NonNullable<LoadProfile['litertLm']>>(k: K, v: NonNullable<LoadProfile['litertLm']>[K]) => {
    setDraft((d) => (d ? { ...d, litertLm: { ...(d.litertLm ?? defaultLitertLm()), [k]: v } } : d))
    setUserSet((u) => withUserGroupValue(u, 'litertLm', k, v))
  }

  // A preset is a whole configuration: what it set over the automatic profile, not over whatever the
  // dialog held, and only what it set becomes the user's (an earlier build stored presets whole, the
  // defaults of the day included: userSetView reads those as the daemon does).
  const applyPreset = (profile: UserSetProfile) => {
    if (!detail) return
    const auto = detail.autoProfile ?? detail.profile
    const u = userSetView(profile, auto)
    setUserSet(u)
    setDraft(withUserSet(structuredClone(auto), u))
  }

  const loadError = failureOf(loader.loadError, detail?.key)

  // Auto-tune (spec 09 §1). A run owns the engine exclusively, so a loaded model must
  // be stopped first — the button offers "Stop & benchmark" when this model is loaded.
  // `benchHere` is true only when the active run targets THIS dialog's model, so the
  // inline progress / result never bleeds across models.
  const benchHere = !!benchState && benchState.modelKey === detail?.key
  const benchRunning = !!benchState?.running && benchHere
  const benchDone = !!benchState?.done && benchHere && !benchState.running
  const benchErr = bench.start.error instanceof ApiError ? bench.start.error.message : null
  // The load knobs follow the engine that will load the model (BUG-004), not the model format.
  const loadMode = loadModeFor(detail ?? {}, activeEngine)
  const isLlamaCpp = loadMode === 'llamacpp'
  const isMlx = loadMode === 'mlx'
  const isRapidMlx = loadMode === 'rapid-mlx'
  const isMlxVlm = loadMode === 'mlx-vlm'
  const isVllm = loadMode === 'vllm'
  const isLitertLm = loadMode === 'litert-lm'
  // The runner requires a free engine (409 otherwise). When this model is loaded,
  // stop it first, then start the sweep once the engine has settled.
  const startBenchRun = () => {
    if (!detail) return
    // Use the current draft as the search's starting basis (ctx, sampling, etc.) via `base`
    // below — but do NOT persist it (ADR-221). An earlier attempt saved the draft to the
    // backend right here (ADR-220), which created the opposite problem: cancelling a run the
    // founder didn't like left that pre-auto-tune draft permanently saved even though they'd
    // never asked to commit it. The real cause of the original "my config was gone" report was
    // the stale-refetch effect below firing on every `benchDone` (cancel included) BEFORE any
    // save happened — fixed there instead; no defensive save needed here.
    if (detail.loaded) {
      // Stop the engine; the effect above starts the sweep once it reports stopped.
      setPendingBenchKey(detail.key)
      actions.eject.mutate(detail.key)
    } else {
      bench.start.mutate({ key: detail.key, base: userSetPayload(userSet) })
    }
  }

  // Auto-tune results dialog (shown on a finished run). Both buttons close the whole model dialog;
  // Save persists the tuned profile (POST /bench/save), Cancel discards it.
  const onTuneSave = (downloadLog: boolean) => {
    bench.save.mutate(undefined, {
      onSuccess: () => {
        toast.success('Tuned settings saved', { testId: 'app.toast' })
        // No explicit invalidateQueries needed here — `bench.save`'s own mutation hook
        // (useBenchActions, queries.ts) already invalidates the `['model']` prefix on success,
        // which covers this detail query and runs independent of this component's lifecycle.
        // ADR-221: the bug was a `benchDone`-keyed effect that refetched on EVERY completion
        // (cancel included), clobbering unsaved local edits before the user had even decided
        // Save vs. Cancel — that effect is deleted; a real save is the only thing that should
        // ever trigger a refetch, and the existing hook-level invalidation already does that.
        // Saved through a run log address asked for with the API key: a plain <a href> to the read would save a 401
        // over LAN/remote, and fetching it here would hold the log in page memory (DLSF-W-001).
        if (downloadLog) {
          downloadBenchLog().catch((e) => toast.error(e instanceof ApiError ? e.message : 'Could not download the run log.', { testId: 'app.toast' }))
        }
      },
      onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not save tuned settings.', { testId: 'app.toast' }),
    })
    onClose()
  }
  const onTuneCancel = () => {
    bench.cancel.mutate()
    onClose()
  }

  return (
    <>
    <Sheet open={!!modelKey} onOpenChange={(o) => !o && onClose()} modal={false}>
      <SheetContent
        data-testid="models.detail.dialog"
        className="overflow-y-auto p-5"
        // It's a push panel, not a modal: keep it open while the user works in
        // the resized content behind it. Close is via the ✕, Esc, or the buttons.
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <ConfigResizeHandle />
        <SheetHeader>
          <SheetTitle className="truncate">{detail?.name ?? 'Model'}</SheetTitle>
          <SheetDescription>
            {detail ? `${detail.arch} · ${detail.quant} · ${fmtSize(detail.sizeBytes)}` : 'Load settings'}
          </SheetDescription>
          {detail?.sourceRepo && onViewRepo && (
            <button
              type="button"
              onClick={() => { track('models', 'view_model_hf_repo'); onViewRepo(detail.sourceRepo!) }}
              className="mt-1 inline-flex w-fit items-center gap-1 text-[12px] font-medium text-accent hover:underline"
              title={`View ${detail.sourceRepo} on Hugging Face`}
            >
              <ExternalLink size={12} /> Model card &amp; quants on Hugging Face
            </button>
          )}
        </SheetHeader>

        {!detail || !draft ? (
          <div className="py-10 text-center text-[13px] text-muted">Loading…</div>
        ) : (
          <div className="flex flex-col gap-4">
            <PresetsPanel
              modelKey={detail.key}
              userSet={userSet}
              onApplyPreset={applyPreset}
              activeEngineId={activeEngine?.id}
            />

            {fit && <VramBar estMb={fit.estMb} totalMb={fit.totalVramMb} verdict={fit.verdict} mode={fitOn ? 'fit' : 'pinned'} />}

            {isLlamaCpp && detail.gpu && (
              <AutoTune
                running={benchRunning}
                done={benchDone}
                step={benchHere ? benchState?.step : undefined}
                bestTps={benchHere ? benchState?.bestTps : undefined}
                resultError={benchDone ? benchState?.error : undefined}
                benchTps={detail.benchTps}
                tuned={draft.tunedBy === 'bench'}
                loaded={detail.loaded}
                startError={benchErr}
                pending={bench.start.isPending || pendingBenchKey !== null}
                onStart={startBenchRun}
                onCancel={() => bench.cancel.mutate()}
              />
            )}

            {isMlx && (
              <div className="rounded-md border border-border bg-panel-2 px-3 py-2.5 text-[12px] text-muted">
                MLX (Apple Silicon, mlx-lm) manages context and KV cache automatically — there are no
                context/GPU-layer/KV knobs to set. Only the <span className="text-ink">sampling defaults</span> below
                apply at load; per-conversation overrides still work in chat.
              </div>
            )}

            {isRapidMlx && (
              <div className="rounded-md border border-border bg-panel-2 px-3 py-2.5 text-[12px] text-muted">
                Rapid-MLX manages context and KV cache automatically — there are no context/GPU-layer/KV
                knobs to set, and no launch-time sampling defaults either; sampling is set
                <span className="text-ink"> per-conversation</span> in chat.
              </div>
            )}

            {isMlxVlm && (
              <div className="rounded-md border border-border bg-panel-2 px-3 py-2.5 text-[12px] text-muted">
                MLX-VLM manages context and KV cache automatically — there are no context/GPU-layer/KV
                knobs to set, and no launch-time sampling defaults either; sampling is set
                <span className="text-ink"> per-conversation</span> in chat.
              </div>
            )}

            {detail.jev && (
              <div className="rounded-md border border-border bg-panel-2 px-3 py-2.5 text-[12px] text-muted">
                {detail.jev.verified
                  ? `Text classification model (NLI, vLLM) — launched as a classifier with verified settings for ${detail.jev.architecture}.`
                  : "Text classification model (NLI, vLLM) — Not verified: launched with plain --runner pooling; if vLLM can't load it, its own error is shown."}
              </div>
            )}

            {isVllm && (
              <Section>
                <Row label="Max model length" hint="vLLM --max-model-len. Max context tokens. Leave blank to derive from the model config.">
                  <DefaultableNumberInput value={draft.vllm?.maxModelLen || undefined} placeholder="from model" min={1} max={detail.nativeCtx || 1_048_576} step={1024} onChange={(v) => setV('maxModelLen', v ?? 0)} />
                </Row>
                <Slider
                  label="GPU memory utilization"
                  hint="vLLM --gpu-memory-utilization. Fraction of VRAM vLLM may reserve. Lower it to share the GPU."
                  value={Math.round((draft.vllm?.gpuMemoryUtilization ?? 0.9) * 100)}
                  min={10}
                  max={100}
                  step={5}
                  onChange={(v) => setV('gpuMemoryUtilization', v / 100)}
                  fmt={(v) => `${v}%`}
                />
                <Row label="Max concurrent sequences" hint="vLLM --max-num-seqs. Requests served in parallel.">
                  <DefaultableNumberInput value={draft.vllm?.maxNumSeqs || undefined} placeholder="auto" min={1} max={1024} step={1} onChange={(v) => setV('maxNumSeqs', v ?? 0)} />
                </Row>
                <Row label="Compute dtype" hint="vLLM --dtype. 'auto' follows the model's config.">
                  <Select value={draft.vllm?.dtype ?? 'auto'} options={['auto', 'bfloat16', 'float16', 'float32']} onChange={(v) => setV('dtype', v as LoadProfile['vllm']['dtype'])} />
                </Row>
                <Row label="KV cache dtype" hint="vLLM --kv-cache-dtype. fp8 roughly halves KV-cache memory.">
                  <Select value={draft.vllm?.kvCacheDtype ?? 'auto'} options={['auto', 'fp8']} onChange={(v) => setV('kvCacheDtype', v as LoadProfile['vllm']['kvCacheDtype'])} />
                </Row>
                <Toggle label="Enforce eager" hint="vLLM --enforce-eager. Skips CUDA graphs: less VRAM, somewhat slower." value={draft.vllm?.enforceEager ?? false} onChange={(v) => setV('enforceEager', v)} />
                <Toggle label="Trust remote code" hint="vLLM --trust-remote-code. Needed for models that ship custom modelling code." value={draft.vllm?.trustRemoteCode ?? false} onChange={(v) => setV('trustRemoteCode', v)} />
              </Section>
            )}

            {isLitertLm && (
              <>
                <div className="rounded-md border border-border bg-panel-2 px-3 py-2.5 text-[12px] text-muted">
                  LiteRT-LM runs a single-file <span className="text-ink">.litertlm</span> bundle on the CPU or the GPU — it
                  has no partial offload, no KV-cache or batch knobs. The first request after loading compiles and
                  loads the model, which can take a minute or more.
                </div>
                <Section>
                  <Row
                    label="Backend"
                    hint="Auto runs the model on its own backend, the one its bundle declares (the CPU for most, the GPU for a GPU-only bundle). Choose GPU or CPU to force one: GPU where the model supports it but does not default to it, CPU to avoid GPU compile time and driver issues."
                  >
                    <Segmented
                      value={({ auto: 'Auto', cpu: 'CPU', gpu: 'GPU' } as const)[draft.litertLm?.backend ?? 'auto']}
                      options={['Auto', 'CPU', 'GPU']}
                      onChange={(v) => { track('models', 'set_litert_backend'); setL('backend', v.toLowerCase() as 'auto' | 'cpu' | 'gpu') }}
                    />
                  </Row>
                  <Slider
                    label="Context length"
                    hint={`${detail.nativeCtx > 0
                      ? detail.ctxDynamic
                        ? `This bundle takes up to ${detail.nativeCtx.toLocaleString()} tokens (a dynamic export).`
                        : `This bundle was exported for ${detail.nativeCtx.toLocaleString()} tokens — the slider stops at its baked-in KV-cache size.`
                      : "Tokens of history (KV-cache length). The bundle declares no size, so the slider is generous here — the bundle's own export size still caps it at runtime."} Left alone, the bundle's own default applies (${(detail.defaultCtx || 4096).toLocaleString()} tokens), unless Settings > Model Defaults sets another.`}
                    value={draft.ctx}
                    min={512}
                    // 256K when the bundle declares no `ekvNNNN` in its name: a .litertlm's real
                    // window is baked into the bundle (a FlatBuffer the scanner cannot read), so an
                    // absent tag means "unknown", NOT 32K — the old 32768 fallback silently refused
                    // every larger bundle (a 64K/128K export with an untagged name). The runtime
                    // clamps `max_num_tokens` to the bundle either way, so a generous ceiling can
                    // only ever over-offer, never over-deliver.
                    max={Math.max(512, detail.nativeCtx || 262144)}
                    step={512}
                    onChange={(v) => set('ctx', v)}
                    fmt={(v) => v.toLocaleString()}
                  />
                  <Slider
                    label="CPU threads"
                    hint={
                      draft.threads === 0
                        ? 'Auto — the runtime chooses. Only used by the CPU backend.'
                        : `${draft.threads} of ${detail.cores || '?'} cores. Only used by the CPU backend.`
                    }
                    value={draft.threads}
                    min={0}
                    max={Math.max(1, detail.cores || 64)}
                    step={1}
                    onChange={(v) => set('threads', v)}
                    fmt={(v) => (v === 0 ? 'Auto' : String(v))}
                  />
                  <Row label="Engine port" hint="Pin this model's engine to a specific port instead of auto-assigning the first free one. Falls back to auto if taken.">
                    <DefaultableNumberInput value={draft.port || undefined} placeholder="auto" min={1024} max={65535} onChange={(v) => set('port', v)} />
                  </Row>
                  {statusQ.data?.engine.launchCommand && (
                    <Row label="Launch command" hint="The exact command TurboLLM spawned this model with.">
                      <CopyButton text={statusQ.data.engine.launchCommand} label="Copy" size={14} screen="models" />
                    </Row>
                  )}
                </Section>
              </>
            )}

            {isLlamaCpp && (
            <Section>
              <Slider label="Context length" hint="Tokens of history the model can use." value={draft.ctx} min={512} max={Math.max(512, detail.nativeCtx || 8192)} step={512} onChange={(v) => set('ctx', v)} fmt={(v) => v.toLocaleString()} />
              {detail.gpu && (
                <>
                  {/* MoE models' GPU/CPU tradeoff is governed by nCpuMoe below, not ngl —
                      auto-tune's moeSearch never touches ngl for them either — so "Auto-fit GPU
                      layers" has nothing meaningful to control here; hidden for MoE models. */}
                  {!detail.moe && engineFits && (
                    <Toggle
                      label="Auto-fit GPU layers"
                      hint="Let llama.cpp decide how many layers fit on the GPU at load time. On by default for a separate NVIDIA or AMD GPU when this engine supports it."
                      value={asLoaded?.nglFit ?? false}
                      onChange={(v) => set('nglFit', v)}
                    />
                  )}
                  {/* For MoE, nCpuMoeFit now also suppresses -ngl on the backend (profileToArgs) —
                      llama.cpp's own -fit aborts entirely if -ngl is explicit, so "Auto-fit MoE CPU
                      offload" only actually engages -fit when -ngl is omitted too. Hide the slider
                      whenever the fit is really on (fitOn: a --fit engine, nothing blocking it) so it
                      can't look like a live control. fitOn reads nCpuMoeFit for MoE; a stray nglFit
                      there is inert (ADR-325 Finding D), so both sliders stay. */}
                  {/* llama.cpp offloads blockCount + 1 layers — the blocks plus the output layer
                      ("offloaded 33/33 layers" for 32 blocks): -ngl blockCount still leaves the
                      output layer on the CPU, so only blockCount + 1 is "All" (auto-tune searches
                      up to it too). A larger saved value (the default 99) still reads "All". */}
                  {!fitOn && (
                    <Slider label="GPU layers" hint={detail.blockCount > 0 ? `${detail.blockCount + 1} total layers.` : 'All layers on GPU = max performance.'} value={draft.ngl} min={0} max={detail.blockCount > 0 ? detail.blockCount + 1 : 99} step={1} onChange={(v) => set('ngl', v)} fmt={(v) => (v >= (detail.blockCount > 0 ? detail.blockCount + 1 : 99) ? 'All' : String(v))} />
                  )}
                </>
              )}
              {detail.moe && detail.blockCount > 0 && (
                <>
                  {engineFits && (
                    <Toggle
                      label="Auto-fit MoE CPU offload"
                      hint="Let llama.cpp decide the GPU/CPU split for MoE experts at load time. On by default for a separate NVIDIA or AMD GPU when this engine supports it."
                      value={asLoaded?.nCpuMoeFit ?? false}
                      onChange={(v) => set('nCpuMoeFit', v)}
                    />
                  )}
                  {!fitOn && (
                    <Slider label="MoE experts on CPU" hint="Higher = less VRAM, slower. Lower = faster if it fits." value={draft.nCpuMoe} min={0} max={detail.blockCount} step={1} onChange={(v) => set('nCpuMoe', v)} />
                  )}
                </>
              )}
              <Row label="Context overflow" hint="What to do when the context window fills up.">
                <Segmented
                  value={draft.contextOverflow}
                  options={['shift', 'keep']}
                  onChange={(v) => set('contextOverflow', v as LoadProfile['contextOverflow'])}
                />
              </Row>
              {draft.contextOverflow === 'keep' && (
                <Row label="Tokens to keep" hint="Preserve this many tokens from the start (e.g. system prompt length) when shifting.">
                  <NumberInput value={draft.nKeep} min={0} max={draft.ctx} onChange={(v) => set('nKeep', v)} />
                </Row>
              )}
              <Row label="Batch size" hint="--batch-size: logical prompt-processing batch. Larger = faster prefill, more VRAM.">
                <DefaultableNumberInput value={draft.batchSize} placeholder="2048" min={1} max={65536} step={128} onChange={(v) => set('batchSize', v)} />
              </Row>
              <Row label="Micro-batch size" hint="--ubatch-size: physical micro-batch. Must be ≤ batch size.">
                <DefaultableNumberInput value={draft.uBatchSize} placeholder="512" min={1} max={65536} step={128} onChange={(v) => set('uBatchSize', v)} />
              </Row>
            </Section>
            )}

            {/* Multi-GPU split (ADR-054) — only when more than one GPU and a GPU engine. */}
            {detail.gpus && detail.gpus.length > 1 && (activeEngine?.kind === 'llama-server' || activeEngine?.kind === 'vllm') && (
              <>
                <SectionTitle>Multi-GPU · {detail.gpus.length} GPUs</SectionTitle>
                <Section>
                  {activeEngine.kind === 'vllm' ? (
                    <Row label="Tensor parallel size" hint="Shard the model across this many GPUs.">
                      <NumberInput value={draft.gpu?.tensorParallelSize ?? 1} min={1} max={detail.gpus.length} onChange={(v) => setG('tensorParallelSize', v)} />
                    </Row>
                  ) : (
                    <GpuSplitControls gpus={detail.gpus} gpu={draft.gpu ?? defaultGpu()} setG={setG} />
                  )}
                </Section>
              </>
            )}

            {isLlamaCpp && (
            <Section>
              <Row label="Parallel requests">
                <NumberInput value={draft.parallel} min={1} max={16} onChange={(v) => set('parallel', v)} />
              </Row>
              <Row label="K cache type" hint="turbo* are TurboQuant-fork exclusive.">
                <Select value={draft.kvTypeK} options={kvTypes} onChange={(v) => set('kvTypeK', v)} />
              </Row>
              <Row label="V cache type" hint="A quantized V cache needs Flash attention on (llama.cpp requirement).">
                <Select value={draft.kvTypeV} options={kvTypes} onChange={(v) => set('kvTypeV', v)} />
              </Row>
              <Row label="Flash attention">
                <Segmented value={draft.flashAttn} options={['auto', 'on', 'off']} onChange={(v) => set('flashAttn', v as LoadProfile['flashAttn'])} />
              </Row>
              {draft.kvTypeV !== 'f16' && draft.flashAttn === 'off' && (
                <p className="text-[11px]" style={{ color: 'var(--warn)' }}>
                  V cache is quantized but Flash attention is off — llama.cpp requires Flash attention for
                  a quantized V cache and may refuse to load. Set Flash attention to Auto or On.
                </p>
              )}
              <Row label="KV cache" hint="VRAM is fastest; RAM frees VRAM for bigger models.">
                <Segmented
                  value={draft.kvOffload === false ? 'RAM' : 'GPU'}
                  options={['GPU', 'RAM']}
                  onChange={(v) => set('kvOffload', v === 'GPU')}
                />
              </Row>
              <Toggle label="Use Jinja chat template" value={draft.useJinja} onChange={(v) => set('useJinja', v)} />
              {draft.useJinja && (
                <PathField
                  label="Template file path (optional)"
                  hint="Leave empty to use model's built-in template."
                  value={draft.chatTemplateFile}
                  placeholder="Path to .jinja template file"
                  onChange={(v) => set('chatTemplateFile', v)}
                />
              )}
            </Section>
            )}

            {/* Rapid-MLX and MLX-VLM take no launch-time sampling args at all
                (rapidMlxServerCommand/mlxVlmServerCommand only pass serve/model/host/port) — the
                banner above already sends users to per-conversation chat settings instead, so
                showing these as editable/saveable launch-time controls here would be dead UI
                contradicting that banner. Embedding models never sample a token at all — llama.cpp's
                /v1/embeddings does one forward pass + pooling, so every one of these flags would be
                silently ignored if sent (ADR-389: found live, temperature had no effect on a loaded
                embedding model). */}
            {!isRapidMlx && !isMlxVlm && !detail.embedding && (<>
            <SectionTitle>Sampling</SectionTitle>
            <Section>
              <Slider label="Temperature" value={draft.sampling.temp} min={0} max={2} step={0.05} onChange={(v) => setS('temp', v)} fmt={(v) => v.toFixed(2)} />
              <Slider label="Top P" value={draft.sampling.topP} min={0} max={1} step={0.01} onChange={(v) => setS('topP', v)} fmt={(v) => v.toFixed(2)} />
              <Slider label="Top K" hint={isLitertLm ? '0 = no top-k limit.' : undefined} value={draft.sampling.topK} min={0} max={200} step={1} onChange={(v) => setS('topK', v)} />
              {/* LiteRT-LM has no Min P sampling: the slider saved a value neither of its servers applies (the Android
                  server names it as not applied). One saved before stays in the profile and is named in the chat as not
                  applied until the model is reloaded without it (a load records what its requests carry); it is shown
                  here, with a way to drop it, rather than hidden with the slider. */}
              {isLitertLm
                ? (savedMinP > 0
                    ? (
                      <p className="text-[12px] text-faint">
                        {`LiteRT-LM has no Min P sampling: the Min P saved for this model (${savedMinP.toFixed(2)}) is not applied. `}
                        <button type="button" className="underline hover:text-ink" onClick={clearMinP}>Clear it</button>
                        {' and reload the model.'}
                      </p>
                    )
                    : <p className="text-[12px] text-faint">LiteRT-LM has no Min P sampling.</p>)
                : <Slider label="Min P" value={draft.sampling.minP} min={0} max={1} step={0.01} onChange={(v) => setS('minP', v)} fmt={(v) => v.toFixed(2)} />}
              {isLlamaCpp && (<>
              <Slider label="Repeat penalty" hint="Penalise tokens that appeared earlier. 1.0 = off." value={draft.sampling.repeatPenalty} min={1} max={2} step={0.05} onChange={(v) => setS('repeatPenalty', v)} fmt={(v) => v.toFixed(2)} />
              <Slider label="Presence penalty" hint="Flat penalty for any token that appeared. 0 = off." value={draft.sampling.presencePenalty} min={0} max={2} step={0.05} onChange={(v) => setS('presencePenalty', v)} fmt={(v) => v.toFixed(2)} />
              <Slider label="Frequency penalty" hint="Penalty proportional to how often a token appeared. 0 = off." value={draft.sampling.frequencyPenalty} min={0} max={2} step={0.05} onChange={(v) => setS('frequencyPenalty', v)} fmt={(v) => v.toFixed(2)} />
              <Row label="Stop strings" hint="Halt generation when any of these sequences is produced.">
                <div className="w-full" />
              </Row>
              <ChipListInput
                value={draft.sampling.stop}
                onChange={(v) => setS('stop', v)}
                emptyPlaceholder="Type a stop string, press Enter"
              />
              </>)}
            </Section>
            </>)}

            {/* Speculative decoding predicts extra GENERATED tokens per step — meaningless for an
                embedding model, which never generates a token. */}
            {isLlamaCpp && !detail.embedding && specOptions.length > 1 && (
              <>
                <SectionTitle>Speculative decoding</SectionTitle>
                <Section>
                  <Row label="Mode" hint="Predict extra tokens per step — faster generation.">
                    <SpecSegmented value={draft.speculative} options={specOptions} onChange={(v) => set('speculative', v)} />
                  </Row>
                  {draft.speculative === 'mtp' && (
                    <PathField
                      label="MTP head GGUF"
                      hint="Gemma-4 assistant model file."
                      value={draft.mtpHeadPath}
                      placeholder="Path to gemma-4-mtp-assistant.gguf"
                      onChange={(v) => set('mtpHeadPath', v)}
                    />
                  )}
                  {draft.speculative === 'nextn' && (
                    <p className="text-[11px] text-faint">Uses this model's built-in NextN head — no extra file needed.</p>
                  )}
                  {(draft.speculative === 'draft' || draft.speculative === 'dflash') && (
                    <DraftModelSelect
                      hint={draft.speculative === 'dflash' ? 'Adaptive DFlash draft model.' : 'A small same-family model.'}
                      value={draft.draftModelPath}
                      sourceRepo={detail.sourceRepo}
                      excludePath={detail.path}
                      onChange={(v) => set('draftModelPath', v)}
                    />
                  )}
                  {draft.speculative !== 'off' && (
                    <>
                      <Row label="Max drafts" hint="Tokens the draft head proposes per step before verification (--draft-max). Default 16.">
                        <DefaultableNumberInput value={draft.draftMax} placeholder="16" min={1} max={64} onChange={(v) => set('draftMax', v)} />
                      </Row>
                      <Row label="Min drafts" hint="Minimum tokens drafted per step before the main model verifies (--draft-min). Default 1.">
                        <DefaultableNumberInput value={draft.draftMin} placeholder="1" min={0} max={8} onChange={(v) => set('draftMin', v)} />
                      </Row>
                    </>
                  )}
                </Section>
              </>
            )}

            {isLlamaCpp && (<>
            <button type="button" onClick={() => { track('models', 'toggle_model_advanced_settings'); setAdvanced((a) => !a) }} className="flex items-center gap-1 text-[13px] font-medium text-muted hover:text-ink">
              <ChevronDown size={14} className={advanced ? 'rotate-180 transition-transform' : 'transition-transform'} />
              Advanced
            </button>
            {advanced && (
              <Section>
                <Slider
                  label="CPU threads"
                  hint={
                    draft.threads === 0
                      ? `Auto — half your cores (${autoThreads(detail.cores)} of ${detail.cores || '?'})`
                      : `${draft.threads} of ${detail.cores || '?'} cores`
                  }
                  value={draft.threads}
                  min={0}
                  max={Math.max(1, detail.cores || 64)}
                  step={1}
                  onChange={(v) => set('threads', v)}
                  fmt={(v) => (v === 0 ? 'Auto' : String(v))}
                />
                <Toggle
                  label="Reuse cached prompt"
                  hint="Skips re-processing the unchanged start of a prompt on repeated or continued requests — faster first token. Recommended on."
                  value={draft.cacheReuse > 0}
                  onChange={(on) => set('cacheReuse', on ? 256 : 0)}
                />
                {detail.vision && <Toggle label="Vision encoder on GPU" value={draft.mmprojGpu} onChange={(v) => set('mmprojGpu', v)} />}
                {draft.parallel > 1 && <Toggle label="Unified KV across slots" value={draft.kvUnified} onChange={(v) => set('kvUnified', v)} />}
                <Row label="Engine port" hint="Pin this model's engine to a specific port instead of auto-assigning the first free one (8081+). Falls back to auto if taken.">
                  <DefaultableNumberInput value={draft.port || undefined} placeholder="auto" min={1024} max={65535} onChange={(v) => set('port', v)} />
                </Row>
                {statusQ.data?.engine.launchCommand && (
                  <Row label="Launch command" hint="The exact command TurboLLM spawned this model with.">
                    <CopyButton text={statusQ.data.engine.launchCommand} label="Copy" size={14} screen="models" />
                  </Row>
                )}
                <Row label="RoPE scaling" hint="Extend context beyond the model's trained limit. 'none' = model native.">
                  <Segmented
                    value={draft.ropeScalingType}
                    options={['none', 'linear', 'yarn']}
                    onChange={(v) => set('ropeScalingType', v as LoadProfile['ropeScalingType'])}
                  />
                </Row>
                {draft.ropeScalingType !== 'none' && (
                  <>
                    <Row label="RoPE freq base" hint="Base frequency override. Leave blank for model native.">
                      <DefaultableNumberInput value={draft.ropeFreqBase || undefined} placeholder="model native" min={1} max={10_000_000} onChange={(v) => set('ropeFreqBase', v ?? 0)} />
                    </Row>
                    <Row label="RoPE freq scale" hint="Frequency scale — e.g. 0.25 for 4× context. Leave blank for model native.">
                      <DefaultableNumberInput value={draft.ropeFreqScale || undefined} placeholder="model native" min={0.01} max={10} step={0.01} onChange={(v) => set('ropeFreqScale', v ?? 0)} />
                    </Row>
                  </>
                )}
                {loadModeValues.length > 0 && (
                  <Row label="Load mode" hint="How the weights are read off disk. 'dio' uses direct I/O, skipping the OS page cache — the usual pick when system RAM is tight. Leave on engine default unless loading misbehaves.">
                    <Select
                      value={draft.loadMode || ENGINE_DEFAULT_OPTION}
                      options={[ENGINE_DEFAULT_OPTION, ...loadModeValues]}
                      onChange={(v) => { track('models', 'set_model_load_mode'); set('loadMode', v === ENGINE_DEFAULT_OPTION ? '' : v) }}
                    />
                  </Row>
                )}
                {lazyModeValues.length > 0 && perLayerEmbdBytes > 0 && (
                  <Row label="Per-layer embeddings" hint={`This model has a ${fmtSize(perLayerEmbdBytes)} per-layer embedding table. Matters only when memory-mapping is off: Disk reads it on demand instead of loading it all into RAM; RAM is faster. Leave on engine default unless memory is tight.`}>
                    <Select
                      value={draft.lazyMode || ENGINE_DEFAULT_OPTION}
                      options={[ENGINE_DEFAULT_OPTION, ...lazyModeValues]}
                      labels={LAZY_MODE_LABELS}
                      onChange={(v) => { track('models', 'set_model_lazy_mode'); set('lazyMode', v === ENGINE_DEFAULT_OPTION ? '' : v) }}
                    />
                  </Row>
                )}
                {lazyModeValues.length > 0 && perLayerEmbdBytes > 0
                  && loadsTableIntoRam(perLayerEmbdBytes, effectiveMemory, MMAP_OFF_LOAD_MODES) && (
                  <p className="text-[11px] text-warning">
                    Loads this model's {fmtSize(perLayerEmbdBytes)} per-layer embedding table into RAM. Memory-mapping is off and it isn't read from disk on demand.
                  </p>
                )}
                {engineLacksLazyMode && perLayerEmbdBytes > 0 && turnsMmapOff(effectiveMemory, MMAP_OFF_LOAD_MODES) && (
                  <p className="text-[11px] text-warning">
                    {activeEngine?.name ?? 'This engine'} can't read this model's {fmtSize(perLayerEmbdBytes)} per-layer embedding table from disk, so it stays in RAM as it's used.
                    {engineWithLazyMode && perLayerEmbdBytes > LAZY_AUTO_THRESHOLD_BYTES ? ` ${engineWithLazyMode.name} can.` : ''}
                  </p>
                )}
                {perLayerEmbdBytes > 0 && locksTableIntoRam(effectiveMemory, MMAP_LOCKING_LOAD_MODES) && (
                  <p className="text-[11px] text-warning">
                    Locks this model's {fmtSize(perLayerEmbdBytes)} per-layer embedding table into RAM.
                  </p>
                )}
                {hasFlag('--no-mmap') && (
                  <Toggle
                    label="Disable memory-mapping"
                    hint="Reads the model into RAM instead of mapping the file (--no-mmap). Slower to load, but avoids page-cache thrashing — and it's the known fix for the load hang on AMD unified-memory APUs."
                    value={draft.noMmap === true}
                    onChange={(v) => { track('models', 'set_model_no_mmap'); set('noMmap', v) }}
                  />
                )}
                {hasFlag('--cache-ram') && (
                  <Row label="Prompt cache RAM (MiB)" hint="--cache-ram: RAM llama.cpp keeps finished prompts in, so returning to an earlier chat skips re-processing. Blank = engine default (8192). 0 turns it off and gives that RAM back.">
                    <DefaultableNumberInput value={draft.cacheRam} placeholder="8192" min={0} max={1048576} step={256} onChange={(v) => set('cacheRam', v === undefined ? undefined : Math.round(v))} />
                  </Row>
                )}
              </Section>
            )}
            </>)}

            {(isLlamaCpp || isVllm || isLitertLm) && (
              <>
                <SectionTitle>Custom flags</SectionTitle>
                <Section>
                  <Row label="Extra command-line flags" hint="Appended to the launch command last, so they can override anything above. Type the flag and its value together — e.g. --lora adapter.gguf — and press Enter. Quote a value that contains spaces.">
                    <div className="w-full" />
                  </Row>
                  <ChipListInput
                    value={draft.extraArgs}
                    onChange={(v) => set('extraArgs', v)}
                    emptyPlaceholder="Type a flag, press Enter"
                    tokenize
                  />
                </Section>
              </>
            )}

            {loadError && <p className="text-[12px]" style={{ color: 'var(--err)' }}>{loadError}</p>}

            <label className="flex cursor-pointer items-center gap-2 pt-1 text-[13px] text-ink">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="h-4 w-4 accent-[var(--accent)]"
              />
              Remember these settings
              <span className="text-[11px] text-faint">
                {remember ? "· saved as this model's default" : '· this load only'}
              </span>
            </label>

            <div className="flex items-center gap-2">
              <Button
                className="flex-1"
                onClick={() => {
                  track('models', 'load_model_with_settings')
                  // Sequence: persist (when remembering) → then (re)load. Firing both
                  // at once raced the profile write against the reload. The loader
                  // reports a refusal itself — otherwise a bad param silently stops
                  // the engine and the model "never loads again" with no feedback.
                  // Only what the user set: a control left alone keeps the model's own or the automatic value.
                  const chosen = userSetPayload(userSet)
                  const fireLoad = () => loader.requestLoad(detail, { overrides: chosen })
                  if (remember) {
                    actions.save.mutate({ key: detail.key, profile: chosen, engineId: activeEngine?.id ?? '*' }, { onSuccess: fireLoad, onError: fireLoad })
                  } else {
                    fireLoad()
                  }
                  onClose()
                }}
                disabled={loader.isPending}
              >
                <Zap size={14} />
                {detail.loaded ? 'Reload' : 'Load model'}
              </Button>
              <Button variant="outline" onClick={() => { track('models', 'save_model_settings'); actions.save.mutate({ key: detail.key, profile: userSetPayload(userSet), engineId: activeEngine?.id ?? '*' }) }} disabled={actions.save.isPending} title="Save without reloading">
                <Save size={14} />
                Save
              </Button>
              <Button variant="ghost" onClick={() => { track('models', 'reset_model_settings'); actions.reset.mutate({ key: detail.key, engineId: activeEngine?.id ?? '*' }) }} disabled={actions.reset.isPending} title="Reset to defaults">
                <RotateCcw size={14} />
              </Button>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
    <AutoTuneResultDialog
      result={benchDone && benchHere ? benchState?.result : undefined}
      modelName={detail?.name}
      onSave={onTuneSave}
      onCancel={onTuneCancel}
    />
    </>
  )
}

// ── Resizable panel (desktop) ────────────────────────────────────────────────
// The panel width is one CSS var, `--tllm-config-w`, read by both the panel and
// the shell's right-pad — so updating it resizes both in lock-step. We drag it,
// clamp it, and remember it across opens.
const CONFIG_WIDTH_KEY = 'tllm-config-w'
const CONFIG_MIN_W = 360
/** Largest the panel may grow: never wider than ~760px, and always leave room for content. */
function configMaxW() {
  return Math.max(CONFIG_MIN_W, Math.min(760, window.innerWidth - 220))
}
function readSavedConfigWidth(): string | null {
  try {
    return localStorage.getItem(CONFIG_WIDTH_KEY)
  } catch {
    return null
  }
}

/** Thin drag handle on the panel's left seam; updates `--tllm-config-w` live. */
function ConfigResizeHandle() {
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // Left button only; ignore on touch-less right/middle clicks.
    if (e.button !== 0) return
    e.preventDefault()
    const root = document.documentElement
    root.classList.add('tllm-resizing')
    const onMove = (ev: PointerEvent) => {
      // Panel is docked right, so its width is the distance from the right edge.
      const w = Math.min(Math.max(window.innerWidth - ev.clientX, CONFIG_MIN_W), configMaxW())
      root.style.setProperty('--tllm-config-w', `${Math.round(w)}px`)
    }
    const onUp = () => {
      root.classList.remove('tllm-resizing')
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      try {
        localStorage.setItem(CONFIG_WIDTH_KEY, getComputedStyle(root).getPropertyValue('--tllm-config-w').trim())
      } catch {
        /* ignore quota / disabled storage */
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
  return (
    <div
      className="tllm-config-resizer"
      onPointerDown={onPointerDown}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panel"
    />
  )
}

/** One label/value line in the auto-tune config table; `tag` badges a value's source. */
function ConfigRow({ label, value, tag }: { label: string; value: ReactNode; tag?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-[3px]">
      <span className="text-muted">{label}</span>
      <span className="flex items-center gap-1.5">
        {tag && (
          <span
            className="rounded px-1 py-0.5 text-[10px] font-medium uppercase tracking-wide"
            style={{ color: 'var(--accent)', background: 'color-mix(in srgb, var(--accent) 12%, transparent)' }}
          >
            {tag}
          </span>
        )}
        <span className="font-mono text-ink">{value}</span>
      </span>
    </div>
  )
}

function ConfigSection({ title }: { title: string }) {
  return <div className="mt-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wide text-faint first:mt-0 first:pt-0">{title}</div>
}

/** Shown when an auto-tune run finishes: the COMPLETE winning config as a table + Save/Cancel.
 *  Both close the model dialog (handled by the parent); Save persists the tuned profile, Cancel
 *  discards it. Sampling rows read from the model's HF card are tagged "from card" (ADR-099). */
function AutoTuneResultDialog({
  result,
  modelName,
  onSave,
  onCancel,
}: {
  result?: {
    params: { ctx: number; ngl: number; nglFit?: boolean; nCpuMoe: number; nCpuMoeFit?: boolean; parallel: number; kvTypeK: string; flashAttn: string }
    tps: number
    prefillTps?: number | null
    ttftMs?: number
    vramMb: number | null
    sampling?: CardSampling
    recommendedSampling?: CardSampling
    kvAdvisory?: string
  }
  modelName?: string
  onSave: (downloadLog: boolean) => void
  onCancel: () => void
}) {
  const [downloadLog, setDownloadLog] = useState(true)
  // AlertDialogAction/Cancel compose Radix's Close, so a click on Save ALSO reports the dialog
  // closing — which meant onCancel, i.e. POST /bench/cancel right behind /bench/save, and the
  // daemon's cancel drops the result the save needs (409 no_bench_result when it lands first).
  // Same guard as JevLoadConfirmHost: only a close no button answered (Escape) means Cancel.
  const answered = useRef(false)
  useEffect(() => {
    if (result) answered.current = false
  }, [result])
  const rec = result?.recommendedSampling
  const s = result?.sampling
  const fromCard = (k: keyof CardSampling) => rec?.[k] != null
  const anyFromCard = !!rec && (rec.temp != null || rec.topP != null || rec.topK != null || rec.minP != null)
  const samplingRows: { label: string; key: keyof CardSampling }[] = [
    { label: 'Temperature', key: 'temp' },
    { label: 'Top-K', key: 'topK' },
    { label: 'Top-P', key: 'topP' },
    { label: 'Min-P', key: 'minP' },
  ]
  return (
    <AlertDialog open={!!result} onOpenChange={(o) => { if (!o && !answered.current) onCancel() }}>
      <AlertDialogContent data-testid="models.tune_result.dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Auto-tune complete</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="flex flex-col gap-2.5 text-[13px]">
              <span className="text-muted">
                Fastest config found on your machine —{' '}
                <span className="font-mono font-medium" style={{ color: 'var(--ok)' }}>{result?.tps.toFixed(1)} tok/s</span>.
                Save applies this complete config to {modelName ?? 'this model'}:
              </span>

              {result && (
                <div className="rounded-md border border-border bg-panel-2 px-3 py-1.5">
                  <ConfigSection title="Runtime" />
                  <ConfigRow label="GPU layers" value={result.params.nglFit ? 'Auto-fit' : result.params.ngl} />
                  {(result.params.nCpuMoeFit || result.params.nCpuMoe > 0) && (
                    <ConfigRow label="MoE experts on CPU" value={result.params.nCpuMoeFit ? 'Auto-fit' : result.params.nCpuMoe} />
                  )}
                  <ConfigRow label="Context length" value={`${result.params.ctx.toLocaleString()} tok`} />
                  <ConfigRow label="KV cache type" value={result.params.kvTypeK} />
                  <ConfigRow label="Flash attention" value={result.params.flashAttn} />
                  {result.params.parallel > 1 && <ConfigRow label="Parallel requests" value={result.params.parallel} />}

                  <ConfigSection title="Sampling" />
                  {s ? (
                    samplingRows.map(({ label, key }) => (
                      <ConfigRow key={key} label={label} value={s[key] ?? '—'} tag={fromCard(key) ? 'from card' : undefined} />
                    ))
                  ) : (
                    <ConfigRow label="Sampling" value="model defaults" />
                  )}

                  <ConfigSection title="Measured" />
                  <ConfigRow label="Generation speed" value={`${result.tps.toFixed(1)} tok/s`} />
                  {result.prefillTps != null && <ConfigRow label="Prefill speed" value={`${result.prefillTps.toFixed(0)} tok/s`} />}
                  {result.vramMb != null && <ConfigRow label="VRAM used" value={`~${result.vramMb.toLocaleString()} MB`} />}
                  {result.ttftMs ? <ConfigRow label="First token" value={`${Math.round(result.ttftMs)} ms`} /> : null}
                </div>
              )}

              {result?.kvAdvisory && (
                <p className="text-[12px]" style={{ color: 'var(--warn)' }}>{result.kvAdvisory}</p>
              )}

              <span className="text-faint">
                {anyFromCard ? (
                  <>Values tagged <span style={{ color: 'var(--accent)' }}>from card</span> were read from the model's Hugging Face page. </>
                ) : (
                  <>No sampling recommendation was found on the model's card — sampling stays at your current values. </>
                )}
                Change any of these later in Sampling.
              </span>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <label className="mr-auto flex cursor-pointer items-center gap-1.5 text-[12px] text-muted">
            <input type="checkbox" data-testid="models.tune_result.download_log" checked={downloadLog} onChange={(e) => setDownloadLog(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--accent)]" />
            Download run log
          </label>
          <AlertDialogCancel onClick={() => { answered.current = true; track('models', 'dismiss_autotune_result'); onCancel() }}>Cancel</AlertDialogCancel>
          <AlertDialogAction data-testid="models.tune_result.save" onClick={() => { answered.current = true; track('models', 'save_autotune_result'); onSave(downloadLog) }}>Save</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

// ── VRAM bar (spec 05 §6 verdict colors) ─────────────────────────────────────
// 'fit': llama.cpp's fit places the model, so the estimate is for the whole model on the GPU and an overflow is not an
// error (llama.cpp keeps the rest in system RAM): never the error colour.
function VramBar({ estMb, totalMb, verdict, mode = 'pinned' }: { estMb: number; totalMb: number; verdict: string; mode?: 'pinned' | 'fit' }) {
  if (verdict === 'cpu' || totalMb === 0) {
    return <div className="rounded-md border border-border bg-panel-2 px-3 py-2 text-[12px] text-muted">CPU-only — no GPU detected.</div>
  }
  const { color, label } = mode === 'fit' ? fitVerdictLook(verdict) : pinnedVerdictLook(verdict)
  const pct = Math.min(100, Math.round((estMb / totalMb) * 100))
  return (
    <div className="rounded-md border border-border bg-panel-2 px-3 py-2.5">
      <div className="mb-1.5 flex items-center justify-between text-[12px]">
        <span className="text-muted">{mode === 'fit' ? 'Estimated VRAM with the whole model on the GPU' : 'Estimated VRAM'}</span>
        <span style={{ color }}>~{(estMb / 1000).toFixed(1)} / {(totalMb / 1000).toFixed(1)} GB · {label}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full" style={{ background: 'var(--border)' }}>
        <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: color }} />
      </div>
      {mode === 'fit' && <p className="mt-1.5 text-[11px] text-muted">Auto-fit is on: llama.cpp keeps whatever doesn't fit in system RAM.</p>}
    </div>
  )
}

function pinnedVerdictLook(verdict: string): { color: string; label: string } {
  if (verdict === 'fits') return { color: 'var(--ok)', label: 'fits comfortably' }
  if (verdict === 'tight') return { color: 'var(--warn)', label: 'may slow under desktop load' }
  return { color: 'var(--err)', label: 'will spill to system RAM — expect severe slowdown' }
}

function fitVerdictLook(verdict: string): { color: string; label: string } {
  if (verdict === 'fits') return { color: 'var(--ok)', label: 'fits' }
  if (verdict === 'tight') return { color: 'var(--warn)', label: 'fits' }
  return { color: 'var(--warn)', label: "won't all fit: llama.cpp keeps the rest in system RAM" }
}

// ── Auto-tune card (spec 09 §1): one button → inline mini-log + cancel → result ──
function AutoTune({
  running, done, step, bestTps, resultError, benchTps, tuned, loaded, startError, pending, onStart, onCancel,
}: {
  running: boolean
  done: boolean
  step?: string
  bestTps?: number
  resultError?: string
  benchTps: number | null
  tuned: boolean
  loaded: boolean
  startError: string | null
  pending: boolean
  onStart: () => void
  onCancel: () => void
}) {
  return (
    <div className="rounded-lg border border-border bg-panel p-3">
      {running ? (
        // Live mini-log: current step + best-so-far, with a Cancel button.
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-[13px] text-ink">
              <Gauge size={14} className="animate-pulse" style={{ color: 'var(--accent)' }} />
              Auto-tuning…
            </div>
            <Button variant="outline" onClick={() => { track('models', 'cancel_autotune'); onCancel() }}>
              <X size={14} />
              Cancel
            </Button>
          </div>
          <p className="font-mono text-[12px] text-muted">{step ?? 'Preparing…'}</p>
          {bestTps !== undefined && (
            <p className="text-[12px] text-ink">Best so far: <span className="font-mono" style={{ color: 'var(--ok)' }}>{bestTps.toFixed(1)} tok/s</span></p>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                <Gauge size={14} style={{ color: 'var(--accent)' }} />
                Auto-tune
              </div>
              <p className="text-[11px] text-faint">
                {benchTps !== null
                  ? `Tuned: ${benchTps.toFixed(1)} tok/s on your machine${tuned ? ' · settings applied below' : ''}`
                  : 'Measures real speed on your hardware and saves the fastest settings (~3 min).'}
              </p>
            </div>
            <Button variant="outline" data-testid="models.detail.autotune" onClick={() => { track('models', 'start_autotune'); onStart() }} disabled={pending}>
              <Zap size={14} />
              {loaded ? 'Stop & benchmark' : 'Auto-tune'}
            </Button>
          </div>
          {done && bestTps !== undefined && !resultError && (
            <p className="text-[12px] text-ink">Done — <span className="font-mono" style={{ color: 'var(--ok)' }}>{bestTps.toFixed(1)} tok/s</span>. Saved as this model's default.</p>
          )}
          {done && resultError && <p className="text-[12px]" style={{ color: 'var(--warn)' }}>{resultError}</p>}
          {done && benchTps !== null && resultError && (
            <p className="text-[12px] text-faint">Previous run: {benchTps.toFixed(1)} tok/s (this run failed)</p>
          )}
          {startError && <p className="text-[12px]" style={{ color: 'var(--err)' }}>{startError}</p>}
        </div>
      )}
    </div>
  )
}

// ── small form primitives (native inputs, design-token styled) ───────────────
function Section({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-3">{children}</div>
}
function SectionTitle({ children }: { children: ReactNode }) {
  return <div className="text-[12px] font-semibold uppercase tracking-wide text-faint">{children}</div>
}

function Slider({ label, hint, value, min, max, step, onChange, fmt }: {
  label: string; hint?: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; fmt?: (v: number) => string
}) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[13px] text-ink">{label}</span>
        <span className="font-mono text-[12px] text-muted">{fmt ? fmt(value) : value}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
      {hint && <p className="mt-0.5 text-[11px] text-faint">{hint}</p>}
    </div>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      {/* min-w-0 lets a long hint wrap instead of forcing the row wider than the
          (resizable, often narrow) panel; shrink-0 keeps the control fully visible. */}
      <div className="min-w-0">
        <div className="text-[13px] text-ink">{label}</div>
        {hint && <div className="text-[11px] text-faint">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function NumberInput({ value, min, max, step = 1, onChange }: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
  return (
    <input
      type="number"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))}
      className="w-20 rounded-md border border-border bg-bg px-2 py-1 text-right text-[13px] text-ink outline-none"
    />
  )
}

/** Number input that treats `undefined` as "engine default". Shows a faint placeholder with
 *  the default value and a × reset button when the user has set an explicit override. */
function DefaultableNumberInput({ value, placeholder, min, max, step = 1, onChange }: {
  value: number | undefined; placeholder: string; min: number; max: number; step?: number
  onChange: (v: number | undefined) => void
}) {
  // The text as typed, while the field is being edited. Clamping into [min, max] on every
  // keystroke (and writing that back into the field) made a fraction with min > 0 untypable:
  // the "0" of "0.25" snapped to min (0.01) and the rest was appended to that. A prefix of a
  // valid value can sit below `min`, so `min` is applied on blur; `max` still applies live.
  const [text, setText] = useState<string | null>(null)
  return (
    <div className="flex items-center gap-1">
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={text ?? value ?? ''}
        placeholder={placeholder}
        onChange={(e) => {
          const raw = e.target.value
          setText(raw)
          if (raw === '') onChange(undefined)
          else if (Number.isFinite(Number(raw))) onChange(Math.min(max, Number(raw)))
        }}
        onBlur={() => {
          if (text && Number.isFinite(Number(text))) onChange(Math.max(min, Math.min(max, Number(text))))
          setText(null)
        }}
        className="w-20 rounded-md border border-border bg-bg px-2 py-1 text-right text-[13px] text-ink outline-none placeholder:text-faint"
      />
      {value !== undefined && (
        <button type="button" onClick={() => { track('models', 'reset_model_setting_field'); onChange(undefined) }} className="shrink-0 text-faint hover:text-ink" title="Reset to default">×</button>
      )}
    </div>
  )
}

function Select({ value, options, labels, onChange }: { value: string; options: string[]; labels?: Record<string, string>; onChange: (v: string) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className="rounded-md border border-border bg-bg px-2 py-1 text-[13px] text-ink outline-none">
      {options.map((o) => (
        <option key={o} value={o}>{labels && Object.hasOwn(labels, o) ? labels[o] : o}</option>
      ))}
    </select>
  )
}

function Segmented({ value, options, onChange }: { value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <div className="flex overflow-hidden rounded-md border border-border">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          onClick={() => { track('models', 'set_model_setting_option'); onChange(o) }}
          className="px-2.5 py-1 text-[12px] capitalize transition-colors"
          style={{ background: value === o ? 'var(--accent)' : 'transparent', color: value === o ? 'var(--on-accent)' : 'var(--muted)' }}
        >
          {o}
        </button>
      ))}
    </div>
  )
}

/** A GPU label like "GPU 0 · NVIDIA RTX 5070 Ti (16 GB)". */
function fmtGpu(g: SysGpu, i: number): string {
  const vram = g.vramMb ? ` (${Math.round(g.vramMb / 1024)} GB)` : ''
  return `GPU ${i}${g.name ? ` · ${g.name}` : ''}${vram}`
}

/** Native select over GPU indices; `allowAuto` adds an Auto (-1) option. */
function GpuPicker({ gpus, value, allowAuto, onChange }: {
  gpus: SysGpu[]; value: number; allowAuto: boolean; onChange: (i: number) => void
}) {
  return (
    <select
      value={String(value)}
      onChange={(e) => onChange(Number(e.target.value))}
      className="min-w-0 max-w-[260px] rounded-md border border-border bg-bg px-2 py-1 text-[13px] text-ink outline-none"
    >
      {allowAuto && <option value="-1">Auto</option>}
      {gpus.map((g, i) => (
        <option key={i} value={String(i)}>{fmtGpu(g, i)}</option>
      ))}
    </select>
  )
}

/** llama.cpp / TurboQuant multi-GPU controls: split mode + main GPU + optional
 *  per-GPU tensor-split proportions (ADR-054). */
function GpuSplitControls({ gpus, gpu, setG }: {
  gpus: SysGpu[]
  gpu: LoadProfile['gpu']
  setG: <K extends keyof LoadProfile['gpu']>(k: K, v: LoadProfile['gpu'][K]) => void
}) {
  const custom = gpu.tensorSplit.length > 0
  return (
    <>
      <Row label="Split mode" hint="layer = by layers (default) · row = tensor-parallel · none = single GPU.">
        <Segmented value={gpu.splitMode} options={['layer', 'row', 'none']} onChange={(v) => setG('splitMode', v as LoadProfile['gpu']['splitMode'])} />
      </Row>
      {gpu.splitMode === 'none' ? (
        <Row label="GPU" hint="Which GPU to load the model on.">
          <GpuPicker gpus={gpus} value={gpu.mainGpu >= 0 ? gpu.mainGpu : 0} allowAuto={false} onChange={(i) => setG('mainGpu', i)} />
        </Row>
      ) : (
        <>
          <Row label="Main GPU" hint="Holds the KV cache / small tensors. Auto lets the engine choose.">
            <GpuPicker gpus={gpus} value={gpu.mainGpu} allowAuto onChange={(i) => setG('mainGpu', i)} />
          </Row>
          <Toggle
            label="Custom GPU split"
            hint="Off = even split across GPUs. On = set each GPU's share."
            value={custom}
            onChange={(on) => setG('tensorSplit', on ? gpus.map(() => 1) : [])}
          />
          {custom && (
            <div className="flex flex-col gap-2 pl-1">
              {gpus.map((g, i) => (
                <Row key={i} label={fmtGpu(g, i)}>
                  <NumberInput
                    value={gpu.tensorSplit[i] ?? 0}
                    min={0}
                    max={100}
                    onChange={(v) => setG('tensorSplit', gpus.map((_, j) => (j === i ? v : gpu.tensorSplit[j] ?? 0)))}
                  />
                </Row>
              ))}
            </div>
          )}
        </>
      )}
    </>
  )
}

const SPEC_LABEL: Record<LoadProfile['speculative'], string> = { off: 'Off', mtp: 'MTP', nextn: 'NextN', draft: 'Draft', dflash: 'DFlash' }

function SpecSegmented({ value, options, onChange }: {
  value: LoadProfile['speculative']; options: Array<LoadProfile['speculative']>; onChange: (v: LoadProfile['speculative']) => void
}) {
  return (
    <div className="flex overflow-hidden rounded-md border border-border">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          onClick={() => { track('models', 'set_model_setting_option'); onChange(o) }}
          className="px-2.5 py-1 text-[12px] transition-colors"
          style={{ background: value === o ? 'var(--accent)' : 'transparent', color: value === o ? 'var(--on-accent)' : 'var(--muted)' }}
        >
          {SPEC_LABEL[o]}
        </button>
      ))}
    </div>
  )
}

/** Draft-model picker for `draft`/`dflash` speculative modes. A draft model's own GGUF arch
 *  tag is deliberately NOT the target's (e.g. a Qwen3.8-27B target pairs with a 5-block/1.9B
 *  "dflash"-arch draft) — architecture equality would hide the one correct file. The reliable
 *  signal instead is the source HF repo: draft models are almost always published alongside
 *  their target. Defaults to same-repo-only when that yields at least one candidate, with an
 *  escape hatch for the (rarer) cross-repo case. Mirrors RoutineFormFields' model select
 *  (orphan-value fallback included, since a profile can carry a `draftModelPath` for a file
 *  that's since been removed from the library). */
function DraftModelSelect({ hint, value, onChange, sourceRepo, excludePath }: {
  hint?: string; value: string; onChange: (v: string) => void; sourceRepo?: string | null; excludePath?: string
}) {
  const modelsQ = useModels()
  // Only what llama.cpp can take as a draft: a draft model, or a GGUF chat model the selected engine runs. The list
  // held every scanned model, so it offered a .litertlm bundle, an MLX folder or a Jev/Laya model, hidden everywhere else, and llama.cpp
  // then failed the load on it. Settings' "Show models for every engine" does not reach this list: a draft is passed
  // to llama.cpp as a file it must read, never loaded as a model of its own.
  const library = modelsQ.data?.models ?? []
  const all = library.filter(
    (m) => m.path !== excludePath && m.format === 'gguf' && (m.draft || (m.compatibleWithActiveEngine && !m.embedding && isChatModel(m))),
  )
  const sameRepo = sourceRepo ? all.filter((m) => m.sourceRepo === sourceRepo) : []
  const [showAll, setShowAll] = useState(false)
  const scoped = sameRepo.length > 0 && !showAll
  const models = scoped ? sameRepo : all
  const orphanPath = value && !models.some((m) => m.path === value) ? value : null
  // A saved draft outside the list says why: one the same-repo scope leaves out reads as the model it is, one still in
  // the library that cannot be a draft says so, and only one the library no longer has says it is gone.
  const orphanModel = orphanPath ? library.find((m) => m.path === orphanPath) : undefined
  const orphanLabel = !orphanModel
    ? `${orphanPath} (not in the current library)`
    : all.includes(orphanModel)
      ? `${orphanModel.name} · ${orphanModel.quant} — ${orphanModel.dir}`
      : `${orphanPath} (not usable as a draft)`
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <div className="text-[12px] text-ink">Draft model{hint && <span className="ml-1 text-faint">{hint}</span>}</div>
        {sameRepo.length > 0 && (
          <button type="button" onClick={() => setShowAll((s) => !s)} className="text-[11px] text-faint hover:text-ink">
            {showAll ? 'Show same-repo only' : 'Show all models'}
          </button>
        )}
      </div>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-border bg-bg px-2 py-1 text-[12px] text-ink outline-none"
      >
        <option value="">Choose a model…</option>
        {orphanPath && <option value={orphanPath} title={orphanPath}>{orphanLabel}</option>}
        {models.map((m) => (
          <option key={m.key} value={m.path} title={m.path}>
            {m.name} · {m.quant} — {m.dir}
          </option>
        ))}
      </select>
      {scoped && <p className="text-[11px] text-faint">From {sourceRepo} — the source repo usually ships the matching draft.</p>}
      {/* Its placeholder alone read as an empty drop-down. Not the pickers' engine hint: Settings' "Show models for every
          engine" does not reach this list (above). */}
      {modelsQ.data !== undefined && all.length === 0 && (
        <p className="text-[11px] text-faint">No models found. A draft is a GGUF chat model the selected engine runs.</p>
      )}
    </div>
  )
}

function PathField({ label, hint, value, placeholder, onChange }: {
  label: string; hint?: string; value: string; placeholder?: string; onChange: (v: string) => void
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-[12px] text-ink">{label}{hint && <span className="ml-1 text-faint">{hint}</span>}</div>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-border bg-bg px-2 py-1 font-mono text-[12px] text-ink outline-none placeholder:text-faint"
      />
    </div>
  )
}

/** Generic chip-list text input: type, press Enter (or blur), get a removable chip.
 *  Used for stop strings and for custom/raw engine flags (extraArgs) — same shape.
 *
 *  `tokenize` (extraArgs only, GitHub #221) makes one chip per argv element: typing
 *  `--load-mode dio` yields two chips, matching what the daemon will actually launch.
 *  It must stay OFF for stop strings, where a space inside a value is meaningful.
 *  It also turns off the duplicate check, because argv is a sequence, not a set —
 *  `--lora a.gguf --lora b.gguf` legitimately repeats a token, and silently swallowing
 *  the repeat produces a command the user never asked for. Stop strings keep the check:
 *  they ARE a set, so a duplicate entry is a pure no-op and only clutters the list. */
function ChipListInput({ value, onChange, placeholder = 'Add another…', emptyPlaceholder, tokenize = false }: {
  value: string[]; onChange: (v: string[]) => void; placeholder?: string; emptyPlaceholder: string; tokenize?: boolean
}) {
  const [input, setInput] = useState('')
  const add = (s: string) => {
    if (tokenize) {
      const tokens = tokenizeExtraArgs([s])
      if (tokens.length) onChange([...value, ...tokens])
    } else {
      const t = s.trim()
      if (t && !value.includes(t)) onChange([...value, t])
    }
    setInput('')
  }
  return (
    <div className="flex flex-col gap-1.5">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {/* Keyed and removed by index, not by text: with `tokenize` on, repeated argv
              tokens are legal, so the value is no longer unique per chip. */}
          {value.map((s, i) => (
            <span key={`${i}:${s}`} className="flex items-center gap-0.5 rounded border border-border bg-panel-2 px-1.5 py-0.5 font-mono text-[11px] text-ink">
              {s}
              <button type="button" onClick={() => { track('models', 'remove_model_setting_chip'); onChange(value.filter((_, j) => j !== i)) }} className="ml-0.5 text-muted hover:text-[var(--err)]">×</button>
            </span>
          ))}
        </div>
      )}
      <input
        type="text"
        value={input}
        placeholder={value.length ? placeholder : emptyPlaceholder}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); add(input) }
          if (e.key === 'Backspace' && !input && value.length) onChange(value.slice(0, -1))
        }}
        onBlur={() => { if (input.trim()) add(input) }}
        className="w-full rounded-md border border-border bg-bg px-2 py-1 font-mono text-[12px] text-ink outline-none placeholder:text-faint"
      />
    </div>
  )
}

function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3">
      <div className="min-w-0">
        <span className="text-[13px] text-ink">{label}</span>
        {hint && <p className="text-[11px] text-faint">{hint}</p>}
      </div>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 shrink-0 accent-[var(--accent)]" />
    </label>
  )
}

/** Effective threads when "Auto" (0) is chosen — half the logical cores. */
function autoThreads(cores: number): number {
  return Math.max(1, Math.floor((cores || 2) / 2))
}

function fmtSize(b: number): string {
  return b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`
}
