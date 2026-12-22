// SB-19 (owner decided: fix): a subscriber that falls behind must still receive every media.added and media.deleted
// notice once (MGEN-C-057), because the gallery builds its open grid from them (MGGL-C-005). Today MediaRelay
// replaces a backlog past MAX_PENDING_EVENTS with one snapshot holding the status only, so the notices are lost. The
// relay is driven directly with a sink that holds every write until the test lets it go, which is what a throttled
// remote browser does to it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MediaCredential } from '../../domain/access'
import { MAX_PENDING_EVENTS, MediaRelay, type MediaSink } from '../../events/media-relay'
import { ManualClock } from '../../test/test-support/media-daemon'

const OWNER: MediaCredential = { kind: 'owner', grant: null, identity: 'owner' }

/** A sink whose writes wait until `open()`; it records each message written. */
class HeldSink implements MediaSink {
  readonly written: { event: string; data: string }[] = []
  private readonly gate: { release: (() => void) | null; promise: Promise<void> }

  constructor() {
    const gate: { release: (() => void) | null; promise: Promise<void> } = { release: null, promise: Promise.resolve() }
    gate.promise = new Promise<void>((resolve) => {
      gate.release = resolve
    })
    this.gate = gate
  }

  async writeSSE(message: { event: string; data: string }): Promise<void> {
    await this.gate.promise
    this.written.push(message)
  }

  open(): void {
    this.gate.release?.()
  }
}

test('SB-19 MGGL-C-005.2 a subscriber more than MAX_PENDING_EVENTS behind still receives every media.deleted notice exactly once', async () => {
  const sink = new HeldSink()
  const relay = new MediaRelay(sink, OWNER, new ManualClock(), async () => ({ status: 'ok' }))
  const started = relay.start()
  const ids = Array.from({ length: MAX_PENDING_EVENTS + 200 }, (_, n) => `media-${n}`)
  for (const id of ids) relay.event({ name: 'media.deleted', data: { id }, credential: null })

  sink.open()
  await started
  for (let settled = -1; settled !== sink.written.length; ) {
    settled = sink.written.length
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  relay.close()
  const delivered = sink.written.filter((m) => m.event === 'media.deleted').map((m) => (JSON.parse(m.data) as { id: string }).id)
  assert.equal(delivered.length, ids.length, `${ids.length} notices sent, ${delivered.length} delivered`)
  assert.deepEqual(delivered, ids, 'each once, in order')
})
