import { Check, Cpu, HardDrive, Loader2, MonitorSmartphone } from 'lucide-react'
import { track } from '../../../lib/api'
import { engineGroupKey, groupLabel } from '../../../lib/engine-groups'
import { useEngineBackends, useEngines, useStatus } from '../../../lib/queries'
import { useRecommendedEngineInstall } from '../../../lib/useRecommendedEngineInstall'
import { primaryVendorSummary } from '../../../lib/vram'
import type { StepComponentProps } from '../OnboardingScreen'

/** Step 0 — Welcome + hardware readout (spec 25 §4). Shows what was actually
 *  detected and the REAL engine-provisioning status (ADR-024) — this is the
 *  step that targets the largest measured cliff (68% of installs never finish
 *  the automatic engine install). No consent/ToS gate: that was never part of
 *  the design, and a blocking checkbox before Continue is exactly the pattern
 *  ADR-320 found people abandon. */
export default function WelcomeStep({ onContinue }: StepComponentProps) {
  const { data: status } = useStatus()
  const { data: backends } = useEngineBackends(status?.engineProvision?.active ?? false)
  const provision = status?.engineProvision
  // Summarise EVERY card, not gpus[0]. A dual-GPU box read as a single card here — one name and
  // one card's VRAM — while the rest of the app already shows "2× … 30 GB". primaryVendorSummary
  // is the same helper the Engines hero uses (it sums the primary vendor and drops an iGPU that
  // only shares system RAM, ADR-306), so the two readouts cannot drift apart again.
  const hw = primaryVendorSummary(backends?.gpus ?? [])

  const engineInstalled = (useEngines().data?.engines.length ?? 0) > 0
  const readyEngine = useActiveEngineLabel()

  const provisionDone = !provision || (!provision.active && provision.phase !== 'error')
  const provisionFailed = provision?.phase === 'error'

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-4">
        <div className="flex-shrink-0 p-4 rounded-lg bg-accent/10 text-accent">
          <MonitorSmartphone size={28} />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-ink mb-1">
            TurboLLM — AI that never leaves your device
          </h3>
          <p className="text-sm text-muted leading-relaxed">
            No cloud, no tracking, no limits. Your conversations stay on your machine.
          </p>
        </div>
      </div>

      <div className="bg-panel-2 border border-border rounded-lg p-4">
        <h4 className="text-sm font-semibold text-ink mb-3">Your machine</h4>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex items-center gap-2">
            <Cpu size={14} className="text-muted" />
            <span className="text-sm text-ink">
              {hw.gpuName ? (hw.count > 1 ? `${hw.count}× ${hw.gpuName}` : hw.gpuName) : 'CPU only'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <HardDrive size={14} className="text-muted" />
            <span className="text-sm text-ink">
              {hw.gpuName ? `${Math.round(hw.vramMb / 1024)} GB VRAM` : 'No discrete GPU'}
            </span>
          </div>
        </div>
      </div>

      <div className="bg-panel-2 border border-border rounded-lg p-4">
        <h4 className="text-sm font-semibold text-ink mb-3">Engine setup</h4>
        {provision?.phase === 'declined' && !engineInstalled ? (
          <NoEngineYet />
        ) : provisionFailed ? (
          <p className="text-sm text-red-400">
            Setup hit a problem: {provision?.error ?? 'unknown error'}. You can continue — the
            next steps let you recover.
          </p>
        ) : provisionDone ? (
          <div className="flex items-center gap-2 text-sm text-ink">
            <Check size={14} className="text-accent" />
            {`Ready — ${readyEngine} is installed`}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Loader2 size={14} className="animate-spin text-accent" />
            {provision?.phase === 'downloading' ? 'Downloading the inference engine…' : 'Setting up…'}
          </div>
        )}
      </div>

      <div className="flex items-center justify-end pt-2">
        <button
          type="button"
          onClick={onContinue}
          className="inline-flex items-center gap-2 rounded-md border border-accent bg-accent/10 px-4 py-2 text-sm font-medium text-accent hover:bg-accent/20 transition-colors"
        >
          Continue
        </button>
      </div>
    </div>
  )
}

/** The user declined the first engine's download (Microsoft Store app). */
function NoEngineYet() {
  const { install, busy } = useRecommendedEngineInstall()
  return (
    <div className="flex items-center justify-between gap-3">
      <p className="text-sm text-muted">No engine is installed yet. TurboLLM needs one to run a model.</p>
      <button
        type="button"
        onClick={() => { track('engines', 'install_engine'); void install() }}
        disabled={busy}
        className="flex-shrink-0 rounded-md border border-border px-3 py-1.5 text-sm font-medium text-ink hover:bg-panel transition-colors disabled:opacity-50"
      >
        Install engine
      </button>
    </div>
  )
}

/** The active engine by the label the Engines screen's selector shows it under (QA F-5c: a phone whose default is
 *  LiteRT-LM read "llama.cpp is installed"). llama.cpp, the engine first-run setup installs, until one is active. */
function useActiveEngineLabel(): string {
  const { data: list } = useEngines()
  const active = list?.engines.find((e) => e.id === list.activeEngineId)
  return active ? groupLabel(engineGroupKey(active), [active]) : 'llama.cpp'
}
