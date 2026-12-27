import { useCallback, useEffect, useState } from 'react'
import { ArrowUpRight, Check, Loader2 } from 'lucide-react'
import { useStatus } from '../../../lib/queries'
import { startBench, stopEngine, track } from '../../../lib/api'
import { useOnboardingMachine } from '../../../lib/onboarding/useOnboardingMachine'
import type { StepComponentProps } from '../OnboardingScreen'
import { reloadTunedModel } from '../reload-tuned-model'
import type { StartedTune } from './define'

/** Step "tune-offer" (spec 25 §6.2, ADR-338). Offered right after Load, BEFORE
 *  the payoff — never on T0 (enforced by `registry.ts`'s `appliesTo`, not
 *  here). Triggers a REAL auto-tune run and shows the REAL live `step` text
 *  from `bench.ts` while it runs.
 *
 *  Deliberately shows NO speed number and NO duration estimate anywhere —
 *  an earlier draft of this step hardcoded "~120 tokens/s", which directly
 *  contradicted the founder's "no need to show speed during onboarding"
 *  decision already recorded in ADR-338. The full result (including t/s) is
 *  still shown later by the existing results dialog outside onboarding. */
export default function TuneOfferStep({ onContinue, ctx }: StepComponentProps) {
  const { data: status } = useStatus()
  const bench = status?.bench
  const running = bench?.running ?? false
  const engineState = status?.engine.state
  const engineFree = engineState === 'stopped' || engineState === 'error'
  const { patchCtx } = useOnboardingMachine()
  // `ctx.tune` is captured at the moment "Run auto-tuner" is clicked, before the stop-then-bench
  // sequence clears `status.model` — bench.ts always leaves the engine stopped when a run finishes
  // (cancelled or not), so Payoff's "your model is ready" premise needs its key to reload it.
  const { tune, tuneAccepted } = ctx
  // The daemon keeps the last sweep's outcome, so it can be another model's, or one from before the wizard. `tune` is
  // cleared once its model is given back: that model is then the loaded one.
  const ownSweepEnded = Boolean(bench?.done && tuneAccepted && !tune?.stopping && bench.modelKey === (tune?.modelKey ?? status?.model?.key))
  // A sweep that was stopped, or found nothing, is done without a result to review.
  const finished = Boolean(ownSweepEnded && bench?.result)
  const sweepError = ownSweepEnded && !bench?.result ? bench?.error : undefined
  const [error, setError] = useState<string | null>(null)
  const [reloading, setReloading] = useState(false)

  const startSweep = useCallback((modelKey: string) => {
    patchCtx({ tune: { modelKey, stopping: false }, tuneAccepted: true })
    startBench(modelKey).catch((e) => setError(e instanceof Error ? e.message : 'Could not start auto-tune.'))
  }, [patchCtx])

  useEffect(() => {
    if (tune?.stopping && engineFree) startSweep(tune.modelKey)
  }, [tune, engineFree, startSweep])

  const run = () => {
    const modelKey = status?.model?.key
    if (!modelKey) return
    track('onboarding', 'accept_autotune')
    setError(null)
    if (engineFree) {
      startSweep(modelKey)
      return
    }
    // The runner requires a fully free engine (409 otherwise) — the model Payoff needs is
    // still loaded at this point, so a bare `startBench` call 409s every time. Found live:
    // "Run auto-tuner" appeared to do nothing because the click's promise was fire-and-forget
    // (`void startBench(...)`), silently swallowing that exact 409. Mirrors
    // ModelDetailDialog's "Stop & benchmark" pattern — stop first, fire the sweep (the effect
    // above) once the engine actually reports stopped.
    patchCtx({ tune: { modelKey, stopping: true }, tuneAccepted: true })
    stopEngine().catch((e) => {
      patchCtx({ tune: undefined })
      setError(e instanceof Error ? e.message : 'Could not stop the engine to start auto-tune.')
    })
  }

  const continueToPayoff = async () => {
    // "Declined" means Continue was clicked without ever running a sweep. Continuing after or
    // during one is not a decline, just proceeding onward.
    if (!tuneAccepted) track('onboarding', 'decline_autotune')
    if (tune) await giveModelBack(tune)
    onContinue()
  }

  const giveModelBack = async (taken: StartedTune) => {
    setReloading(true)
    patchCtx({ tune: { ...taken, stopping: false } })
    try {
      await reloadTunedModel(taken)
      patchCtx({ tune: undefined })
    } catch {
      // Payoff does not check for a model: it opens a chat, or Code, where the user picks one.
    }
    setReloading(false)
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3 mb-2">
        <ArrowUpRight size={20} className="text-accent" />
        <h3 className="text-lg font-semibold text-ink">Make it faster</h3>
      </div>
      <p className="text-sm text-muted mb-6">
        Auto-tune can find faster settings for your hardware. It reloads the model several
        times, so you can't chat while it runs.
      </p>

      <div className="bg-panel-2 border border-border rounded-xl p-5">
        {finished ? (
          <div className="flex items-center gap-3">
            <Check size={16} className="text-accent" />
            <span className="text-sm text-ink">Auto-tune finished — review the result in Models.</span>
          </div>
        ) : running || tune?.stopping ? (
          <div className="flex items-center gap-3">
            <Loader2 size={16} className="text-accent animate-spin" />
            <span className="text-sm text-ink">{running ? (status?.bench?.step ?? 'Running…') : 'Stopping the current model…'}</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={run}
            disabled={!status?.model}
            className="inline-flex items-center gap-2 rounded-lg border border-accent bg-accent/10 text-accent py-2.5 px-4 text-sm font-medium hover:bg-accent/20 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            Run auto-tuner
            <ArrowUpRight size={14} />
          </button>
        )}
        {tune && (running || tune.stopping) && (
          <p className="mt-3 text-xs text-muted">Continue stops auto-tune and loads your model again.</p>
        )}
        {(error ?? sweepError) && <p className="mt-3 text-xs text-red-400">{error ?? sweepError}</p>}
      </div>

      {/* No per-step "Skip onboarding" here — the shell's own top-bar and bottom-link
          skip already cover every step; a third, redundant copy here duplicated one of
          them exactly, found live: two identically-labeled buttons on one screen. */}
      <div className="pt-2">
        <button
          type="button"
          onClick={continueToPayoff}
          disabled={reloading}
          className="inline-flex items-center gap-2 rounded-lg border border-border bg-panel px-4 py-2 text-sm text-muted hover:border-accent/50 hover:text-ink disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          {reloading ? <Loader2 size={14} className="animate-spin" /> : null}
          {reloading ? 'Loading your model…' : 'Continue'}
        </button>
      </div>
    </div>
  )
}
