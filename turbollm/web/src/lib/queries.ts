// TanStack Query hooks: status poll + engines list, plus engine mutations that
// invalidate the relevant queries on success (spec 00 §4).

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
  type UseQueryResult,
} from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { modelsRefetchInterval } from './models-poll'
import { pollWhileLive } from './live-events'
import {
  activateEngine,
  addEngine,
  addModelDir,
  browseFs,
  cancelDownload,
  enqueueDownload,
  getApiKeys,
  getConnect,
  getEngineBackends,
  getGitBranch,
  getGitBranches,
  getHwStats,
  getModelDetail,
  getModelDirs,
  getModels,
  getNetworkInfo,
  getSysInfo,
  getTelemetryPreview,
  getTelemetryLog,
  regenerateMachineId,
  cancelBackendDownload,
  cancelBench,
  saveBench,
  createApiKey,
  deleteApiKey,
  deleteEngineBackend,
  enableBackend,
  purgeEngine,
  deleteEngineBuild,
  forgetCustomEngineSource,
  updateBackend,
  updateVllm,
  updateSglang,
  updateLitertLm,
  updateMlx,
  updateRapidMlx,
  updateMlxVlm,
  updateLaya,
  updateTurboquant,
  updateKoboldcpp,
  updateLlamafile,
  getEngineUpdates,
  getAppUpdate,
  setAppUpdatePolicy,
  dismissAppUpdate,
  setEngineUpdatePolicy,
  getStatus,
  getTokenUsage,
  startBench,
  getSettings,
  installComfyGate,
  uninstallComfyGate,
  hfRepo,
  hfSearch,
  hfTokenTest,
  installBackend,
  installMlx,
  installRapidMlx,
  installMlxVlm,
  installLaya,
  installVllm,
  installOneCatVllm,
  installSglang,
  installLitertLm,
  installTurboquant,
  installStrata,
  installMoshi,
  installKoboldcpp,
  installLlamafile,
  getEngineCatalog,
  getEngineRecommendation,
  getBuildPrereqs,
  runBuild as apiRunBuild,
  cancelBuild,
  provisionCuda as apiProvisionCuda,
  installPrereq as apiInstallPrereq,
  listDownloads,
  listEngines,
  loadModel,
  pauseDownload,
  removeDownload,
  resumeDownload,
  removeEngine,
  disableCustomEngine,
  removeModelDir,
  renameEngine,
  scanEngineFolder,
  uploadEngineZip,
  listReleaseAssets,
  startReleaseInstall,
  getReleaseInstall,
  updateEngine,
  setPrimaryModelDir,
  reprobeEngine,
  rescanModels,
  resetModelProfile,
  addMcpServer,
  updateMcpServer,
  deleteMcpServer,
  fetchChatAgents,
  addChatAgent,
  updateChatAgent,
  deleteChatAgent,
  fetchModelPresets,
  createModelPreset,
  updateModelPreset,
  deleteModelPreset,
  applyModelPreset,
  fetchBuiltinAgentOverrides,
  saveBuiltinAgentOverride,
  resetBuiltinAgentOverride,
  restartDaemon,
  restartEngine,
  saveModelProfile,
  setModelHidden,
  saveSettings,
  startEngine,
  stopEngine,
  type DaemonSettingsPatch,
  type McpServer,
  type CustomAgent,
  type BuiltinAgentOverride,
  type SysInfo,
  type TelemetryLevel,
  getAgentAvailability,
  getSandboxRuntime,
  installSandboxRuntime,
  cancelSandboxRuntime,
  removeSandboxRuntime,
  type SandboxRuntimeState,
  ApiError,
} from './api'
import { toast } from '../components/ui/sonner'
import { useJevLoadStore } from '../stores/jev-load'
import type {
  BenchState,
  BuildPrereqs,
  DownloadRecord,
  DownloadsList,
  HeldDownload,
  Engine,
  EngineBackends,
  EngineCatalog,
  EngineRecommendationResult,
  EngineStats,
  EngineUpdates,
  AppUpdate,
  EnginesList,
  UpdatePolicy,
  HfRepoDetail,
  HfSearchCategory,
  HfSearchRows,
  HfSortOption,
  HwUsage,
  UserSetProfile,
  ModelDetail,
  ModelDirs,
  ModelPreset,
  ModelsList,
  ReleaseInstallPlan,
  Status,
  TokenUsageStats,
  TokenUsageRange,
} from './types'
// SysInfo is defined in api.ts (not types.ts) — re-export for convenience
export type { SysInfo }

export const queryKeys = {
  status: ['status'] as const,
  engines: ['engines'] as const,
  engineBackends: ['engine-backends'] as const,
  engineCatalog: ['engine-catalog'] as const,
  engineRecommendation: ['engine-recommendation'] as const,
  engineUpdates: ['engine-updates'] as const,
  releaseAssets: (repo: string) => ['release-assets', repo] as const,
  releaseInstall: ['release-install'] as const,
  appUpdate: ['app-update'] as const,
  models: ['models'] as const,
  modelDirs: ['modeldirs'] as const,
  downloads: ['downloads'] as const,
  agentAvailability: ['agent-availability'] as const,
  sandboxRuntime: ['sandbox-runtime'] as const,
  tokenUsage: (range: TokenUsageRange) => ['token-usage', range] as const,
  hwStats: ['hwstats'] as const,
}

/** Which terminal-agent CLIs are installed. Refetched on window focus so installing one in a
 *  terminal outside TurboLLM is picked up without a reload; the daemon caches the probe briefly so
 *  this staying live costs almost nothing. Polled every 2 s while the daemon reports an install
 *  running: a page that did not start it (reloaded mid-install, another tab) has no request of its
 *  own to wait on, and learns that it ended only from this. */
export function useAgentAvailability() {
  return useQuery({
    queryKey: queryKeys.agentAvailability,
    queryFn: getAgentAvailability,
    staleTime: 5_000,
    refetchOnWindowFocus: true,
    refetchInterval: (q) => (q.state.data?.agents.some((a) => a.installing) ? 2000 : false),
  })
}

/** The Python sandbox's runtime (GitHub #52), read only while its Settings row is open. The daemon announces each
 *  tenth of a download (`sandboxRuntime`); the 1 s poll while one runs is the safety net for a closed stream. */
export function useSandboxRuntime(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.sandboxRuntime,
    queryFn: getSandboxRuntime,
    enabled,
    retry: false,
    refetchInterval: (q) => (q.state.data?.job.state === 'running' ? 1000 : false),
  })
}

