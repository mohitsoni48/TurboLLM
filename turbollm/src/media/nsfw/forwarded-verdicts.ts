// NSFW judging on a forwarding device (MGNB-C-011, MGNB-C-012.5, MGNB-C-012.6, MGNB-C-106; SF-5): it never loads a
// classifier. Its own items take their media host's verdict fields when the host announces a verdict, and on every
// reconnect for those still pending here; each pending to final change is announced to this device's clients once.
// While its own setting is on it holds a judge lease on the host (sent again on every reconnect, withdrawn when the
// setting goes off). Its status shows the host's classifier state naming the host, or unreachable while the link is
// down.
import type { HostObserver } from '../backend/forwarding/forwarding'
import type { ChosenLink } from '../backend/forwarding/forward-link'
import type { HostEvent } from '../backend/forwarding/server-sent-events'
import type { MediaEventSink } from '../events/media-event-hub'
import type { MediaStore } from '../store/media-store'
import { type ClassifierStatus, forwardedClassifierState, type NsfwStatus } from './domain/classifier-state'
import { verdictFromFields, verdictNotice } from './domain/verdict'
import type { NsfwStatePusher, NsfwStatusSource } from './nsfw-state-board'
import type { VerdictRepository } from './verdict-repository'

export interface ForwardedVerdictsDeps {
  store: MediaStore
  repo: VerdictRepository
  events: MediaEventSink
  pusher: NsfwStatePusher
  /** This device's own "Blur NSFW results". */
  blur: () => boolean
  /** The link chosen for media generation, or null. */
  chosen: () => ChosenLink | null
  /** Whether this device's item lives on a media host. */
  isOnHost: (mediaId: string) => boolean
  warn(line: string): void
}

type HostState = Pick<ClassifierStatus, 'state' | 'count'>

const HOST_STATES: readonly string[] = ['off', 'checking', 'ready', 'unavailable']

export class ForwardedVerdicts implements HostObserver, NsfwStatusSource {
  /** The host's classifier state as last heard; null while the link is down. */
  private host: HostState | null = null
  private stopped = false

  constructor(private readonly deps: ForwardedVerdictsDeps) {}

  /** The daemon stops: the database closes, so nothing is written or pushed any more. */
  stop(): void {
    this.stopped = true
  }

  async read(): Promise<NsfwStatus> {
    return this.known()
  }

  known(): NsfwStatus {
    return { blur: this.deps.blur(), classifier: forwardedClassifierState(this.deps.chosen()?.machine ?? null, this.host) }
  }

  async hostEvent(event: HostEvent): Promise<void> {
    if (this.stopped) return
    if (event.name === 'mgnb.state') this.tookHostState(event.data.classifier)
    if (event.name === 'media.verdict' && typeof event.data.id === 'string') await this.followVerdict(event.data.id)
  }

  async opened(link: ChosenLink): Promise<void> {
    if (this.stopped) return
    const status = await link.client.status()
    if (status.kind === 'unreachable' || this.stopped) return
    this.tookHostState(status.status < 300 ? (status.body.nsfw as { classifier?: unknown } | undefined)?.classifier : undefined)
    if (this.deps.blur()) await this.sendLease(link, true)
    await this.catchUp(link)
  }

  dropped(): void {
    if (this.stopped) return
    this.host = null
    this.deps.pusher.push(this.known())
  }

  /** This device's setting changed: the lease follows it, and the status shows it. */
  settingChanged(): void {
    this.deps.pusher.push(this.known())
    const link = this.deps.chosen()
    if (link) this.lease(link, this.deps.blur())
  }

  /** A new item of this device: with the setting on, the host is asked to judge it. */
  itemAdded(mediaId: string): void {
    const link = this.deps.chosen()
    const item = this.deps.store.get(mediaId)
    if (!link || !item || !this.deps.isOnHost(mediaId)) return
    // Taken in with the host's verdict already final (judged before this device read its record): announced now, the
    // one change from pending this device's clients see.
    if (item.verdict.verdict !== 'pending') {
      this.deps.events.publish({ name: 'media.verdict', data: verdictNotice(mediaId, item.verdict), credential: item.credential })
      return
    }
    if (this.deps.blur()) this.lease(link, true, [mediaId])
    // The host may have judged it after this device read its record but before taking it in.
    this.followVerdict(mediaId).catch((error: unknown) => this.deps.warn(`[media] nsfw verdict read failed: ${String(error)}`))
  }

  private lease(link: ChosenLink, wanted: boolean, items?: string[]): void {
    this.sendLease(link, wanted, items).catch((error: unknown) => this.deps.warn(`[media] nsfw judge request failed: ${String(error)}`))
  }

  /** Sends the lease; a host that cannot be reached gets it again when the link returns. */
  private async sendLease(link: ChosenLink, wanted: boolean, items?: string[]): Promise<void> {
    await link.client.judge(items ? { items, wanted } : { wanted })
  }

  /** The host's state from a status read or a `mgnb.state` event; a host without this feature reads unavailable. */
  private tookHostState(raw: unknown): void {
    const classifier = (raw ?? {}) as { state?: unknown; count?: unknown }
    const known = typeof classifier.state === 'string' && HOST_STATES.includes(classifier.state)
    this.host = known ? { state: classifier.state as HostState['state'], count: typeof classifier.count === 'number' ? classifier.count : null } : { state: 'unavailable', count: null }
    this.deps.pusher.push(this.known())
  }

  /** The host announced a verdict: this device's copy takes the host's record fields. */
  private async followVerdict(mediaId: string): Promise<void> {
    const link = this.deps.chosen()
    if (!link || !this.waitsHere(mediaId)) return
    const record = await link.client.mediaRecord(mediaId)
    if (record.kind === 'answer' && record.status < 300) this.mirror(mediaId, record.body)
  }

  /** Every item of this device still pending here takes the host's verdict (verdicts announced while the link was
   *  down), page by page of the host's listing. */
  private async catchUp(link: ChosenLink): Promise<void> {
    let cursor: string | null = null
    do {
      const page = await link.client.mediaList(cursor)
      if (page.kind === 'unreachable' || page.status >= 300) return
      const items = Array.isArray(page.body.items) ? (page.body.items as Record<string, unknown>[]) : []
      for (const item of items) if (typeof item.id === 'string' && this.waitsHere(item.id)) this.mirror(item.id, item)
      cursor = typeof page.body.next_cursor === 'string' ? page.body.next_cursor : null
    } while (cursor)
  }

  private waitsHere(mediaId: string): boolean {
    return this.deps.isOnHost(mediaId) && this.deps.store.get(mediaId)?.verdict.verdict === 'pending'
  }

  private mirror(mediaId: string, hostRecord: Record<string, unknown>): void {
    if (this.stopped) return
    const verdict = verdictFromFields(hostRecord)
    const item = this.deps.store.get(mediaId)
    const final = verdict.verdict
    if (final === 'pending' || !item) return
    const judged = { verdict: final, reason: verdict.reason, classifierVersion: verdict.classifierVersion, judgedAt: verdict.judgedAt ?? 0 }
    if (!this.deps.repo.writeFinal(mediaId, judged)) return
    this.deps.events.publish({ name: 'media.verdict', data: verdictNotice(mediaId, verdict), credential: item.credential })
  }
}
