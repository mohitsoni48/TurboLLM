// A daemon restart for the media flows (checks.md, Harness: "Restarts use the daemon's real stop, and a hard kill for
// crash cases"): the running daemon is closed and a new one is booted on the same data directory, reading the same
// config.json, with the inert options of test-support/test-daemon.ts and the media boot seam of the plan. In-process,
// a hard kill cannot be had: close() stands in for it, and a test that needs a crash says so. The new daemon binds a
// new free loopback port, so its origin differs from the old one's. Telemetry stays off for the replacement too (the
// test daemon's own switch, TURBOLLM_TELEMETRY), whatever the stopped daemon restored.
import { join } from 'node:path'
import { bootDaemon, type BootOptions } from '../../../boot'
import { ConfigStore } from '../../../config/config'
import { TELEMETRY_ENV } from '../../../telemetry/disabled'
import { stopDaemonTicks } from '../../../util/daemon-ticks'
import { ContractClient } from './contract-client'
import { EventLog } from './event-log'
import type { MediaClock, MediaDaemon } from './media-daemon'

export interface MediaSeam {
  backends?: Record<string, unknown>
  clock?: MediaClock
  platform?: 'desktop' | 'android'
  /** media-generation/nsfw-blur's boot seam (`BootOptions.media.nsfw`). */
  nsfw?: { install?: string; runtime?: unknown }
}

const BIND_DEADLINE_MS = 10_000

/** Stops `daemon` and boots its replacement on the same data directory. */
export async function restartMediaDaemon(daemon: MediaDaemon, media: MediaSeam = {}): Promise<MediaDaemon> {
  await daemon.stop()
  return bootOnDataDir(daemon.dataDir, media)
}

/** Boots a daemon on an existing data directory (its config.json as the last run saved it). */
export async function bootOnDataDir(dataDir: string, media: MediaSeam = {}): Promise<MediaDaemon> {
  const telemetryBefore = process.env[TELEMETRY_ENV]
  process.env[TELEMETRY_ENV] = 'off'
  const store = ConfigStore.load(join(dataDir, 'config.json'))
  const options = {
    store,
    version: 'test',
    listenPort: 0,
    openBrowser: false,
    printToken: false,
    tunnel: false,
    autoLoad: false,
    checkAppUpdates: false,
    reconcileTailscale: false,
    media: { platform: 'desktop', ...media },
  } as BootOptions
  const booted = await bootDaemon(options)
  const origin = `http://127.0.0.1:${await boundPort(() => booted.deps.bindPort)}`
  const logs: EventLog[] = []
  return {
    ...booted,
    origin,
    dataDir,
    client: new ContractClient(origin),
    subscribe(headers = {}) {
      const log = EventLog.subscribe(origin, headers)
      logs.push(log)
      return log
    },
    async stop() {
      for (const log of logs) log.close()
      await booted.close()
      stopDaemonTicks()
      if (telemetryBefore === undefined) delete process.env[TELEMETRY_ENV]
      else process.env[TELEMETRY_ENV] = telemetryBefore
    },
  }
}

async function boundPort(port: () => number | undefined): Promise<number> {
  const started = Date.now()
  while (Date.now() - started < BIND_DEADLINE_MS) {
    const bound = port()
    if (bound) return bound
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error(`the restarted daemon did not bind within ${BIND_DEADLINE_MS} ms`)
}
