// media-generation/nsfw-blur as the daemon wires it (plan section 2): built after the media module. On a media host
// the judge worker, the classifier holder and the state; on a forwarding device the host's verdicts and state
// (forwarded-verdicts.ts). It follows "Blur NSFW results" through the config store's update listeners and new and
// deleted items through the media event hub, and shows its state in the media generation status. Boot puts the
// pending items judging is wanted for back on the worker (MGNB-C-010.12).
import type { SqlDb } from '../../chat/store/sqlite-adapter.js'
import type { MediaClock } from '../clock'
import type { MediaEvent, MediaEventListener } from '../events/media-event-hub'
import type { MediaModule } from '../media-module'
import { ClassifierHolder } from './classifier/classifier-holder'
import type { ClassifierRuntime } from './classifier/classifier-runtime'
import { NSFW_VALUES } from './domain/nsfw-values'
import { verdictNotice } from './domain/verdict'
import type { FrameReader } from './frames/frame-reader'
import { ForwardedVerdicts } from './forwarded-verdicts'
import { JudgeLog } from './judge-log'
import { JudgeWorker } from './judge-worker'
import { JudgingWants } from './judging-wants'
import { HostNsfwState, NsfwStatePusher } from './nsfw-state-board'
import { VerdictRepository } from './verdict-repository'

export interface NsfwModuleOptions {
  media: MediaModule
  /** The daemon's database, which holds the media store's verdict columns. */
  db: SqlDb
  clock: MediaClock
  /** This daemon's "Blur NSFW results" as config holds it now. */
  blur: () => boolean
  /** Subscribes to config writes; answers the unsubscribe. */
  onConfigUpdate: (listener: () => void) => () => void
  install: string
  runtime: ClassifierRuntime
  frames: FrameReader
}

/** What one side (media host or forwarding device) does when something it follows happens. */
interface Side {
  added(mediaId: string): void
  deleted(mediaId: string): void
  settingChanged(): void
  stop(): void
}

export class NsfwModule {
  /** A media host's judge lease route; null on a forwarding device, whose host judges. */
  readonly wants: JudgingWants | null
  private readonly side: Side
  private readonly unsubscribe: (() => void)[] = []
  private stopped = false
  private lastBlur: boolean

  constructor(options: NsfwModuleOptions) {
    const repo = new VerdictRepository(options.db)
    const pusher = new NsfwStatePusher(options.media.events)
    this.lastBlur = options.blur()
    const forwarding = options.media.forwarding
    if (forwarding) {
      const forwarded = new ForwardedVerdicts({
        store: options.media.store,
        repo,
        events: options.media.events,
        pusher,
        blur: options.blur,
        chosen: () => forwarding.link.chosen(),
        isOnHost: (id) => forwarding.media.isOnHost(id),
        warn: (line) => console.warn(line),
      })
      options.media.statusBoard.showNsfw(forwarded)
      forwarding.follow(forwarded)
      this.wants = null
      this.side = forwardedSide(forwarded)
    } else {
      this.wants = new JudgingWants(options.blur)
      this.side = this.hostSide(options, repo, pusher, this.wants)
    }
    this.unsubscribe.push(options.media.events.subscribe(this.listener()))
    this.unsubscribe.push(options.onConfigUpdate(() => this.configChanged(options.blur())))
  }

  stop(): void {
    this.stopped = true
    for (const off of this.unsubscribe.splice(0)) off()
    this.side.stop()
  }

  private configChanged(blur: boolean): void {
    if (blur === this.lastBlur) return
    this.lastBlur = blur
    this.later(() => this.side.settingChanged())
  }

  private listener(): MediaEventListener {
    return {
      event: (event: MediaEvent) => {
        const id = typeof event.data.id === 'string' ? event.data.id : null
        if (!id) return
        if (event.name === 'media.added') this.later(() => this.side.added(id))
        if (event.name === 'media.deleted') this.side.deleted(id)
      },
      preview: () => undefined,
    }
  }

  /** After the event being published reaches every listener, so the events this causes follow it in order. */
  private later(work: () => void): void {
    queueMicrotask(() => {
      if (!this.stopped) work()
    })
  }

  private hostSide(options: NsfwModuleOptions, repo: VerdictRepository, pusher: NsfwStatePusher, wants: JudgingWants): Side {
    const warn = (line: string) => console.warn(line)
    const { clock } = options
    const classifier = new ClassifierHolder({ install: options.install, runtime: options.runtime, clock, idleUnloadMs: NSFW_VALUES.idleUnloadS * 1000, warn })
    const state = new HostNsfwState({ blur: options.blur, wants, repo, classifier, pusher })
    const log = new JudgeLog((line) => console.info(line))
    const events = options.media.events
    const worker = new JudgeWorker({
      repo,
      wants,
      storedPath: (id) => options.media.store.storedPath(id),
      frames: options.frames,
      classifier,
      clock,
      timeoutMs: NSFW_VALUES.judgeTimeoutS * 1000,
      warn,
      judged: (item, judged, durationMs) => {
        events.publish({ name: 'media.verdict', data: verdictNotice(item.id, judged), credential: item.credential })
        log.verdict(item.id, judged, durationMs)
        state.refresh()
      },
    })
    options.media.statusBoard.showNsfw(state)
    const offWants = wants.onChange(() => this.later(() => {
      state.refresh()
      worker.wake()
    }))
    if (wants.isWanted()) worker.wake()
    return {
      added: () => {
        if (!wants.isWanted()) return
        state.refresh()
        worker.wake()
      },
      deleted: (id) => {
        worker.deleted(id)
        if (wants.isWanted()) this.later(() => state.refresh())
      },
      settingChanged: () => wants.changed(),
      stop: () => {
        offWants()
        state.stop()
        worker.stop()
      },
    }
  }
}

function forwardedSide(forwarded: ForwardedVerdicts): Side {
  return {
    added: (id) => forwarded.itemAdded(id),
    deleted: () => undefined,
    settingChanged: () => forwarded.settingChanged(),
    stop: () => forwarded.stop(),
  }
}
