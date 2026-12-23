// The one boot seam of every media test daemon (test-support TSUP-C-020, TSUP-C-021; seam plan section 4.2). A seam is
// the media boot options (backends, clock, platform, workflow manifest, gallery, nsfw) plus every other daemon boot
// option a test sets (gateway, autoLoad, ...). One builder turns a seam into the real `bootDaemon` options, and the
// booted daemon remembers its seam, so a restart that passes no seam boots with the very seams of the first boot.
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { type BootOptions, bootDaemon } from '../../../boot'
import { ConfigStore } from '../../../config/config'
import { holdTelemetryOff, INERT_BOOT_OPTIONS, markRunning, type TestDaemon } from '../../../test-support/test-daemon'
import { stopDaemonTicks } from '../../../util/daemon-ticks'
import type { MediaBootOptions as DaemonMediaSeam } from '../../media-boot'
import { ContractClient } from './contract-client'
import { untilDeadline } from './deadline'
import { EventLog } from './event-log'
import { JudgingHold } from './judging-hold'

/** The media seam: backends, clock, platform, workflowManifest, comfyDeadlines, random, gallery, nsfw. */
export type MediaSeam = DaemonMediaSeam
/** Every other daemon boot option a test may set (gateway, autoLoad, ...). Leaving out `media` makes a media key
 *  placed here an excess-property error. */
export type OtherBootOptions = Omit<Partial<BootOptions>, 'media' | 'store' | 'version'>

export interface BootSeam {
  media: MediaSeam
  boot: OtherBootOptions
}

/** A change to a seam: the media keys given replace the first boot's, as do the other boot options given. */
export interface SeamChange {
  media?: Partial<MediaSeam>
  boot?: OtherBootOptions
}

/** A media test daemon, booted from a seam it remembers. */
export interface MediaDaemon extends TestDaemon {
  readonly seam: BootSeam
  client: ContractClient
  subscribe(headers?: Record<string, string>): EventLog
  /** Runs `hook` when the daemon stops, before it closes (a patch of the daemon put back once, at teardown). */
  atStop(hook: () => void | Promise<void>): void
}

const BIND_DEADLINE_MS = 10_000
const BOOT_SCAN_DEADLINE_MS = 10_000

/** The one builder: the inert test options, then `seam.boot`, then `seam.media`. */
export function daemonBootOptions(store: ConfigStore, seam: BootSeam): BootOptions {
  return { store, ...INERT_BOOT_OPTIONS, ...seam.boot, media: seam.media }
}

/** `first` with `change` laid over it; with no change, every seam of the first boot. */
export function mergeSeams(first: BootSeam, change: SeamChange = {}): BootSeam {
  return { media: { ...first.media, ...change.media }, boot: { ...first.boot, ...change.boot } }
}

/** Boots on `dataDir`'s config, waits for the bind, and answers a daemon that remembers `seam`. Telemetry stays off,
 *  and the folder counts as in use, until its stop. */
export function bootWithSeam(dataDir: string, seam: BootSeam): Promise<MediaDaemon> {
  return boot(dataDir, seam, JudgingHold.none())
}

/** `bootWithSeam` on a folder a daemon has run on, whose pending items the boot judges in the background: that judging
 *  waits until the caller's first event subscription has opened, so the caller sees every `media.verdict` it sends. */
export function bootOnUsedFolder(dataDir: string, seam: BootSeam): Promise<MediaDaemon> {
  return boot(dataDir, seam, JudgingHold.untilSubscribed())
}

async function boot(dataDir: string, seam: BootSeam, hold: JudgingHold): Promise<MediaDaemon> {
  const releaseTelemetry = holdTelemetryOff()
  const releaseDataDir = markRunning(dataDir)
  const release = () => {
    hold.releaseNow()
    releaseDataDir()
    releaseTelemetry()
  }
  try {
    const booted = await bootDaemon(daemonBootOptions(ConfigStore.load(join(dataDir, 'config.json')), hold.over(seam)))
    const origin = `http://127.0.0.1:${await boundPort(booted.listener())}`
    return mediaDaemon({ ...booted, origin, dataDir }, seam, hold, release)
  } catch (error) {
    release()
    throw error
  }
}

/** `booted` with its seam remembered and a stop that runs once; its first subscription releases `hold`, and `release`
 *  gives back what the boot held. */
function mediaDaemon(booted: Omit<TestDaemon, 'stop'>, seam: BootSeam, hold: JudgingHold, release: () => void): MediaDaemon {
  const logs: EventLog[] = []
  const stopHooks: (() => void | Promise<void>)[] = []
  let stopping: Promise<void> | null = null
  const stopOnce = async () => {
    for (const log of logs) log.close()
    try {
      for (const hook of stopHooks) await hook()
      await booted.close()
      stopDaemonTicks()
    } finally {
      release()
    }
  }
  return {
    ...booted,
    seam,
    client: new ContractClient(booted.origin),
    subscribe(headers = {}) {
      const log = EventLog.subscribe(booted.origin, headers)
      hold.releaseWhen(log.opened)
      logs.push(log)
      return log
    },
    atStop(hook) {
      stopHooks.push(hook)
    },
    stop() {
      stopping ??= stopOnce()
      return stopping
    },
  }
}

/** Resolves once `daemon`'s boot model scan has written its cache, so a test that snapshots the data folder right
 *  after the boot sees no file the scan writes later. A rescan resolves only after a pass that started no earlier than
 *  the call has finished (Scanner.rescan, C2), which covers the boot pass. */
export async function untilBootScanSettled(daemon: Pick<TestDaemon, 'deps'>): Promise<void> {
  const scan = daemon.deps.scanner.rescan()
  await untilDeadline(scan, 'media test daemon', () => 'the boot model scan did not finish', BOOT_SCAN_DEADLINE_MS)
}

async function boundPort(listener: ReturnType<TestDaemon['listener']>): Promise<number> {
  if (!listener.listening) {
    await untilDeadline(once(listener, 'listening'), 'media test daemon', () => 'the listener did not bind', BIND_DEADLINE_MS)
  }
  return (listener.address() as AddressInfo).port
}
