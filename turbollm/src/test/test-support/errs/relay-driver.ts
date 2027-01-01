// The relay driver of checks.md (Harness): one media relay (MediaRelay, the writer the event channel gives each page)
// over a scripted page-like stream that can stop reading, read again, leave, or fail its next write while open; an
// event of a test-only kind whose data the channel's serialiser rejects; and a snapshot builder that can be made to
// fail once. Relays are built with their production default log, so their lines reach the shared daemon log capture.
import type { MediaCredential } from '../../../media/domain/access'
import type { MediaEvent } from '../../../media/events/media-event-hub'
import { MediaRelay } from '../../../media/events/media-relay'
import { ManualClock } from '../../../media/test/test-support/media-daemon'
import { PLANTED } from './warn-lines'
import { ScriptedStream } from './scripted-stream'

export const OWNER: MediaCredential = { kind: 'owner', grant: null, identity: 'owner' } as MediaCredential
/** Long enough for the preview throttle to let the next frame through. */
const THROTTLE_GAP_MS = 1000

/** One offer of the backlog vectors (errs_relay_backlog): `count` events named `name`, or one preview frame. */
export type Offer = { name: string; count: number } | { name: 'mgen.preview'; frame: string }

/** A run of what the page received, as the backlog vectors give it. */
export type Received = { name: string; count: number } | { name: 'mgen.preview'; frame: string }

export class RelayDriver {
  readonly stream = new ScriptedStream()
  readonly clock = new ManualClock()
  readonly relay: MediaRelay
  snapshots = 0
  private snapshotFailure: string | null = null

  constructor() {
    this.relay = new MediaRelay(this.stream, OWNER, this.clock, async () => {
      this.snapshots++
      const failure = this.snapshotFailure
      this.snapshotFailure = null
      if (failure !== null) throw new Error(failure)
      return { jobs: [], queue: [] }
    })
  }

  /** The relay with its first snapshot handed to the page; with `readerStopped` the page has not read it yet. */
  static async opened(readerStopped = false): Promise<RelayDriver> {
    const driver = new RelayDriver()
    if (readerStopped) {
      driver.stream.stopReader()
      void driver.relay.start()
      await settle()
    } else {
      await driver.relay.start()
    }
    return driver
  }

  snapshotFailsOnce(message: string): void {
    this.snapshotFailure = message
  }

  emit(name: string, data: Record<string, unknown> = { id: `j-${name}` }): void {
    this.relay.event({ name, data, credential: null } as unknown as MediaEvent)
  }

  /** An event of a test-only kind whose data JSON cannot serialise (a BigInt), carrying the planted contents. */
  emitUnserialisable(name = 'errs.test'): void {
    this.emit(name, { contents: PLANTED.content, size: 1n })
  }

  offer(offers: readonly Offer[]): void {
    let seq = 0
    for (const offer of offers) {
      if ('frame' in offer) {
        this.relay.preview({ job: 'j-preview', seq: seq++, mime: 'image/png', bytes: Buffer.from(offer.frame), credential: 'owner' })
        this.clock.advance(THROTTLE_GAP_MS)
        continue
      }
      for (let i = 0; i < offer.count; i++) this.emit(offer.name, { id: `${offer.name}-${i}` })
    }
  }

  /** Everything written since the page's first snapshot, as runs of names (preview frames by their bytes). */
  receivedAfterFirstSnapshot(): Received[] {
    const runs: Received[] = []
    for (const write of this.stream.written.slice(1)) {
      const name = write.event ?? 'comment'
      if (name === 'mgen.preview') {
        runs.push({ name, frame: Buffer.from((JSON.parse(write.data) as { data: string }).data, 'base64').toString() })
        continue
      }
      const last = runs.at(-1)
      if (last && last.name === name && 'count' in last) last.count++
      else runs.push({ name, count: 1 })
    }
    return runs
  }
}

/** Lets every write the relay has started finish. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
}
