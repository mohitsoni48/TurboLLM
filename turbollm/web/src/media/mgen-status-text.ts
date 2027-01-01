// The words and numbers of the media generation status surfaces (MGEN-C-080, MGEN-C-083, MGEN-C-085): the header chip,
// and the details rows the status panel and the Settings > ComfyUI block share. Built from the one status query with
// the same rules as the daemon (mgen-status-view.ts), text from the `mgen.*` keys and numbers in the browser's locale.
import type { MediaGenerationStatus } from '@contract/media-status'
import { useFollowedMediaJobs } from '../lib/mgen-followed-jobs'
import { useMediaGenerationStatus } from '../lib/mgen-queries'
import { browserLocale, formatCount, formatSize, formatWholePercent, type MgenText, useMgenText } from './mgen-strings'
import type { RecentJob } from './mgen-recent-jobs'
import { type GpuHoldReason, statusView, type StatusView } from './mgen-status-view'

export interface ChipText {
  stage: string
  /** Absent during a gate-only hold and while reloading. */
  percent: string | null
  queueLength: string | null
  /** The chip's accessible name. */
  name: string
}

export interface DetailsText {
  backendState: string
  queueLength: string
  runningJob: string
  /** Shown only while the GPU is held for media generation. */
  gpuHeld: string | null
  storage: string | null
  linkedMachine: string | null
}

export interface RecentJobText {
  id: string
  /** The job's end state (`mgen.state.*`). */
  state: string
  mediaIds: string[]
}

export interface MediaStatusText {
  chip: ChipText | null
  /** Null until the status is known, and for a credential that may not read it. */
  details: DetailsText | null
}

export function useMediaStatusText(): MediaStatusText {
  const t = useMgenText()
  const status = useMediaGenerationStatus().data
  if (!status) return { chip: null, details: null }
  const locale = browserLocale()
  const view = statusView({
    phase: status.phase === 'running' || status.phase === 'reloading' ? status.phase : 'idle',
    gpuHold: (status.hold_reason ?? 'none') as GpuHoldReason,
    stage: status.running ? `mgen.stage.${status.running.stage}` : null,
    percent: status.running?.percent ?? null,
    queued: status.queued,
    model: status.model,
  })
  const words = new StatusWords(t, status, locale)
  return { chip: words.chip(view), details: words.details(view) }
}

/** The jobs the page saw end, the latest first, each with its end state's text (MGEN-W-002). */
export function useRecentJobsText(): RecentJobText[] {
  const t = useMgenText()
  return useFollowedMediaJobs().recent.map((job) => recentJobText(t, job))
}

function recentJobText(t: MgenText, job: RecentJob): RecentJobText {
  return { id: job.id, state: t(`mgen.state.${job.state}`, { reason: job.reason ?? '' }), mediaIds: job.mediaIds }
}

class StatusWords {
  constructor(
    private readonly t: MgenText,
    private readonly status: MediaGenerationStatus,
    private readonly locale: string,
  ) {}

  chip(view: StatusView): ChipText | null {
    const chip = view.chip
    if (!chip) return null
    const stage = this.stage(chip.stage)
    const percent = chip.percent === null ? null : formatWholePercent(chip.percent, this.locale)
    const count = chip.queueLength === null ? null : formatCount(chip.queueLength, this.locale)
    return {
      stage,
      percent,
      queueLength: count === null ? null : this.t('mgen.status.queue_length', { count }),
      name: this.t(chip.name, { stage, percent: percent ?? '', count: count ?? '' }),
    }
  }

  details(view: StatusView): DetailsText {
    const { panel } = view
    const count = formatCount(this.status.queued, this.locale)
    return {
      backendState: this.t('mgen.status.backend_state', { state: this.status.availability }),
      queueLength: this.t('mgen.status.queue_length', { count }),
      runningJob: this.runningJob(panel.runningJob, panel.percent),
      gpuHeld: panel.gpuHeld ? this.t('mgen.status.gpu_held') : null,
      storage: this.storage(),
      linkedMachine: this.status.link ? this.t('mgen.status.linked_machine', { machine: this.status.link.machine, link_state: this.status.link.state }) : null,
    }
  }

  private runningJob(stageKey: string, percent: number | null): string {
    if (stageKey === 'mgen.status.idle') return this.t(stageKey)
    const line = this.t('mgen.status.running_job', { stage: this.stage(stageKey) })
    return percent === null ? line : `${line} ${formatWholePercent(percent, this.locale)}`
  }

  private storage(): string | null {
    const total = this.status.storage?.total
    if (!total) return null
    return this.t('mgen.status.storage', { count: formatCount(total.count, this.locale), size: formatSize(total.bytes, this.locale) })
  }

  /** A stage key's text, its placeholders filled from the status. A rendering stage before the job reports a step
   *  reads as ComfyUI rendering, so no step is shown without its numbers. */
  private stage(key: string): string {
    const { running, model, queued, link } = this.status
    const stepKnown = running?.step != null && running.total != null
    if (key === 'mgen.stage.rendering' && !stepKnown) return this.t('mgen.status.comfyui_rendering')
    return this.t(key, {
      step: running?.step ?? '',
      total: running?.total ?? '',
      model: running?.model ?? model ?? '',
      ahead: formatCount(queued, this.locale),
      machine: link?.machine ?? '',
    })
  }
}