/** Download, cancel or remove the sandbox runtime; each answers with the new state. */
export function useSandboxRuntimeActions() {
  const qc = useQueryClient()
  const onSuccess = (state: SandboxRuntimeState) => qc.setQueryData(queryKeys.sandboxRuntime, state)
  return {
    install: useMutation({ mutationFn: installSandboxRuntime, onSuccess }),
    cancel: useMutation({ mutationFn: cancelSandboxRuntime, onSuccess }),
    remove: useMutation({ mutationFn: removeSandboxRuntime, onSuccess }),
  }
}

/** How often an idle status refetches while the invalidation stream is open (live-events.ts): the daemon
 *  announces `status` on every engine state change and when a generation starts or ends, so this only
 *  catches the fields nothing announces (a background task, remote access). */
const STATUS_FALLBACK_POLL_MS = 15_000

/** Status poll every 2s, paused when the tab is hidden (spec 00 §4), or every
 *  {@link STATUS_FALLBACK_POLL_MS} while the invalidation stream is open. Polls at 1s while
 *  {@link statusChangesEverySecond}, so the inline progress, the "Loading model… (Ns)" counter and the
 *  live "Generating…" indicator stay live (spec 09 §1). */
export function useStatus(): UseQueryResult<Status> {
  const qc = useQueryClient()
  return useQuery({
    queryKey: queryKeys.status,
    queryFn: async () => {
      const previous = qc.getQueryData<Status>(queryKeys.status)
      const next = await getStatus()
      const key = next.engine?.state === 'running' ? next.model?.key : undefined
      const previousKey = previous?.engine?.state === 'running' ? previous.model?.key : undefined
      // A fast switch can go from stopping (or the old model running) to the new model running
      // between status polls. The library can then miss "starting" and stop polling before it
      // ever sees the new model as loaded. Reconcile once when status first sees it running.
      if (key && key !== previousKey) {
        const filter = { queryKey: queryKeys.models, exact: true }
        const library = qc.getQueryData<ModelsList>(filter.queryKey)
        if (library?.models.some((m) => m.key === key && !m.loaded)) {
          void qc.invalidateQueries(filter)
        } else if (!library && qc.getQueryState(filter.queryKey)?.fetchStatus === 'fetching') {
          // An initial read can still be carrying the pre-switch list. With no data in the
          // cache, invalidation alone would join that read. Discard it and fetch once more.
          void qc.cancelQueries(filter).then(() => qc.invalidateQueries(filter))
        }
      }
      return next
    },
    refetchInterval: (q) => (statusChangesEverySecond(q.state.data) ? 1000 : pollWhileLive(2000, STATUS_FALLBACK_POLL_MS)),
    refetchIntervalInBackground: false,
    // Keep the prior value visible while a poll is in flight to avoid flicker.
    placeholderData: (prev) => prev,
    retry: false,
  })
}

/** Whether the status shows work whose progress moves continuously with nothing announcing each step: an
 *  auto-tune sweep, an engine build, an engine backend download, a generation, or a model still loading. */
export function statusChangesEverySecond(s: Status | undefined): boolean {
  if (!s) return false
  return Boolean(s.bench?.running || s.engineBuild?.active || s.engineProvision?.active)
    || (s.engineStats?.activeRequests ?? 0) > 0
    || modelLoading(s)
}

function modelLoading(s: Status): boolean {
  return s.engine?.state === 'starting' || s.laya?.state === 'starting' || s.jev?.state === 'starting'
}

/** Live hardware usage (ADR-383). Polls only while `enabled` — which HardwareBar ties to
 *  the store's `hwBar` toggle and its own mountedness — so a user who turns the monitor off
 *  costs the daemon nothing (the sampler idle-stops 6 s after the last subscriber leaves).
 *  Cadence mirrors useStatus: 1 s while work is actively running (a generation, an auto-tune
 *  sweep, or an engine build — the moments the numbers matter most), 2 s otherwise.
 *  `placeholderData` keeps the last sample on screen while a poll is in flight, so the bar
 *  never flickers back to placeholders. */
export function useHwUsage(enabled: boolean): UseQueryResult<HwUsage> {
  const qc = useQueryClient()
  return useQuery({
    queryKey: queryKeys.hwStats,
    queryFn: getHwStats,
    enabled,
    refetchInterval: () => {
      const s = qc.getQueryData<Status>(queryKeys.status)
      return s?.bench?.running ||
        s?.engineBuild?.active ||
        (s?.engineStats?.activeRequests ?? 0) > 0
        ? 1000
        : 2000
    },
    refetchIntervalInBackground: false,
    placeholderData: (prev) => prev,
    retry: false,
  })
}

/** Token usage dashboard (Release 3) — a "check when visited" screen, not a live
 *  status indicator, so no polling: default TanStack refetch-on-focus/mount is enough.
 *  `placeholderData` keeps the previous range's data visible while a new range loads —
 *  besides avoiding a loading flicker on tab switch, this matters functionally: without
 *  it, `data` would briefly go undefined on every range switch, which would reroll
 *  anything memoized off a `data`-derived value (e.g. the fun-fact pick) even though nothing
 *  about the lifetime totals actually changed. */
export function useTokenUsage(range: TokenUsageRange = 'all', enabled = true): UseQueryResult<TokenUsageStats> {
  return useQuery({
    queryKey: queryKeys.tokenUsage(range),
    queryFn: () => getTokenUsage(range),
    enabled,
    placeholderData: (prev) => prev,
    retry: false,
  })
}

/** Auto-tune state (spec 09 §1), selected off the status poll (no extra request).
 *  Carries live progress while running and the lingering done/error result after. */
export function useBenchState(): BenchState | null {
  const { data } = useStatus()
  return data?.bench ?? null
}

/** Start / cancel an auto-tune sweep (spec 09 §1). Invalidates models + status so the
 *  saved profile + benchTps refresh once the run lands. */
export function useBenchActions() {
  const qc = useQueryClient()
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.status })
    void qc.invalidateQueries({ queryKey: queryKeys.models })
  }
  return {
    start: useMutation({
      // `base` carries the user's current config (dialog draft) so auto-tune fixes
      // its ctx + KV quant and sweeps only offload (spec 09 §1).
      mutationFn: (v: { key: string; base?: Parameters<typeof startBench>[1] }) => startBench(v.key, v.base),
      onSuccess: (_d, v) => {
        invalidate()
        void qc.invalidateQueries({ queryKey: ['model', v.key] })
      },
    }),
    cancel: useMutation({ mutationFn: () => cancelBench(), onSuccess: invalidate }),
    save: useMutation({
      mutationFn: () => saveBench(),
      onSuccess: (_d, _v) => {
        invalidate()
        void qc.invalidateQueries({ queryKey: ['model'] })
        // Auto-tune mints a preset and pins it server-side (bench.ts persistBest), so the
        // preset list and its pin are both stale after a save.
        void qc.invalidateQueries({ queryKey: ['model-presets'] })
      },
    }),
  }
}

