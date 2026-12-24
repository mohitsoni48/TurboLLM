// What a generation card shows for one job snapshot (MGCH-C-030, MGCH-C-033, MGCH-C-034, MGCH-C-035, MGCH-C-039,
// MGCH-C-082): its title (generating while the job runs, the result once done, the end state text otherwise), the parent's stage or end text, whether the result shows, and whether Cancel or Retry are offered. A
// fork's or an edit's copy of a part (a reference part) never acts on the job. The parent sends the change to rendering
// before the backend reports a step; the only rendering text names step and total, so that snapshot has no stage text
// of its own and the card keeps the stage it showed before (`keepsEarlierStage`).
import { isEndState } from './announcements'
import type { KeyedText } from './keyed-text'

export type CardJobState = 'queued' | 'starting' | 'freeing_gpu' | 'rendering' | 'saving' | 'done' | 'failed' | 'cancelled' | 'interrupted'

export interface CardJob {
  state: CardJobState
  ahead?: number
  step?: number
  total?: number
  model?: string
  machine?: string
  reason?: string
}

export interface CardViewInput {
  kind: 'image' | 'video'
  job: CardJob
  queuePhase: 'idle' | 'running' | 'reloading'
  linkDown: boolean
  partKind: 'owning' | 'reference'
}

export interface CardView {
  title: KeyedText
  text: KeyedText | null
  showsResult: boolean
  canCancel: boolean
  canRetry: boolean
  keepsEarlierStage: boolean
}

/** Whether the job is rendering but has not reported its step and total yet. */
function awaitsFirstStep(job: CardJob): boolean {
  return job.state === 'rendering' && (job.step === undefined || job.total === undefined)
}

function stageText(job: CardJob): KeyedText | null {
  switch (job.state) {
    case 'queued': return { key: 'mgen.stage.queued', args: { ahead: job.ahead ?? 0 } }
    case 'starting': return { key: 'mgen.stage.starting_backend', args: {} }
    case 'freeing_gpu': return { key: 'mgen.stage.freeing_gpu', args: { model: job.model ?? '' } }
    case 'rendering': return job.step === undefined || job.total === undefined ? null : { key: 'mgen.stage.rendering', args: { step: job.step, total: job.total } }
    case 'saving': return { key: 'mgen.stage.saving', args: {} }
    case 'done': return null
    case 'failed': return { key: 'mgen.state.failed', args: { reason: job.reason ?? '' } }
    case 'cancelled': return { key: 'mgen.state.cancelled', args: {} }
    case 'interrupted': return { key: 'mgen.state.interrupted', args: {} }
  }
}

function titleOf(kind: CardViewInput['kind'], job: CardJob): KeyedText {
  if (job.state === 'done') return { key: kind === 'video' ? 'mgch.card.title_video_done' : 'mgch.card.title_image_done', args: {} }
  if (isEndState(job.state)) return stageText(job) ?? { key: `mgen.state.${job.state}`, args: {} }
  return { key: kind === 'video' ? 'mgch.card.title_video' : 'mgch.card.title_image', args: {} }
}

export function cardView({ kind, job, linkDown, partKind }: CardViewInput): CardView {
  const ended = isEndState(job.state)
  const owning = partKind === 'owning'
  const reconnecting = linkDown && !ended
  return {
    title: titleOf(kind, job),
    text: reconnecting ? { key: 'mgen.stage.reconnecting', args: { machine: job.machine ?? '' } } : stageText(job),
    showsResult: job.state === 'done',
    canCancel: owning && !ended,
    canRetry: owning && ended && job.state !== 'done',
    keepsEarlierStage: !reconnecting && awaitsFirstStep(job),
  }
}
