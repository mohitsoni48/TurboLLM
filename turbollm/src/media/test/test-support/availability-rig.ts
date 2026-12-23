// The daemon of the availability owner checks (CHEF-C-080 to CHEF-C-082, vector chef_availability_owner): a media
// daemon on the ComfyUI backend at the fault front of a comfy-stub that starts stopped, so "the engine starts" is
// `start()` and an old health answer can be held back (comfy-fault-front.ts). The media clock is manual, so the
// availability watch ticks only when the test advances it. One subscriber records the event channel; the counts below
// read it.
import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { ComfyFaultFront } from './comfy-fault-front'
import { ComfyStub } from './comfy-stub'
import type { EventLog, ReceivedEvent } from './event-log'
import { bootMediaDaemon, ManualClock, type MediaDaemon } from './media-daemon'

/** The workflows availability watch interval of the build (MGWF SF-33). */
export const WATCH_INTERVAL_MS = 5_000
/** Real time in which a publication that was going to happen has happened (a bound, not a wait for a result). */
export const QUIET_MS = 1_000

export interface AvailabilityRig {
  daemon: MediaDaemon
  stub: ComfyStub
  front: ComfyFaultFront
  clock: ManualClock
  /** Starts the engine (comfy-stub) on its address. */
  startEngine(): Promise<void>
  stopEngine(): Promise<void>
  /** `GET /api/v1/media-generation/status`'s availability. */
  statusRead(): Promise<string>
  /** `GET /api/v1/media-generation/availability`'s state. */
  availabilityRead(): Promise<string>
  /** Health requests the engine's address received so far. */
  healthRequests(): number
}

export async function availabilityRig(t: TestContext): Promise<AvailabilityRig> {
  const stub = new ComfyStub()
  const front = await new ComfyFaultFront(stub).start()
  const clock = new ManualClock(Date.now())
  const daemon = await bootMediaDaemon({ backend: 'comfyui', comfyui: { url: front.url }, clock })
  t.after(async () => {
    await front.stop()
    await daemon.stop()
    await stub.stop()
  })
  return {
    daemon,
    stub,
    front,
    clock,
    async startEngine() {
      await stub.start()
    },
    stopEngine: () => stub.stop(),
    async statusRead() {
      const answer = await daemon.client.generationStatus()
      return String((answer.body as { availability?: unknown }).availability)
    },
    async availabilityRead() {
      const answer = await daemon.client.availability()
      return String((answer.body as { state?: unknown }).state)
    },
    healthRequests: () => front.seen.filter((r) => r.path === '/system_stats').length,
  }
}

/** The `mgen.availability` events `log` received from index `from` on. */
export function availabilityEvents(log: EventLog, from = 0): ReceivedEvent[] {
  return log.events.slice(from).filter((e) => e.event === 'mgen.availability')
}

/** The states of those events, in order. */
export function availabilityStates(log: EventLog, from = 0): string[] {
  return availabilityEvents(log, from).map((e) => String(e.data.state))
}

/** Lets any publication already under way reach the subscriber. */
export function settle(): Promise<void> {
  return delay(QUIET_MS)
}