/** Live running-session stats (B4), selected off the status poll (no extra
 *  request). Null unless the engine is running. */
export function useEngineStats(): EngineStats | null {
  const { data } = useStatus()
  return data?.engine.state === 'running' ? data.engineStats ?? null : null
}

/** `refetchInterval` is for a caller that waits on the list (onboarding's Model step); no caller polls by default. */
export function useEngines(options: Pick<UseQueryOptions<EnginesList>, 'refetchInterval'> = {}): UseQueryResult<EnginesList> {
  return useQuery({
    queryKey: queryKeys.engines,
    queryFn: listEngines,
    retry: false,
    ...options,
  })
}

/** The engine currently selected as active, derived from an `EnginesList` — centralized so
 *  `EnginesScreen` and `MonitorScreen` (issue #211) can't drift on how "the active engine" is
 *  computed (same "one rule, not two copies" reasoning as `workspace-nav.ts`'s
 *  `resolveNavTarget`). Deliberately keyed off SELECTION (`activeEngineId`), not run state:
 *  `manager.logPath()` on the daemon returns the last session's log even after a stop, so a
 *  selected-but-stopped engine still has a real, readable log worth showing — gating on
 *  `state !== 'stopped'` instead would hide that. */
export function activeEngineOf(list: EnginesList | undefined): Engine | null {
  const activeId = list?.activeEngineId ?? ''
  return list?.engines.find((e) => e.id === activeId) ?? null
}

/** The name of the engine running the loaded model when it is not the active one (an engine install or Enable activates
 *  another engine without stopping the model), else null. A screen that names the engine running a model shows this
 *  in its place, so it never says the selected engine runs a model another engine does. Takes a linked machine's
 *  status too (RemoteStatus): the Turbo Link façade serves the same engine block, without the serving fields from an
 *  older host. */
export function servingElsewhere(
  status: { engine?: Pick<Status['engine'], 'id' | 'servingId' | 'servingName'> | null } | null | undefined,
): string | null {
  const e = status?.engine
  if (!e?.servingId || e.servingId === e.id) return null
  return e.servingName || 'another engine'
}

/** Available llama.cpp backends + the hardware-recommended one (ADR-025).
 *  Polls while a provision is active so installed/active flags stay fresh. */
export function useEngineBackends(provisioning: boolean): UseQueryResult<EngineBackends> {
  return useQuery({
    queryKey: queryKeys.engineBackends,
    queryFn: getEngineBackends,
    refetchInterval: provisioning ? 2000 : false,
    retry: false,
  })
}

/** The engine catalog (ADR-044): browsable list of installable engines. Polls
 *  while a provision is active so the `installed` flag flips when vLLM finishes. */
export function useEngineCatalog(provisioning: boolean): UseQueryResult<EngineCatalog> {
  return useQuery({
    queryKey: queryKeys.engineCatalog,
    queryFn: getEngineCatalog,
    refetchInterval: provisioning ? 2000 : false,
    retry: false,
  })
}

/** Hardware-level engine recommendation over the WHOLE catalog (engine overhaul,
 *  Phase 2). Same `provisioning` gating as useEngineBackends so the fits refresh
 *  while an install runs. Hardware is stable, so a longer staleTime is fine. */
export function useEngineRecommendation(provisioning: boolean): UseQueryResult<EngineRecommendationResult> {
  return useQuery({
    queryKey: queryKeys.engineRecommendation,
    queryFn: getEngineRecommendation,
    refetchInterval: provisioning ? 2000 : false,
    retry: false,
  })
}

/** Guided compile-from-source prereqs (ADR-089). Detects the Windows/Linux + CUDA build
 *  toolchain. Disabled until the build guide opens so it doesn't probe on mount; the
 *  result is stable for the session, so cache it. */
export function useBuildPrereqs(enabled = true): UseQueryResult<BuildPrereqs> {
  return useQuery({
    queryKey: ['build-prereqs'],
    queryFn: getBuildPrereqs,
    enabled,
    staleTime: 60_000,
    retry: false,
  })
}

/** 1-click in-app build (ADR-100): start a compile + cancel. Progress streams via the
 *  status poll (`engineBuild`); on a settled build we refresh engines/catalog/status so
 *  the newly-built engine shows up + becomes active. */
export function useBuild() {
  const qc = useQueryClient()
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.engines })
    void qc.invalidateQueries({ queryKey: queryKeys.engineCatalog })
    void qc.invalidateQueries({ queryKey: queryKeys.engineUpdates })
    void qc.invalidateQueries({ queryKey: queryKeys.status })
  }
  return {
    start: useMutation({
      mutationFn: (v: { repoUrl: string; branch?: string; commit?: string; name?: string; patchUrl?: string; patchSha256?: string }) => apiRunBuild(v),
      onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.status }),
    }),
    cancel: useMutation({ mutationFn: () => cancelBuild(), onSuccess: refresh }),
    /** Auto-download a CUDA Toolkit (ADR-101); progress streams via the status poll. */
    cuda: useMutation({
      mutationFn: () => apiProvisionCuda(),
      onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.status }),
    }),
    /** Install one missing prereq with the host's package manager; progress streams via the
     *  status poll. The point of it: on a headless box the install link is a dead end. */
    installPrereq: useMutation({
      mutationFn: (tool: 'git' | 'cmake' | 'cuda' | 'gcc') => apiInstallPrereq(tool),
      onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.status }),
    }),
    /** Call when a build settles (done/error) to pull the new engine into the lists. */
    refresh,
  }
}

/** Full branch list for a GitHub repo, used by the build-from-source branch dropdown. Disabled
 *  by default — only enabled when a branch-capable catalog card is rendered. The caller does
 *  its own client-side search filtering over the returned list. */
export function useGitBranches(repo: string | undefined, enabled = false): UseQueryResult<{ total: number; branches: string[] }> {
  return useQuery({
    queryKey: ['git-branches', repo],
    queryFn: () => getGitBranches(repo!),
    enabled: enabled && !!repo,
    staleTime: 10 * 60 * 1000,
    retry: false,
  })
}

