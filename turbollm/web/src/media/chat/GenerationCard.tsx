// One generation part of a reply (MGCH-C-030 to MGCH-C-041): a progress card following its job, with the parent's
// stage text, a whole percent that never goes down, the latest preview, Cancel and Retry, and the result in the card
// once the job is done; or the setup card when the submission was refused or failed for setup. A reference part (a
// fork's or an edit's copy) follows the job read-only. Without `media:generate`, the not-allowed marker stands in.
import { useState } from 'react'
import { browserLocale, formatCount } from '../mgen-strings'
import { isEndState, nextAnnouncement } from './announcements'
import { type CardJob, type CardJobState, cardView } from './card-view'
import type { GenerationMediaItem, GenerationPart } from './generation-types'
import { GenerationResult } from './GenerationResult'
import { BlurredMedia } from '../nsfw/BlurredMedia'
import { useMgchText } from './mgch-strings'
import { SetupCard } from './SetupCard'
import { setupForCategory } from './setup-card'
import { type PartRef, useJobCard } from './useJobCard'
import { useMediaAccess } from './useMediaAccess'

const CARD_CLASS = 'my-2 min-w-0 rounded-lg border border-border bg-panel px-3 py-2.5 text-[13px]'

function kindOf(part: GenerationPart): 'image' | 'video' {
  return part.requested.mode?.endsWith('_video') ? 'video' : 'image'
}

/** The job as the card shows it: the latest snapshot, or the part's stored state until the first read. */
function cardJob(part: GenerationPart, snapshot: ReturnType<typeof useJobCard>['entry']): CardJob {
  const job = snapshot?.snapshot
  if (!job) return { state: part.lastState as CardJobState }
  return {
    state: job.state as CardJobState,
    ahead: job.jobs_ahead ?? 0,
    step: job.step ?? undefined,
    total: job.total ?? undefined,
    model: job.model ?? undefined,
    machine: job.machine ?? undefined,
    reason: job.end?.reason,
  }
}

/** The items a done job made: the part's, or the media its end named (a part stored before the job ended). */
function doneItems(part: GenerationPart, mediaIds: readonly string[], kind: 'image' | 'video'): GenerationMediaItem[] {
  if (part.mediaItems.length > 0) return part.mediaItems
  return mediaIds.map((id) => ({ id, type: kind }))
}

interface ShownStage {
  state: string
  text: string
}

/** The stage the card shows: the job's, or the one shown before while the job has no stage text of its own yet. */
function useShownStage(stage: ShownStage, keepsEarlierStage: boolean): ShownStage {
  const [shown, setShown] = useState(stage)
  if (!keepsEarlierStage && (shown.state !== stage.state || shown.text !== stage.text)) setShown(stage)
  return keepsEarlierStage ? shown : stage
}

/** The text a card's live region holds: the stage when the state changed, kept while only the step moves. A stage
 *  with no text yet is not announced, so its text is announced once it has one. */
function useAnnounced({ state, text }: ShownStage): string {
  const [said, setSaid] = useState<ShownStage | null>(null)
  if (text && nextAnnouncement(said?.state ?? null, { state }) && said?.state !== state) setSaid({ state, text })
  return said?.text ?? text
}

/** The setup card a part shows instead of progress: its submission was refused, or its job failed for setup. */
function partSetup(part: GenerationPart, card: ReturnType<typeof useJobCard>, state: CardJobState) {
  if (card.jobId === null) {
    const view = setupForCategory(part.refusal?.category)
    return view ? { view, reason: part.refusal?.reason } : null
  }
  const end = card.entry?.snapshot.end
  const view = state === 'failed' ? setupForCategory(end?.category) : null
  return view ? { view, reason: end?.reason } : null
}

function CardPercent({ entry, label }: { entry: ReturnType<typeof useJobCard>['entry']; label: string }) {
  const t = useMgchText()
  const percent = entry?.percent
  if (!percent || entry?.snapshot.percent === null) return null
  return (
    <div className="mt-1.5 flex items-center gap-2">
      <div data-testid="mgch.card.progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent.bar} className="h-1 flex-1 overflow-hidden rounded-full bg-border">
        <div className="h-full bg-accent" style={{ width: `${percent.bar}%` }} />
      </div>
      <span data-testid="mgch.card.percent" className="text-[12px] tabular-nums text-muted">{t('mgch.card.percent', { percent: formatCount(percent.shown, browserLocale()) })}</span>
    </div>
  )
}

