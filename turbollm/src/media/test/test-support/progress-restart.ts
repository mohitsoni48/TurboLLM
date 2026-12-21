// Restarts for the G2b tests (checks.md: "Restarts use the daemon's real stop, and a hard kill for crash cases").
//
// - rebootOnDataDir boots the real daemon (boot.ts bootDaemon) on an existing data directory, with the same inert
//   options as test-support/test-daemon.ts and the plan's media boot seam (`media: { backends, clock, platform }`).
// - A hard kill cannot happen inside the test's own process, so a crash is modelled by crashImageOf: a copy of the
//   data directory taken while the daemon runs, which is what a killed daemon leaves on disk (no shutdown work, the
//   SQLite WAL not checkpointed, partial files in place). Only the pid file and the start claim are left out: in a
//   real crash they name a dead process, while here they would name the test's own live one.
import { cpSync } from 'node:fs'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { basename, join } from 'node:path'
import { type BootOptions, bootDaemon } from '../../../boot'
import { ConfigStore } from '../../../config/config'
import { TELEMETRY_ENV } from '../../../telemetry/disabled'
import { tmpDir } from '../../../test-support/tmp'
import { stopDaemonTicks } from '../../../util/daemon-ticks'
import { ContractClient } from './contract-client'
import { EventLog } from './event-log'
import type { MediaClock } from './media-daemon'
import { onlyOnce } from './progress-jobs'

const NOT_IN_CRASH_IMAGE = new Set(['daemon.pid', 'daemon.lock'])

export interface MediaSeam {
  backends?: Record<string, unknown>
  clock?: MediaClock
  platform?: 'desktop' | 'android'
}

export interface RebootedDaemon {
  origin: string
  dataDir: string
  client: ContractClient
  subscribe(): EventLog
  stop(): Promise<void>
}

/** Copies a running daemon's data directory as a hard kill would leave it. */
export function crashImageOf(dataDir: string): string {
  const image = join(tmpDir('tllm-crash-'), 'data')
  cpSync(dataDir, image, { recursive: true, filter: (source) => !NOT_IN_CRASH_IMAGE.has(basename(source)) })
  return image
}

/** Starts the daemon again on `dataDir` (its config.json as the previous run left it). */
export async function rebootOnDataDir(dataDir: string, media: MediaSeam): Promise<RebootedDaemon> {
  const telemetryBefore = process.env[TELEMETRY_ENV]
  process.env[TELEMETRY_ENV] = 'off'
  const restoreTelemetry = () => {
    if (telemetryBefore === undefined) delete process.env[TELEMETRY_ENV]
    else process.env[TELEMETRY_ENV] = telemetryBefore
  }
  try {
    const daemon = await bootDaemon({
      store: ConfigStore.load(join(dataDir, 'config.json')),
      version: 'test',
      listenPort: 0,
      openBrowser: false,
      printToken: false,
      tunnel: false,
      autoLoad: false,
      checkAppUpdates: false,
      reconcileTailscale: false,
      media: { platform: 'desktop', ...media },
    } as BootOptions)
    const listener = daemon.listener()
    if (!listener.listening) await once(listener, 'listening')
    const origin = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`
    const logs: EventLog[] = []
    return {
      origin,
      dataDir,
      client: new ContractClient(origin),
      subscribe() {
        const log = EventLog.subscribe(origin)
        logs.push(log)
        return log
      },
      stop: onlyOnce(async () => {
        for (const log of logs) log.close()
        try {
          await daemon.close()
          stopDaemonTicks()
        } finally {
          restoreTelemetry()
        }
      }),
    }
  } catch (error) {
    restoreTelemetry()
    throw error
  }
}