export function useBackendInstall() {
  const qc = useQueryClient()
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.engineBackends })
    void qc.invalidateQueries({ queryKey: queryKeys.engineCatalog })
    void qc.invalidateQueries({ queryKey: queryKeys.engines })
    void qc.invalidateQueries({ queryKey: queryKeys.engineUpdates })
    void qc.invalidateQueries({ queryKey: queryKeys.status })
  }
  return {
    backend: useMutation({ mutationFn: (backend: string) => installBackend(backend), onSuccess: invalidate }),
    mlx: useMutation({ mutationFn: () => installMlx(), onSuccess: invalidate }),
    rapidMlx: useMutation({ mutationFn: () => installRapidMlx(), onSuccess: invalidate }),
    mlxVlm: useMutation({ mutationFn: () => installMlxVlm(), onSuccess: invalidate }),
    laya: useMutation({ mutationFn: () => installLaya(), onSuccess: invalidate }),
    oneCatVllm: useMutation({ mutationFn: installOneCatVllm, onSuccess: invalidate }),
    vllm: useMutation({ mutationFn: () => installVllm(), onSuccess: invalidate }),
    sglang: useMutation({ mutationFn: () => installSglang(), onSuccess: invalidate }),
    litertLm: useMutation({ mutationFn: () => installLitertLm(), onSuccess: invalidate }),
    turboquant: useMutation({ mutationFn: () => installTurboquant(), onSuccess: invalidate }),
    strata: useMutation({ mutationFn: installStrata, onSuccess: invalidate }),
    'moshi-cpp': useMutation({ mutationFn: installMoshi, onSuccess: invalidate }),
    koboldcpp: useMutation({ mutationFn: () => installKoboldcpp(), onSuccess: invalidate }),
    llamafile: useMutation({ mutationFn: () => installLlamafile(), onSuccess: invalidate }),
    cancel: useMutation({ mutationFn: () => cancelBackendDownload(), onSuccess: invalidate }),
    remove: useMutation({ mutationFn: (id: string) => deleteEngineBackend(id), onSuccess: invalidate }),
    // Enable registers an already-installed backend binary without re-downloading.
    enableBackend: useMutation({ mutationFn: (id: string) => enableBackend(id), onSuccess: invalidate }),
    // Update re-provisions each engine kind to the latest release.
    updateVllm: useMutation({ mutationFn: () => updateVllm(), onSuccess: invalidate }),
    updateSglang: useMutation({ mutationFn: () => updateSglang(), onSuccess: invalidate }),
    updateLitertLm: useMutation({ mutationFn: () => updateLitertLm(), onSuccess: invalidate }),
    updateMlx: useMutation({ mutationFn: () => updateMlx(), onSuccess: invalidate }),
    updateRapidMlx: useMutation({ mutationFn: () => updateRapidMlx(), onSuccess: invalidate }),
    updateMlxVlm: useMutation({ mutationFn: () => updateMlxVlm(), onSuccess: invalidate }),
    updateLaya: useMutation({ mutationFn: () => updateLaya(), onSuccess: invalidate }),
    updateTurboquant: useMutation({ mutationFn: () => updateTurboquant(), onSuccess: invalidate }),
    updateKoboldcpp: useMutation({ mutationFn: () => updateKoboldcpp(), onSuccess: invalidate }),
    updateLlamafile: useMutation({ mutationFn: () => updateLlamafile(), onSuccess: invalidate }),
    // De-pinned, rollback-safe llama.cpp backend update (ADR-085): resolves the REAL latest
    // upstream tag, downloads + probes it, swaps + GCs the old build only on success.
    updateBackend: useMutation({ mutationFn: (id: string) => updateBackend(id), onSuccess: invalidate }),
  }
}

/** Honest per-engine update status (ADR-085, Phase 6). Offline-first: serves the cache,
 *  never a fabricated "latest". Polls while a provision/update is active so a freshly
 *  applied update flips hasUpdate off. Also refetches once when the run settles, so a
 *  finish between two polls still clears the badge. */
export function useEngineUpdates(provisioning = false): UseQueryResult<EngineUpdates> {
  const query = useQuery({
    queryKey: queryKeys.engineUpdates,
    queryFn: () => getEngineUpdates(false),
    refetchInterval: provisioning ? 3000 : false,
    retry: false,
  })
  const refetch = query.refetch
  const wasProvisioning = useRef(provisioning)
  useEffect(() => {
    const settled = wasProvisioning.current && !provisioning
    wasProvisioning.current = provisioning
    if (settled) void refetch()
  }, [provisioning, refetch])
  return query
}

/** App self-update check (F-006, ADR-031). Offline-first: serves the daemon's 24h cache,
 *  never a fabricated "latest". The daemon warms the cache at startup; this polls gently
 *  while the answer is still unknown (null) so the startup-warmed result lands without a
 *  manual refresh, then stops once a real answer (or an offline state) is cached. */
export function useAppUpdate(): UseQueryResult<AppUpdate> {
  return useQuery({
    queryKey: queryKeys.appUpdate,
    queryFn: () => getAppUpdate(false),
    refetchInterval: (q) => (q.state.data && q.state.data.latest === null && !q.state.data.error ? 20000 : false),
    refetchIntervalInBackground: false,
    staleTime: 60_000,
    retry: false,
  })
}

/** Set the app-level auto-update policy (off | notify | auto).
 *
 *  Note what is deliberately NOT here: applying the update and polling its progress. Those
 *  two calls are made directly against `api.ts` from `AppUpdateControl`, because they run
 *  THROUGH a daemon restart — every request in that window legitimately fails, and a query
 *  hook's error/retry semantics would render that expected downtime as a failure. The
 *  dialog needs "a rejection means still restarting", which is a plain poll loop, not a
 *  query. */
export function useAppUpdatePolicyMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (policy: UpdatePolicy) => setAppUpdatePolicy(policy),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.appUpdate })
    },
  })
}

/** Remember a dismissed version so the toast never fires twice for the same release. */
export function useDismissAppUpdateMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (version: string) => dismissAppUpdate(version),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.appUpdate })
    },
  })
}

/** Set an engine's auto-update policy (off | notify | auto). Invalidates the updates +
 *  engines queries so the control + badge reflect the new policy. */
export function useUpdatePolicyMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, policy }: { id: string; policy: UpdatePolicy }) => setEngineUpdatePolicy(id, policy),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.engineUpdates })
      void qc.invalidateQueries({ queryKey: queryKeys.engines })
    },
  })
}