function CardActions({ card, canCancel, canRetry }: { card: ReturnType<typeof useJobCard>; canCancel: boolean; canRetry: boolean }) {
  const t = useMgchText()
  if (!canCancel && !canRetry) return null
  return (
    <div className="mt-2 flex gap-3 text-[12px]">
      {canCancel && (
        <button type="button" data-testid="mgch.card.cancel" disabled={card.cancelling} onClick={card.cancel} className="font-medium text-accent hover:underline disabled:opacity-40">
          {t('mgch.card.cancel')}
        </button>
      )}
      {canRetry && (
        <button type="button" data-testid="mgch.card.retry" disabled={card.retrying} onClick={card.retry} className="font-medium text-accent hover:underline disabled:opacity-40">
          {t('mgch.card.retry')}
        </button>
      )}
    </div>
  )
}

/** A running or ended job's stage, percent, preview and, once done, result. */
function CardProgress({ card, part, partRef, view, stage, running }: {
  card: ReturnType<typeof useJobCard>
  part: GenerationPart
  partRef: PartRef
  view: ReturnType<typeof cardView>
  stage: string
  running: boolean
}) {
  const t = useMgchText()
  const kind = kindOf(part)
  const prompt = part.requested.prompt ?? ''
  const snapshot = card.entry?.snapshot
  return (
    <>
      {stage && <p data-testid="mgch.card.stage" className="mt-1.5 text-ink">{stage}</p>}
      {running && <CardPercent entry={card.entry} label={t(view.title.key, view.title.args)} />}
      {card.preview && (
        <BlurredMedia surface="preview" jobId={card.jobId ?? part.jobId} media="image" className="mt-2 inline-block max-w-full rounded-lg align-top">
          {({ blurred, withheld }) => (
            <img data-testid="mgch.card.preview" src={withheld ? undefined : card.preview?.src} alt={blurred ? '' : t('mgch.card.preview_alt', { kind })} className="block max-h-64 object-contain" />
          )}
        </BlurredMedia>
      )}
      {view.showsResult && <GenerationResult items={doneItems(part, snapshot?.media_ids ?? snapshot?.end?.media_ids ?? [], kind)} prompt={prompt} part={partRef} canUseAsInput jobId={card.jobId ?? part.jobId} />}
    </>
  )
}

export function GenerationCard({ part, convId, messageId }: { part: GenerationPart; convId: string; messageId: string }) {
  const t = useMgchText()
  const access = useMediaAccess()
  const ref: PartRef = { convId, messageId, partId: part.partId }
  const card = useJobCard(ref, part.jobId)
  const kind = kindOf(part)
  const prompt = part.requested.prompt ?? ''
  const job = cardJob(part, card.entry)
  const view = cardView({ kind, job, queuePhase: 'idle', linkDown: false, partKind: part.kind })
  const owning = part.kind === 'owning' && !access.denied
  const stage = useShownStage({ state: job.state, text: view.text ? t(view.text.key, view.text.args) : '' }, view.keepsEarlierStage)
  const announced = useAnnounced({ state: stage.state, text: job.state === 'done' ? t('mgen.state.done') : stage.text })

  const setup = partSetup(part, card, job.state)
  if (setup) {
    return <SetupCard view={setup.view} reason={setup.reason} values={access.machine ? { machine: access.machine } : undefined} onRetry={owning ? card.retry : undefined} retrying={card.retrying} />
  }
  const title = t(view.title.key, view.title.args)
  return (
    <fieldset data-testid="mgch.card" aria-label={title} className={CARD_CLASS}>
      <p data-testid="mgch.card.title" className="font-medium text-ink">{title}</p>
      <p data-testid="mgch.card.prompt" className="mt-0.5 text-muted">{prompt}</p>
      {access.denied ? (
        <p className="mt-1.5 text-muted">{t('mgen.error.permission_denied', { capability: 'media:generate' })}</p>
      ) : (
        <CardProgress card={card} part={part} partRef={ref} view={view} stage={stage.text} running={!isEndState(job.state)} />
      )}
      <div data-testid="mgch.card.live_region" aria-live="polite" className="sr-only">{access.denied ? '' : announced}</div>
      {owning && <CardActions card={card} canCancel={view.canCancel} canRetry={view.canRetry} />}
    </fieldset>
  )
}
