// What a generation card shows for one job snapshot (MGCH-C-030, MGCH-C-033, MGCH-C-034, MGCH-C-035, MGCH-C-082):
// its title, the parent's stage or end text, whether the result shows, and whether Cancel or Retry are offered. A
// fork's or an edit's copy of a part (a reference part) never acts on the job.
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
  title: string
  text: KeyedText | null
  showsResult: boolean
  canCancel: boolean
  canRetry: boolean
}

function stageText(job: CardJob): KeyedText | null {
  switch (job.state) {
    case 'queued': return { key: 'mgen.stage.queued', args: { ahead: job.ahead ?? 0 } }
    case 'starting': return { key: 'mgen.stage.starting_backend', args: {} }
    case 'freeing_gpu': return { key: 'mgen.stage.freeing_gpu', args: { model: job.model ?? '' } }
    case 'rendering': return { key: 'mgen.stage.rendering', args: { step: job.step ?? 0, total: job.total ?? 0 } }
    case 'saving': return { key: 'mgen.stage.saving', args: {} }
    case 'done': return null
    case 'failed': return { key: 'mgen.state.failed', args: { reason: job.reason ?? '' } }
    case 'cancelled': return { key: 'mgen.state.cancelled', args: {} }
    case 'interrupted': return { key: 'mgen.state.interrupted', args: {} }
  }
}

export function cardView({ kind, job, linkDown, partKind }: CardViewInput): CardView {
  const ended = isEndState(job.state)
  const owning = partKind === 'owning'
  const reconnecting = linkDown && !ended
  return {
    title: kind === 'video' ? 'mgch.card.title_video' : 'mgch.card.title_image',
    text: reconnecting ? { key: 'mgen.stage.reconnecting', args: { machine: job.machine ?? '' } } : stageText(job),
    showsResult: job.state === 'done',
    canCancel: owning && !ended,
    canRetry: owning && ended && job.state !== 'done',
  }
}