export function useEngineMutations() {
  const qc = useQueryClient()
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.engines })
    void qc.invalidateQueries({ queryKey: queryKeys.status })
    // Activating/removing an engine changes the official backends' active/installed
    // projection too — keep the Engine→Build selector in sync.
    void qc.invalidateQueries({ queryKey: queryKeys.engineBackends })
    void qc.invalidateQueries({ queryKey: queryKeys.engineCatalog })
  }

  return {
    add: useMutation({
      mutationFn: addEngine,
      onSuccess: invalidate,
    }),
    rename: useMutation({
      mutationFn: (v: { id: string; name: string }) => renameEngine(v.id, v.name),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: (id: string) => removeEngine(id),
      onSuccess: invalidate,
    }),
    /** Disable a CUSTOM (non-catalog) engine — backfills its customEngineSources record
     *  first if one doesn't exist yet, so Disable never silently forgets it. */
    disableCustom: useMutation({
      mutationFn: (id: string) => disableCustomEngine(id),
      onSuccess: invalidate,
    }),
    /** Purge: unregister + delete files from disk (catalog engines only, never models). */
    purge: useMutation({
      mutationFn: (id: string) => purgeEngine(id),
      onSuccess: invalidate,
    }),
    /** Delete a DISABLED source build's folder: no live engine to purge, and nothing is probed. */
    deleteBuild: useMutation({
      mutationFn: (binPath: string) => deleteEngineBuild(binPath),
      onSuccess: invalidate,
    }),
    /** Forget a DISABLED custom engine's remembered identity — no live engine to purge. */
    forgetCustomSource: useMutation({
      mutationFn: (key: string) => forgetCustomEngineSource(key),
      onSuccess: invalidate,
    }),
    activate: useMutation({
      mutationFn: (id: string) => activateEngine(id),
      onSuccess: invalidate,
    }),
    reprobe: useMutation({
      mutationFn: (id: string) => reprobeEngine(id),
      onSuccess: invalidate,
    }),
    start: useMutation({ mutationFn: startEngine, onSuccess: invalidate }),
    stop: useMutation({ mutationFn: stopEngine, onSuccess: invalidate }),
    restart: useMutation({ mutationFn: restartEngine, onSuccess: invalidate }),
  }
}

/** Scan a chosen folder (or binary file) for the server binary (engine overhaul,
 *  Phase 3). Read-only preflight for the guided Add-engine flow — no invalidation,
 *  the actual add still goes through {@link useEngineMutations}.add. */
export function useEngineScan() {
  return useMutation({ mutationFn: (path: string) => scanEngineFolder(path) })
}

/** Upload a custom build .zip (the Add-engine flow's upload source). Same contract as
 *  {@link useEngineScan} — server-side extraction + probe, registration still via
 *  useEngineMutations().add — except a same-named re-upload, which refreshes a registered
 *  engine in place (`updated`) with no Add to follow, so the engine list refetches here. */
export function useEngineZipUpload() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (file: File) => uploadEngineZip(file),
    onSuccess: (res) => {
      if (res.found && res.updated) {
        void qc.invalidateQueries({ queryKey: queryKeys.engines })
        void qc.invalidateQueries({ queryKey: queryKeys.status })
      }
    },
  })
}

/** Ranked builds of a repo's newest installable GitHub release. ON DEMAND ONLY (ADR-396):
 *  callers pass `enabled` true only after an explicit user action (submit, or opening from a
 *  card), never on render, and it never retries (a 429 or 404 is the answer, not a glitch). */
export function useReleaseAssets(repo: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.releaseAssets(repo),
    queryFn: () => listReleaseAssets(repo),
    enabled: enabled && repo.length > 0,
    retry: false,
    staleTime: 60_000,
  })
}

/** The release-install job: `start` kicks it off, `job` polls its view once a second while it
 *  runs. `job` is only fetched while `polling` is true (the panel's read of the job on opening,
 *  which picks up an install its dialog did not see finish, and its installing step) so no other
 *  step spends requests. Starting resets the cached view so a previous attempt's `error`/`ready`
 *  is never mistaken for this one. */
export function useReleaseInstall(polling: boolean) {
  const qc = useQueryClient()
  const start = useMutation({
    mutationFn: (plan: ReleaseInstallPlan) => startReleaseInstall(plan),
    onSuccess: () => {
      void qc.resetQueries({ queryKey: queryKeys.releaseInstall })
    },
  })
  const job = useQuery({
    queryKey: queryKeys.releaseInstall,
    queryFn: getReleaseInstall,
    enabled: polling,
    retry: false,
    gcTime: 0,
    refetchInterval: (q) => (q.state.data?.state === 'running' || q.state.data === undefined ? 1000 : false),
  })
  return { start, job }
}

/** Apply the newest update to one engine now. Progress and outcome ride the provision channel
 *  (/status), so status is refreshed along with the engine list and the update badges. */
export function useEngineUpdate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => updateEngine(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.engines })
      void qc.invalidateQueries({ queryKey: queryKeys.status })
      void qc.invalidateQueries({ queryKey: queryKeys.engineUpdates })
    },
  })
}

/** Browse a directory for the engine-binary picker (spec 03 §9). `path` is the
 *  directory to list; null defers to the daemon's home dir. Disabled until the
 *  browser is opened so it doesn't fetch on mount. */
export function useFsBrowse(path: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['fs-browse', path],
    queryFn: () => browseFs(path ?? undefined),
    enabled,
    retry: false,
    placeholderData: (prev) => prev,
  })
}

/** Current branch + local branch list for a chosen repo folder (Code launchpad's
 *  repo picker). Disabled until a folder is actually picked. */
export function useGitBranch(path: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['git-branch', path],
    queryFn: () => getGitBranch(path!),
    enabled: enabled && !!path,
    retry: false,
    staleTime: 10_000,
  })
}

/** Model list; polls faster while a scan is in flight, gently while a model is
 *  loaded so the live t/s chip stays fresh (spec 04 §5), and at 1s while the
 *  engine is starting so the loaded flag updates as soon as the model is ready. */
