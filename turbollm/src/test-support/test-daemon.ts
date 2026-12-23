// A real daemon booted in the test's own process (boot.ts bootDaemon), but inert: a temp data dir, a free loopback
// port, no telemetry, no engine (the first-run engine seed is marked done), no model dir of the user's (a temp one
// is configured), no auto-load, no npm update check and no Tailscale reconcile. It never touches ~/.turbollm, never
// binds a fixed port and reaches nothing beyond loopback.
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { bootDaemon, type BootedDaemon, type BootOptions } from '../boot'
import { ConfigStore, type Config } from '../config/config'
import { TELEMETRY_ENV } from '../telemetry/disabled'
import { stopDaemonTicks } from '../util/daemon-ticks'
import { tmpDir } from './tmp'

export interface TestDaemon extends BootedDaemon {
  /** `http://127.0.0.1:<bound port>`. */
  origin: string
  dataDir: string
  /** close(), then stops the daemon's ticks (the restart keeper's job in a real daemon). */
  stop(): Promise<void>
}

/** The telemetry env var as it was before the first running test daemon set it, and how many are running. */
let telemetryBefore: { value: string | undefined; running: number } | null = null

/** Forces telemetry off while a test daemon runs (the `--no-telemetry` mechanism itself, ADR-299: the flag is this env
 *  var, not a second code path). The returned release puts the env var back once the last running daemon has
 *  released; a second call of the same release does nothing, so stopping one daemon twice never ends another's hold
 *  (test-support TSUP-SB-3). */
export function holdTelemetryOff(): () => void {
  telemetryBefore ??= { value: process.env[TELEMETRY_ENV], running: 0 }
  telemetryBefore.running++
  process.env[TELEMETRY_ENV] = 'off'
  let released = false
  return () => {
    if (released) return
    released = true
    restoreTelemetryEnv()
  }
}

/** The data folders of the test daemons running in this process, each with how many run on it. */
const runningOn = new Map<string, number>()

/** Records a test daemon running on `dataDir` until the returned release (idempotent) is called. */
export function markRunning(dataDir: string): () => void {
  const key = resolve(dataDir)
  runningOn.set(key, (runningOn.get(key) ?? 0) + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    const left = (runningOn.get(key) ?? 1) - 1
    if (left > 0) runningOn.set(key, left)
    else runningOn.delete(key)
  }
}

/** Whether a test daemon of this process runs on `dataDir` (an in-process daemon leaves its daemon.pid behind when it
 *  stops, so the pid file cannot tell: REFACTOR-PROPOSALS TSUP-RP-17). */
export function isRunningOn(dataDir: string): boolean {
  return runningOn.has(resolve(dataDir))
}

/** A temp data dir whose config is the inert test daemon's, edited by `configure` before any boot reads it. */
export function writeTestDataDir(configure: (c: Config) => void = () => {}): string {
  const dataDir = tmpDir('tllm-boot-')
  const modelDir = join(dataDir, 'models')
  mkdirSync(modelDir)
  ConfigStore.load(join(dataDir, 'config.json')).update((c) => {
    c.defaultEngineSeeded = true
    c.modelDirs = [modelDir]
    c.daemon.openBrowserOnStart = false
    configure(c)
  })
  return dataDir
}

/** The boot options that keep a test daemon inert. */
export const INERT_BOOT_OPTIONS = {
  version: 'test',
  listenPort: 0,
  openBrowser: false,
  printToken: false,
  tunnel: false,
  autoLoad: false,
  checkAppUpdates: false,
  reconcileTailscale: false,
} as const satisfies Partial<BootOptions>

/** Boots a test daemon; `configure` edits its config before the boot reads it, `options` turns one of the inert
 *  defaults back on (such as auto-load). */
export async function bootTestDaemon(configure: (c: Config) => void = () => {}, options: Partial<BootOptions> = {}): Promise<TestDaemon> {
  const releaseTelemetry = holdTelemetryOff()
  const dataDir = writeTestDataDir(configure)
  const releaseDataDir = markRunning(dataDir)
  const store = ConfigStore.load(join(dataDir, 'config.json'))
  const daemon = await bootDaemon({ store, ...INERT_BOOT_OPTIONS, ...options }).catch((error: unknown) => {
    releaseDataDir()
    releaseTelemetry()
    throw error
  })
  const port = await boundPort(daemon)
  return {
    ...daemon,
    origin: `http://127.0.0.1:${port}`,
    dataDir,
    async stop() {
      await daemon.close()
      stopDaemonTicks()
      releaseDataDir()
      releaseTelemetry()
    },
  }
}

/** Puts the telemetry env var back once the last running test daemon has stopped. */
function restoreTelemetryEnv(): void {
  if (!telemetryBefore || --telemetryBefore.running > 0) return
  if (telemetryBefore.value === undefined) delete process.env[TELEMETRY_ENV]
  else process.env[TELEMETRY_ENV] = telemetryBefore.value
  telemetryBefore = null
}

/** The port the listener bound, once its listen callback has run. */
async function boundPort(daemon: BootedDaemon): Promise<number> {
  for (let waited = 0; waited < 10_000; waited += 10) {
    if (daemon.deps.bindPort) return daemon.deps.bindPort
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('the test daemon did not bind within 10 s')
}
