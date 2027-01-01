import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Download, X } from 'lucide-react'
import type { Status } from '../lib/types'
import { useFirstRunPending } from '../lib/onboarding/useFirstRunPending'
import { useBackendInstall, useEngines } from '../lib/queries'
import { useRecommendedEngineInstall } from '../lib/useRecommendedEngineInstall'
import { track } from '../lib/api'
import { Button } from './ui/button'
import { toast } from './ui/sonner'

type EngineProvision = NonNullable<Status['engineProvision']>

// llama.cpp GPU-backend ids (ADR-024/025). Anything else in `provision.backend`
// is a distinct engine kind (vLLM, MLX, TurboQuant — ADR-044) installed through
// the same ProvisionState, so the banner must name it correctly.
const LLAMA_BACKENDS = new Set(['cuda', 'rocm', 'sycl', 'vulkan', 'metal', 'cpu'])

/** The install that repeats a failed one, by the `backend` id it fails under. Left out: a GitHub release, whose repo and
 *  asset the status does not carry, and moshi.cpp, whose model licence is accepted on the Engines screen. */
const REPEATABLE_INSTALLS = {
  vllm: 'vllm',
  '1cat-vllm': 'oneCatVllm',
  sglang: 'sglang',
  'litert-lm': 'litertLm',
  mlx: 'mlx',
  'rapid-mlx': 'rapidMlx',
  'mlx-vlm': 'mlxVlm',
  laya: 'laya',
  turboquant: 'turboquant',
  strata: 'strata',
  koboldcpp: 'koboldcpp',
  llamafile: 'llamafile',
} as const

type RepeatableInstall = (typeof REPEATABLE_INSTALLS)[keyof typeof REPEATABLE_INSTALLS]

function repeatableInstall(backend: string): RepeatableInstall | undefined {
  return (REPEATABLE_INSTALLS as Partial<Record<string, RepeatableInstall>>)[backend]
}

/** Friendly engine name for the provision banner, from the `backend` id. */
function engineLabel(backend: string): string {
  if (backend === 'vllm') return 'vLLM engine'
  if (backend === 'sglang') return 'SGLang engine'
  if (backend === 'litert-lm') return 'LiteRT-LM engine'
  if (backend === 'mlx') return 'MLX engine'
  if (backend === 'rapid-mlx') return 'Rapid-MLX engine'
  if (backend === 'mlx-vlm') return 'MLX-VLM engine'
  if (backend === 'turboquant') return 'TurboQuant engine'
  if (backend === 'laya') return 'Laya engine'
  if (backend === 'github-release') return 'engine from a GitHub release'
  if (LLAMA_BACKENDS.has(backend)) return `llama.cpp engine (${backend})`
  return backend ? `${backend} engine` : 'engine'
}

/**
 * Global banner shown while an engine is being downloaded/installed — the default
 * llama.cpp engine on first run (ADR-024), or any catalog engine the user installs
 * (vLLM / MLX / TurboQuant, ADR-044) — or if that provisioning failed. Reads live
 * progress from GET /api/v1/status (polled every 2s).
 */
export function EngineProvisionBanner({ status }: { status: Status | undefined }) {
  const { cancel } = useBackendInstall()
  const p = status?.engineProvision
  // Dismissal is keyed to THE failure it was clicked on: this banner is mounted once for the
  // app's lifetime and is the only place a background install failure shows, so a plain
  // "dismissed" flag hid every later failure (another engine's, or a retry's) for the session.
  // The run's start time is part of the key: a retry that failed the same way between two status
  // polls was never seen running, so the clear below missed it and its failure stayed hidden. A
  // new run seen starting clears it too (all an older daemon, which sends no startedAt, allows).
  const errorKey = p?.phase === 'error' ? `${p.startedAt ?? ''}\n${p.backend}\n${p.error ?? ''}` : null
  const [dismissedError, setDismissedError] = useState<string | null>(null)
  const [noEngineDismissed, setNoEngineDismissed] = useState(false)
  useEffect(() => {
    if (p?.active) setDismissedError(null)
  }, [p?.active])
  if (!p) return null

  if (p.phase === 'declined') return noEngineDismissed ? null : <NoEngineYet onDismiss={() => setNoEngineDismissed(true)} />

  if (p.phase === 'error') {
    if (dismissedError === errorKey) return null
    return (
      <div
        className="flex items-center gap-3 border-b px-4 py-2 text-[13px]"
        style={{ borderColor: 'var(--border)', background: 'var(--panel)', color: 'var(--err)' }}
      >
        <span className="flex-1">{p.error ?? 'Could not set up the default engine.'}</span>
        <FailureAction {...p} />
        <DismissButton onDismiss={() => { track('engines', 'dismiss_engine_provision_error'); setDismissedError(errorKey) }} />
      </div>
    )
  }

  if (!p.active) return null

  const pct = p.pct >= 0 ? Math.round(p.pct * 100) : null
  const partTag = p.parts && p.parts > 1 ? ` · part ${p.part}/${p.parts}` : ''
  const name = engineLabel(p.backend)
  const label =
    (p.phase === 'extracting' ? `Installing ${name}…` : `Downloading ${name}…`) + partTag

  return (
    <div
      className="border-b px-4 py-2"
      style={{ borderColor: 'var(--border)', background: 'var(--panel)' }}
    >
      <div className="flex items-center gap-2 text-[13px] text-ink">
        <Download size={14} className="text-accent" />
        <span className="flex-1">{label}</span>
        {pct != null && <span className="tabular-nums text-muted">{pct}%</span>}
        {/* Only where the daemon can actually stop the run: for the rest (seed, uv/pip installs)
            the cancel endpoint answers {ok:false} and the button silently did nothing. */}
        {p.cancellable !== false && (
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-[12px]"
            onClick={() => { track('engines', 'cancel_engine_provision'); cancel.mutate() }}
            disabled={cancel.isPending}
          >
            <X size={13} /> Cancel
          </Button>
        )}
      </div>
      <div
        className="mt-1.5 h-1 w-full overflow-hidden rounded-full"
        style={{ background: 'var(--border)' }}
      >
        <div
          className="h-full rounded-full transition-all"
          style={{
            width: pct != null ? `${pct}%` : '100%',
            background: 'var(--accent)',
            // Indeterminate (extracting): full-width subtle pulse.
            opacity: pct == null ? 0.5 : 1,
          }}
        />
      </div>
    </div>
  )
}