export function useModels(): UseQueryResult<ModelsList> {
  const qc = useQueryClient()
  return useQuery({
    queryKey: queryKeys.models,
    queryFn: async () => {
      const prev = qc.getQueryData<ModelsList>(queryKeys.models)
      const next = await getModels()
      // An HF repo panel's Downloaded/"Load" state is resolved by the daemon against this scanned
      // library, but `useHfRepo` only re-polls while verifying — so a download finishing while the
      // panel was open left it offering "Download", and clicking it fetched the file again from
      // zero. A new scan pass is when that answer changes (a finished download triggers one, after
      // its record already reads `done` — keying on the record would race the scan), so mark every
      // repo detail stale; only an open panel actually refetches.
      if (prev && prev.lastScanAt !== next.lastScanAt) void qc.invalidateQueries({ queryKey: ['hf-repo'] })
      return next
    },
    refetchInterval: (q) =>
      modelsRefetchInterval(q.state.data, qc.getQueryData<Status>(queryKeys.status), qc.getQueryData<DownloadsList>(queryKeys.downloads)),
    refetchIntervalInBackground: false,
    placeholderData: (prev) => prev,
    retry: false,
  })
}

export function useModelDirs(): UseQueryResult<ModelDirs> {
  return useQuery({ queryKey: queryKeys.modelDirs, queryFn: getModelDirs, retry: false })
}

export function useModelMutations() {
  const qc = useQueryClient()
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.models })
    void qc.invalidateQueries({ queryKey: queryKeys.modelDirs })
  }
  return {
    rescan: useMutation({ mutationFn: rescanModels, onSuccess: invalidate }),
    addDir: useMutation({ mutationFn: (dir: string) => addModelDir(dir), onSuccess: invalidate }),
    removeDir: useMutation({ mutationFn: (dir: string) => removeModelDir(dir), onSuccess: invalidate }),
    setPrimaryDir: useMutation({ mutationFn: (dir: string) => setPrimaryModelDir(dir), onSuccess: invalidate }),
  }
}

/** LAN network info (spec 08 §2). Disabled by default; the Settings Network section
 *  enables it when shown. Polled lightly so the hasApiKey hint stays fresh. */
export function useNetworkInfo(enabled = true) {
  return useQuery({
    queryKey: ['network'],
    queryFn: getNetworkInfo,
    enabled,
    retry: false,
  })
}

/** Telemetry preview for a level (spec 09 §4): a representative example of what
 *  would be sent. Nothing is transmitted. Disabled until a level is requested. */
export function useTelemetryPreview(level: TelemetryLevel | null) {
  return useQuery({
    queryKey: ['telemetry-preview', level],
    queryFn: () => getTelemetryPreview(level as TelemetryLevel),
    enabled: !!level,
    retry: false,
    staleTime: Infinity,
  })
}

/** The local submission log (ADR-299) — what ACTUALLY left this machine.
 *  `staleTime: 0` because the whole point is that it reflects reality right
 *  now; a cached view of "what we sent" would undermine the guarantee. */
export function useTelemetryLog(enabled: boolean) {
  return useQuery({
    queryKey: ['telemetry-log'],
    queryFn: getTelemetryLog,
    enabled,
    retry: false,
    staleTime: 0,
  })
}

/** Regenerate the anonymous machine id. Invalidates the log, which is now the
 *  history of a machine id that no longer exists. */
export function useRegenerateMachineId() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: regenerateMachineId,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['telemetry-log'] })
    },
  })
}

export function useSettings() {
  const qc = useQueryClient()
  const query = useQuery({
    queryKey: ['settings'],
    queryFn: getSettings,
    retry: false,
  })
  const save = useMutation({
    mutationFn: (patch: DaemonSettingsPatch) => saveSettings(patch),
    onSuccess: (data) => {
      qc.setQueryData(['settings'], data)
    },
  })
  return { query, save }
}

/** Settings → Models, "Show models for every engine" (DaemonSettings.showAllEngineModels): false until the settings
 *  have loaded, and from a daemon without the setting. Read with the settings query itself, so a save shows at once. */
export function useShowAllEngineModels(): boolean {
  const q = useQuery({ queryKey: ['settings'], queryFn: getSettings, retry: false })
  return q.data?.showAllEngineModels ?? false
}

/** Install / uninstall the ComfyUI push-gate node. Both refresh settings (gatePath)
 *  and status (live gate state) so the UI reflects the change immediately. */
export function useComfyGate() {
  const qc = useQueryClient()
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['settings'] })
    void qc.invalidateQueries({ queryKey: queryKeys.status })
  }
  const install = useMutation({ mutationFn: (path: string) => installComfyGate(path), onSuccess: refresh })
  const uninstall = useMutation({ mutationFn: () => uninstallComfyGate(), onSuccess: refresh })
  return { install, uninstall }
}

/** Restart the whole daemon (spec 08 §2). The socket drops mid-restart, so the
 *  caller drives a "Restarting…" overlay + /status poll itself. */
export function useDaemonRestart() {
  return useMutation({ mutationFn: () => restartDaemon() })
}

/** Model detail (entry + resolved profile + VRAM fit). Disabled when key is null.
 *  engineId (issue #35) scopes the resolved profile to a specific installed engine and
 *  is part of the query key so switching engines refetches that engine's saved profile. */
export function useModelDetail(key: string | null, engineId?: string): UseQueryResult<ModelDetail> {
  return useQuery({
    queryKey: ['model', key, engineId],
    queryFn: () => getModelDetail(key as string, engineId),
    enabled: !!key,
    retry: false,
  })
}

/** `announceFailure` marks a load the shared loader started, and so the one whose failure the
 *  user hears about from here rather than from the screen that fired it. */
export type LoadRequest = { key: string; overrides?: UserSetProfile; announceFailure?: boolean }

