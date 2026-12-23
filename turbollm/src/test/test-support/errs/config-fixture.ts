// The config text fixture and the config load's failure injection of checks.md (Harness): a data folder whose
// `config.json` holds a chosen text at mode 0644 (or a saved config holding the planted link token and a known
// setting, beside a dead save's temp file holding the planted contents), the load through the file-system boundary
// of the plan (`ConfigStore.load(path, { files })`, ConfigFiles = chmod and remove) made to fail with a chosen code,
// and a daemon booted in this process on the loaded store. Every daemon here runs under the shared net capture, so a
// start on default settings (whose first run seeds an engine) reaches no host beyond loopback.
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { type BootedDaemon, bootDaemon } from '../../../boot'
import { ConfigStore } from '../../../config/config'
import type { LinkRecord } from '../../../link/types'
import { captureConnections } from '../../../media/test/test-support/jobs-capture'
import { holdTelemetryOff, INERT_BOOT_OPTIONS, markRunning, writeTestDataDir } from '../../../test-support/test-daemon'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import { stopDaemonTicks } from '../../../util/daemon-ticks'
import { PLANTED } from './warn-lines'

export const KNOWN_MACHINE_NAME = 'errs-known-machine'
const BIND_DEADLINE_MS = 10_000

/** The failure the boundary is made to raise: `{ chmod: 'EPERM' }` or `{ removeTemp: 'EACCES' }`. */
export type ConfigFsFailure = { chmod: string } | { removeTemp: string } | null

export interface ConfigFiles {
  chmod(path: string, mode: number): void
  remove(path: string): void
}

/** The real file operations, with the one named by `failure` failing with its code. */
export function failingConfigFiles(failure: ConfigFsFailure): ConfigFiles {
  return {
    chmod(path, mode) {
      if (failure && 'chmod' in failure) throw errnoError(failure.chmod, `chmod '${path}'`)
      chmodSync(path, mode)
    },
    remove(path) {
      if (failure && 'removeTemp' in failure) throw errnoError(failure.removeTemp, `unlink '${path}'`)
      rmSync(path, { force: true })
    },
  }
}

function errnoError(code: string, operation: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: operation not permitted, ${operation}`), { code })
}

/** A saved config at mode 0644 holding the planted link token and a known setting, and the temp file of a save whose
 *  process is gone, holding the planted contents. */
export function savedConfigWithDeadTemp(): { dataDir: string; configPath: string; tempPath: string } {
  const dataDir = writeTestDataDir((c) => {
    c.daemon.machineName = KNOWN_MACHINE_NAME
    c.links.push(plantedLink())
  })
  const configPath = join(dataDir, 'config.json')
  chmodSync(configPath, 0o644)
  const tempPath = join(dataDir, `config.json.${deadPid()}.tmp`)
  writeFileAtomicSync(tempPath, JSON.stringify({ hfToken: PLANTED.content }))
  return { dataDir, configPath, tempPath }
}

/** A data folder whose config.json holds exactly `text`, at mode 0644. */
export function configText(text: string): { dataDir: string; configPath: string } {
  const dataDir = tmpDir('tllm-errs-config-')
  const configPath = join(dataDir, 'config.json')
  writeFileAtomicSync(configPath, text, { mode: 0o644 })
  chmodSync(configPath, 0o644)
  return { dataDir, configPath }
}

/** The folder's `config.json.broken-<seconds>` backups, with their bytes and permission bits. */
export function brokenBackups(dataDir: string): { name: string; bytes: Buffer; mode: number }[] {
  return readdirSync(dataDir)
    .filter((name) => /^config\.json\.broken-\d+$/.test(name))
    .map((name) => ({ name, bytes: readFileSync(join(dataDir, name)), mode: statSync(join(dataDir, name)).mode & 0o777 }))
}

export function fileMode(path: string): number {
  return statSync(path).mode & 0o777
}

export function exists(path: string): boolean {
  return existsSync(path)
}

export interface StoreDaemon {
  daemon: BootedDaemon
  origin: string
  get(path: string): Promise<{ status: number; body: Record<string, unknown> }>
  stop(): Promise<void>
}

/** Boots an inert daemon in this process on `store` (the boot cli.ts makes after its load). */
export async function bootOnStore(store: ConfigStore): Promise<StoreDaemon> {
  const connections = captureConnections()
  const releaseTelemetry = holdTelemetryOff()
  const releaseDataDir = markRunning(store.dir())
  const release = () => {
    releaseDataDir()
    releaseTelemetry()
    connections.restore()
  }
  let daemon: BootedDaemon
  try {
    daemon = await bootDaemon({ store, ...INERT_BOOT_OPTIONS })
  } catch (error) {
    release()
    throw error
  }
  const origin = `http://127.0.0.1:${await boundPort(daemon)}`
  return {
    daemon,
    origin,
    async get(path) {
      const response = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(10_000) })
      return { status: response.status, body: (await response.json()) as Record<string, unknown> }
    },
    async stop() {
      try {
        await daemon.close()
        stopDaemonTicks()
      } finally {
        release()
      }
    },
  }
}

/** The settings a daemon started on an empty data folder serves: the defaults. */
export async function defaultSettings(): Promise<Record<string, unknown>> {
  const dataDir = tmpDir('tllm-errs-defaults-')
  const started = await bootOnStore(ConfigStore.load(join(dataDir, 'config.json')))
  try {
    return (await started.get('/api/v1/settings')).body
  } finally {
    await started.stop()
  }
}

async function boundPort(daemon: BootedDaemon): Promise<number> {
  for (let waited = 0; waited < BIND_DEADLINE_MS; waited += 10) {
    if (daemon.deps.bindPort) return daemon.deps.bindPort
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`the daemon did not bind within ${BIND_DEADLINE_MS} ms`)
}

function plantedLink(): LinkRecord {
  return {
    id: 'errs-link',
    name: 'errs-host',
    baseUrl: 'http://127.0.0.1:9',
    token: PLANTED.token,
    machineId: null,
    machineIdChanged: false,
    grantedCapabilities: [],
    linkApiVersion: null,
    status: 'unknown',
    lastSeenAt: null,
    lastError: null,
  }
}

/** A pid no process has now. */
function deadPid(): number {
  for (let pid = 99_000; pid > 1000; pid--) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return pid
    }
  }
  throw new Error('no free pid found')
}