/** Retry where the failed run can be repeated from what the status carries, else the way to the Engines screen. Never
 *  Retry for an update: repeated as an install it would select the build already on disk, switching the user's engine. */
function FailureAction({ backend, runKind }: EngineProvision) {
  if (runKind === 'seed') return <SeedActions />
  if (runKind !== 'install') return <OpenEngines />
  if (LLAMA_BACKENDS.has(backend)) return <BackendRetry backend={backend} />
  const engine = repeatableInstall(backend)
  return engine ? <EngineRetry engine={engine} /> : <OpenEngines />
}

/** The user declined the first engine's download (Microsoft Store app): nothing failed, so this only says what is missing.
 *  Gone as soon as any engine is there, also one added by hand. */
function NoEngineYet({ onDismiss }: { onDismiss: () => void }) {
  const { data: list } = useEngines()
  const { install, busy } = useRecommendedEngineInstall()
  if (list && list.engines.length > 0) return null
  return (
    <div
      className="flex items-center gap-3 border-b px-4 py-2 text-[13px] text-ink"
      style={{ borderColor: 'var(--border)', background: 'var(--panel)' }}
    >
      <Download size={14} className="text-accent" />
      <span className="flex-1">No engine is installed yet. TurboLLM needs one to run a model.</span>
      <Button size="sm" variant="outline" className="h-6 px-2 text-[12px]" onClick={() => { track('engines', 'install_engine'); void install() }} disabled={busy}>
        Install engine
      </Button>
      <OpenEngines />
      <DismissButton onDismiss={onDismiss} />
    </div>
  )
}

function DismissButton({ onDismiss }: { onDismiss: () => void }) {
  return (
    <button
      type="button"
      onClick={onDismiss}
      className="grid h-6 w-6 place-items-center rounded text-muted hover:text-ink"
      aria-label="Dismiss"
    >
      <X size={14} />
    </button>
  )
}

/** The failure names the last backend the first-run seed fell back to; Retry starts from the one it tries first. That
 *  build can fail its probe on this host every time, so the Engines screen, with the other backends, stays on offer. */
function SeedActions() {
  const { install, busy } = useRecommendedEngineInstall()
  return (
    <>
      <RetryButton onRetry={() => void install()} disabled={busy} />
      <OpenEngines />
    </>
  )
}

function BackendRetry({ backend }: { backend: string }) {
  const install = useBackendInstall().backend
  return <RetryButton onRetry={() => install.mutate(backend, { onError: sayWhyRefused })} disabled={install.isPending} />
}

function EngineRetry({ engine }: { engine: RepeatableInstall }) {
  const install = useBackendInstall()[engine]
  return <RetryButton onRetry={() => install.mutate(undefined, { onError: sayWhyRefused })} disabled={install.isPending} />
}

function RetryButton({ onRetry, disabled }: { onRetry: () => void; disabled: boolean }) {
  return (
    <Button
      size="sm"
      variant="outline"
      className="h-6 px-2 text-[12px]"
      onClick={() => { track('engines', 'install_engine'); onRetry() }}
      disabled={disabled}
    >
      Retry
    </Button>
  )
}

/** Nothing where the button would do nothing: on the Engines screen, and while the first-run wizard takes that route. */
function OpenEngines() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const firstRunPending = useFirstRunPending()
  if (firstRunPending || pathname.startsWith('/engines')) return null
  return (
    <Button
      size="sm"
      variant="outline"
      className="h-6 px-2 text-[12px]"
      onClick={() => { track('engines', 'open_engines_from_error_banner'); navigate('/engines') }}
    >
      Open Engines
    </Button>
  )
}

function sayWhyRefused(error: Error): void {
  toast.error(error.message)
}