export function useModelActions() {
  const qc = useQueryClient()
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.models })
    void qc.invalidateQueries({ queryKey: queryKeys.status })
  }
  return {
    save: useMutation({
      mutationFn: (v: { key: string; profile: UserSetProfile; engineId: string }) => saveModelProfile(v.key, v.profile, v.engineId),
      onSuccess: (_d, v) => {
        invalidate()
        // Prefix-match ['model', key] invalidates every engine variant of the detail query.
        void qc.invalidateQueries({ queryKey: ['model', v.key] })
        // A save can clear the pin server-side, and the presets panel derives its selection
        // from that pin — refetch it or the dropdown keeps showing a preset as applied.
        void qc.invalidateQueries({ queryKey: modelPresetKeys.forModel(v.key) })
      },
    }),
    reset: useMutation({
      mutationFn: (v: { key: string; engineId: string }) => resetModelProfile(v.key, v.engineId),
      onSuccess: (_d, v) => {
        invalidate()
        void qc.invalidateQueries({ queryKey: ['model', v.key] })
        void qc.invalidateQueries({ queryKey: modelPresetKeys.forModel(v.key) })
      },
    }),
    load: useMutation({
      mutationFn: (v: LoadRequest) => loadModel(v.key, v.overrides),
      // The whole life of a load is kept here, on the mutation, rather than on the callbacks a
      // surface passes to `mutate()`. Two rules: every surface reads one pending key, and a
      // refused load is reported exactly once. Both have to hold after the surface that fired
      // the load has gone — it routinely closes itself in the same click — and React Query
      // drops a `mutate()` callback whose observer has unmounted.
      onMutate: (v) => useJevLoadStore.getState().loadStarted(v.key),
      onError: (e, v) => {
        const reason = loadFailureReason(e)
        useJevLoadStore.getState().loadFailed(v.key, reason)
        // Only a load the shared loader started. A screen that loads through its own mutation
        // reports its own failures, and would otherwise say the same thing twice.
        if (v.announceFailure) toast.error(`Could not load model: ${reason}`)
      },
      onSettled: (_d, _e, v) => useJevLoadStore.getState().loadSettled(v.key),
      onSuccess: (_d, v) => {
        invalidate()
        void qc.invalidateQueries({ queryKey: ['model', v.key] })
      },
    }),
    eject: useMutation({
      mutationFn: (modelKey?: string) => stopEngine(modelKey),
      onSuccess: invalidate,
    }),
    /** Hide a model by hand, or unhide it (Models → Library). The list is updated in place at once, so the row leaves
     *  (or rejoins) the Library and the pickers without waiting for the next poll, then re-read. */
    setHidden: useMutation({
      mutationFn: (v: { key: string; hidden: boolean }) => setModelHidden(v.key, v.hidden),
      onSuccess: (_d, v) => {
        qc.setQueryData<ModelsList>(queryKeys.models, (prev) =>
          prev && { ...prev, models: prev.models.map((m) => (m.key === v.key ? { ...m, hidden: v.hidden } : m)) })
        invalidate()
        void qc.invalidateQueries({ queryKey: ['model', v.key] })
      },
    }),
  }
}

/** One wording for one failure: the toast and the inline message a detail dialog shows must
 *  never describe the same refusal differently. */
function loadFailureReason(e: unknown): string {
  return e instanceof ApiError ? e.message : 'check the engine logs on the Engines screen.'
}

export function useMcpMutations() {
  const qc = useQueryClient()
  const refresh = () => void qc.invalidateQueries({ queryKey: ['settings'] })
  return {
    add: useMutation({ mutationFn: (s: Omit<McpServer, 'id'>) => addMcpServer(s), onSuccess: refresh }),
    update: useMutation({ mutationFn: ({ id, patch }: { id: string; patch: Partial<Omit<McpServer, 'id'>> }) => updateMcpServer(id, patch), onSuccess: refresh }),
    remove: useMutation({ mutationFn: (id: string) => deleteMcpServer(id), onSuccess: refresh }),
  }
}

// ── Custom chat Agents (Customize → Agents) ───────────────────────────────────

export const chatAgentKeys = { list: ['chat-agents'] as const }

export function useChatAgents(): UseQueryResult<CustomAgent[]> {
  return useQuery({ queryKey: chatAgentKeys.list, queryFn: fetchChatAgents, staleTime: 0 })
}

export function useChatAgentMutations() {
  const qc = useQueryClient()
  const refresh = () => void qc.invalidateQueries({ queryKey: chatAgentKeys.list })
  return {
    add: useMutation({ mutationFn: (a: Omit<CustomAgent, 'id'>) => addChatAgent(a), onSuccess: refresh }),
    update: useMutation({ mutationFn: ({ id, patch }: { id: string; patch: Partial<Omit<CustomAgent, 'id'>> }) => updateChatAgent(id, patch), onSuccess: refresh }),
    remove: useMutation({ mutationFn: (id: string) => deleteChatAgent(id), onSuccess: refresh }),
  }
}

// ── Model load presets (ADR-353) ─────────────────────────────────────────────

export const modelPresetKeys = {
  forModel: (key: string) => ['model-presets', key] as const,
}

export function useModelPresets(
  modelKey: string | null,
): UseQueryResult<{ presets: ModelPreset[]; pinnedId: string | null }> {
  return useQuery({
    queryKey: modelPresetKeys.forModel(modelKey ?? ''),
    queryFn: () => fetchModelPresets(modelKey as string),
    enabled: !!modelKey,
    staleTime: 0,
  })
}

export function useModelPresetMutations(modelKey: string) {
  const qc = useQueryClient()
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: modelPresetKeys.forModel(modelKey) })
    // /apply and delete change what GET /models/:key returns (the pinned preset outranks the
    // saved profiles) — without the second invalidation an applied preset silently reverts on
    // the next refetch.
    void qc.invalidateQueries({ queryKey: ['model', modelKey] })
  }
  return {
    create: useMutation({
      mutationFn: (p: { name: string; engineId?: string; profile: UserSetProfile }) => createModelPreset(modelKey, p),
      onSuccess: refresh,
    }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: string; patch: { name?: string; engineId?: string; profile?: UserSetProfile } }) =>
        updateModelPreset(modelKey, id, patch),
      onSuccess: refresh,
    }),
    remove: useMutation({ mutationFn: (id: string) => deleteModelPreset(modelKey, id), onSuccess: refresh }),
    apply: useMutation({ mutationFn: (id: string) => applyModelPreset(modelKey, id), onSuccess: refresh }),
  }
}

export const builtinAgentOverrideKeys = { all: ['builtin-agent-overrides'] as const }

export function useBuiltinAgentOverrides(): UseQueryResult<Record<string, BuiltinAgentOverride>> {
  return useQuery({ queryKey: builtinAgentOverrideKeys.all, queryFn: fetchBuiltinAgentOverrides, staleTime: 0 })
}

export function useBuiltinAgentOverrideMutations() {
  const qc = useQueryClient()
  const refresh = () => void qc.invalidateQueries({ queryKey: builtinAgentOverrideKeys.all })
  return {
    save: useMutation({ mutationFn: ({ id, override }: { id: string; override: BuiltinAgentOverride }) => saveBuiltinAgentOverride(id, override), onSuccess: refresh }),
    reset: useMutation({ mutationFn: (id: string) => resetBuiltinAgentOverride(id), onSuccess: refresh }),
  }
}

// ── API keys (spec 06 §5) ─────────────────────────────────────────────────────
export function useApiKeys() {
  const qc = useQueryClient()
  const query = useQuery({ queryKey: ['apiKeys'], queryFn: getApiKeys, retry: false })
  const invalidate = () => void qc.invalidateQueries({ queryKey: ['apiKeys'] })
  return {
    query,
    create: useMutation({ mutationFn: (name: string) => createApiKey(name), onSuccess: invalidate }),
    revoke: useMutation({ mutationFn: (id: string) => deleteApiKey(id), onSuccess: invalidate }),
  }
}

// ── CLI connect snippets (spec 06 §6) ─────────────────────────────────────────
export function useConnect(cli: string) {
  return useQuery({
    queryKey: ['connect', cli],
    queryFn: () => getConnect(cli),
    enabled: false,
    retry: false,
    staleTime: Infinity,
  })
}

// ── Hugging Face discovery (spec 10 §2–4, §7 rewrite) ────────────────────────
/** Search (q set) or browse (q blank — replaces the old hardcoded "Featured" list)
 *  HF repos, sorted by `sort`, from the engine's list or from `category` (ADR-444). Always
 *  enabled: DiscoverTab shows this list whether or not the user has typed a query, so
 *  there's no empty-query gate to disable it. */
export function useHfSearch(
  q: string,
  sort: HfSortOption = 'best-match',
  category?: HfSearchCategory,
): UseQueryResult<HfSearchRows> {
  return useQuery({
    queryKey: hfSearchKey(q, sort, category),
    queryFn: () => hfSearch(q, sort, category),
    retry: false,
    // Previous rows stand in only within one list: across a category switch they are the other list's.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[HF_SEARCH_KEY_CATEGORY] === category ? prev : undefined),
  })
}

/** A search's cache key. The category is in it because the category is a different list from the engine's. */
function hfSearchKey(q: string, sort: HfSortOption, category: HfSearchCategory | undefined): unknown[] {
  return ['hf-search', q, sort, category]
}

/** Where {@link hfSearchKey} puts the category. */
const HF_SEARCH_KEY_CATEGORY = 3

/** Repo detail (files + sizes + gated). Disabled until a repo is selected. While
 *  the daemon is still hashing size-matching local files (`verifying`), re-poll so
 *  the "Downloaded" badges resolve without a manual refresh. */
export function useHfRepo(repo: string | null): UseQueryResult<HfRepoDetail> {
  return useQuery({
    queryKey: ['hf-repo', repo],
    queryFn: () => hfRepo(repo as string),
    enabled: !!repo,
    retry: false,
    refetchInterval: (query) => (query.state.data?.verifying ? 1500 : false),
  })
}

/** Test an HF token (spec 10 §4). Mutation so the Settings "Test" button can show
 *  the username on success / error envelope on failure. */
export function useHfTokenTest() {
  return useMutation({ mutationFn: (token: string) => hfTokenTest(token) })
}

// ── Downloads (spec 10 §5–6, §8) ──────────────────────────────────────────────
/** Downloads list, polled every 1.5s while any job is active so progress/speed
 *  stay live; otherwise refetched on focus only. */
export function useDownloads(): UseQueryResult<DownloadsList> {
  const qc = useQueryClient()
  return useQuery({
    queryKey: queryKeys.downloads,
    queryFn: async () => {
      const prev = qc.getQueryData<DownloadsList>(queryKeys.downloads)
      const next = await listDownloads()
      // A download that just finished means a rescan is under way (the daemon starts it in the same tick that
      // marks the record `done`, so the list reads `scanning` until it lands). Wake the models list: with no
      // model loaded its own poll is quiet whenever every finished download is already accounted for by a
      // row — and shards 2..N of a split GGUF (an MLX/vLLM model's later files) are, by the split's row while
      // it is still flagged incomplete, so the row would keep reading "incomplete" after the last shard.
      const wasDone = new Set(prev?.downloads.filter((d) => d.status === 'done').map((d) => d.id))
      if (prev && next.downloads.some((d) => d.status === 'done' && !wasDone.has(d.id))) {
        void qc.invalidateQueries({ queryKey: queryKeys.models })
      }
      return next
    },
    refetchInterval: (q) =>
      q.state.data?.downloads.some((dl) => dl.status === 'downloading' || dl.status === 'queued') ? 1500 : false,
    refetchIntervalInBackground: false,
    placeholderData: (prev) => prev,
    retry: false,
  })
}

/** What a download request did: the rows it created, the rows already holding files it named
 *  (`existing`, with a paused one shown as queued once resumed), and which of those it resumed. */
export type EnqueueResult = { downloads: DownloadRecord[]; existing: HeldDownload[]; resumed: HeldDownload[] }

export function useDownloadMutations() {
  const qc = useQueryClient()
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.downloads })
    // A completed download adds a model to the library.
    void qc.invalidateQueries({ queryKey: queryKeys.models })
    void qc.invalidateQueries({ queryKey: queryKeys.status })
  }
  return {
    enqueue: useMutation({
      mutationFn: async (input: { repo?: string; rfilename?: string; url?: string; size?: number; sha256?: string; subdir?: string; folder?: { files: { path: string; size: number }[] }; excludeMmproj?: boolean }): Promise<EnqueueResult> => {
        const out = await enqueueDownload(input)
        // A file a row already holds gets no second row; the daemon answers that row instead.
        // Asking again for a paused one means "go on", so it is resumed here, for every caller
        // (Discover, Import from URL, onboarding's "Download this"): until now the request
        // queued nothing, said nothing, and the download stayed paused.
        const existing: HeldDownload[] = []
        const resumed: HeldDownload[] = []
        for (const d of out.existing ?? []) {
          if (d.status !== 'paused') { existing.push(d); continue }
          try {
            await resumeDownload(d.id)
            const row: HeldDownload = { ...d, status: 'queued' }
            existing.push(row)
            resumed.push(row)
          } catch {
            existing.push(d) // left paused; its row still offers Resume
          }
        }
        return { downloads: out.downloads, existing, resumed }
      },
      onSuccess: invalidate,
    }),
    cancel: useMutation({ mutationFn: (id: string) => cancelDownload(id), onSuccess: invalidate }),
    remove: useMutation({ mutationFn: (id: string) => removeDownload(id), onSuccess: invalidate }),
    resume: useMutation({ mutationFn: (id: string) => resumeDownload(id), onSuccess: invalidate }),
    // Refreshed either way: a refused Pause (the row finished, or another client paused it first)
    // is answered by showing the row as it now is.
    pause: useMutation({ mutationFn: (id: string) => pauseDownload(id), onSettled: invalidate }),
  }
}

// ── System info (spec 05 §6) — loaded once on mount, never re-polled ─────────
export function useSysInfo(): UseQueryResult<SysInfo> {
  return useQuery({
    queryKey: ['sysinfo'],
    queryFn: getSysInfo,
    staleTime: Infinity,
    retry: false,
  })
}
