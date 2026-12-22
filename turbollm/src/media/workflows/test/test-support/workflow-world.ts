// One media host for the workflows checks: a real daemon booted in the test's process with the plan's manifest seam
// (`MediaBootOptions.workflowManifest`, a file path, plan section 6 "Boot and harness seams"), a ComfyUI install folder
// (comfy-install: `models/<folder kind>/` and the gate node's `custom_nodes/turbollm_gate`), and either comfy-stub
// serving its node definition listing, a stopped ComfyUI address, or the harness's test-backend. An app update is a
// reboot on the same data folder with another `fixtures/manifest-*.json`.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { type BootedDaemon, type BootOptions, bootDaemon } from '../../../../boot'
import { type Config, ConfigStore } from '../../../../config/config'
import { TELEMETRY_ENV } from '../../../../telemetry/disabled'
import { freePort } from '../../../../test-support/stand-in-engine'
import { tmpDir } from '../../../../test-support/tmp'
import { stopDaemonTicks } from '../../../../util/daemon-ticks'
import { ComfyStub } from '../../../test/test-support/comfy-stub'
import { ContractClient } from '../../../test/test-support/contract-client'
import { EventLog } from '../../../test/test-support/event-log'
import type { MediaClock } from '../../../test/test-support/media-daemon'
import { fixtureManifest, type Manifest, type ManifestModel, mgwfFixturePath, modelFiles, objectInfo } from './mgwf-spec'
import { WorkflowClient } from './workflow-client'

/** ComfyUI's install folder on this computer, as the gate node install leaves it. */
export class ComfyInstall {
  readonly dir: string

  constructor(dir = join(tmpDir('tllm-mgwf-comfy-'), 'ComfyUI')) {
    this.dir = dir
    mkdirSync(join(dir, 'custom_nodes', 'turbollm_gate'), { recursive: true })
    mkdirSync(join(dir, 'models'), { recursive: true })
  }

  /** The gate node's folder, which Settings > ComfyUI stores as `comfyui.gatePath`. */
  get gatePath(): string {
    return join(this.dir, 'custom_nodes', 'turbollm_gate')
  }

  get modelsDir(): string {
    return join(this.dir, 'models')
  }

  pathOf(model: Pick<ManifestModel, 'name' | 'folder_kind'>): string {
    return join(this.dir, 'models', model.folder_kind, model.name)
  }

  /** Copies a model file (its good content, or a variant) into its folder kind, as a user copying it by hand. */
  place(model: Pick<ManifestModel, 'name' | 'folder_kind'>, variant: '' | '.v2' | '.bad' = ''): string {
    const path = this.pathOf(model)
    mkdirSync(dirname(path), { recursive: true })
    copyFileSync(join(modelFiles(), `${model.name}${variant}`), path)
    return path
  }

  remove(model: Pick<ManifestModel, 'name' | 'folder_kind'>): void {
    rmSync(this.pathOf(model), { force: true })
  }

  has(model: Pick<ManifestModel, 'name' | 'folder_kind'>): boolean {
    return existsSync(this.pathOf(model))
  }

  /** Size and modification time of a file in the install, or null when absent. */
  fileFacts(model: Pick<ManifestModel, 'name' | 'folder_kind'>): { bytes: number; mtimeMs: number } | null {
    const path = this.pathOf(model)
    if (!existsSync(path)) return null
    const stat = statSync(path)
    return { bytes: stat.size, mtimeMs: stat.mtimeMs }
  }
}

/** Every model file of a manifest, once each (a file shared by two defaults is listed once). */
export function manifestModels(manifest: Manifest): ManifestModel[] {
  const byName = new Map<string, ManifestModel>()
  for (const entry of manifest.defaults) for (const model of entry.models) byName.set(model.name, model)
  return [...byName.values()]
}

/** A model of a manifest by file name. */
export function modelNamed(name: string, manifest = fixtureManifest('manifest-v2-new-model.json')): ManifestModel {
  const found = manifestModels(manifest).find((m) => m.name === name)
  if (!found) throw new Error(`no model ${name} in the manifest`)
  return found
}

export type ComfyState = 'running' | 'stopped'

export interface WorkflowWorldOptions {
  /** A `fixtures/` manifest name or an absolute path; default `manifest-v1.json`. */
  manifest?: string
  /** ComfyUI answering with its listing, or a local address where nothing listens. Ignored with `backends`. */
  comfy?: ComfyState
  /** Model files of the manifest present in the install before boot: all, none, or these names. Default all. */
  models?: 'all' | 'none' | readonly string[]
  /** How TurboLLM knows the install: the gate node path (default), the working folder of Settings > ComfyUI, or not. */
  install?: 'gate' | 'working_folder' | 'none'
  /** The ComfyUI address to store instead of comfy-stub's own (a LAN or remote form routed to the stub). */
  comfyAddress?: (stubUrl: string) => string
  /** The harness's test-backend (no node listing) in place of ComfyUI. */
  backends?: Record<string, unknown>
  clock?: MediaClock
  configure?: (c: Config) => void
}

export interface WorkflowWorld {
  daemon: BootedDaemon & { origin: string; dataDir: string }
  client: ContractClient
  workflows: WorkflowClient
  /** comfy-stub (also when stopped: `stub.start(port)` brings it back on the same address). */
  stub: ComfyStub
  install: ComfyInstall
  manifestPath: string
  subscribe(headers?: Record<string, string>): EventLog
  /** Stops this daemon and boots it again on the same data folder, with another manifest when given. */
  reboot(changes?: Partial<WorkflowWorldOptions>): Promise<WorkflowWorld>
  stop(): Promise<void>
}

/** Boots a fresh media host. Call `world.stop()` in teardown (`t.after`). */
export async function bootWorkflowWorld(options: WorkflowWorldOptions = {}): Promise<WorkflowWorld> {
  const install = new ComfyInstall()
  const stub = new ComfyStub().serveListing(objectInfo(), install.dir)
  const manifest = resolveManifest(options.manifest)
  placeModels(install, manifest, options.models ?? 'all')
  if ((options.comfy ?? 'running') === 'running' && !options.backends) await stub.start()
  else stub.port = await freePort()
  const dataDir = tmpDir('tllm-mgwf-data-')
  const modelDir = join(dataDir, 'models')
  mkdirSync(modelDir)
  ConfigStore.load(join(dataDir, 'config.json')).update((c) => {
    c.defaultEngineSeeded = true
    c.modelDirs = [modelDir]
    c.daemon.openBrowserOnStart = false
  })
  return boot({ ...options, manifest }, { install, stub, dataDir, firstBoot: true })
}

function resolveManifest(manifest = 'manifest-v1.json'): string {
  return manifest.startsWith('/') ? manifest : mgwfFixturePath(manifest)
}

function placeModels(install: ComfyInstall, manifestPath: string, which: 'all' | 'none' | readonly string[]): void {
  if (which === 'none') return
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest
  for (const model of manifestModels(manifest)) if (which === 'all' || which.includes(model.name)) install.place(model)
}

interface WorldParts {
  install: ComfyInstall
  stub: ComfyStub
  dataDir: string
  firstBoot: boolean
}

async function boot(options: WorkflowWorldOptions & { manifest: string }, parts: WorldParts): Promise<WorkflowWorld> {
  const { install, stub, dataDir } = parts
  const store = ConfigStore.load(join(dataDir, 'config.json'))
  if (parts.firstBoot) {
    store.update((c) => {
      const config = c as unknown as Record<string, Record<string, unknown>>
      const backend = options.backends ? Object.keys(options.backends)[0] : 'comfyui'
      config.mediaGeneration = { ...config.mediaGeneration, backend, sharesGpu: false, linkId: null }
      const knownBy = options.install ?? 'gate'
      config.comfyui = {
        ...config.comfyui,
        url: options.comfyAddress ? options.comfyAddress(stub.url) : stub.url,
        gatePath: knownBy === 'gate' ? install.gatePath : '',
        workingFolder: knownBy === 'working_folder' ? install.dir : '',
        startCommand: '',
      }
      options.configure?.(c)
    })
  }
  const telemetryBefore = process.env[TELEMETRY_ENV]
  process.env[TELEMETRY_ENV] = 'off'
  const media = { backends: options.backends, clock: options.clock, platform: 'desktop' as const, workflowManifest: options.manifest }
  const daemon = await bootDaemon({
    store,
    version: 'test',
    listenPort: 0,
    openBrowser: false,
    printToken: false,
    tunnel: false,
    autoLoad: false,
    checkAppUpdates: false,
    reconcileTailscale: false,
    media,
  } as BootOptions)
  const listener = daemon.listener()
  if (!listener.listening) await once(listener, 'listening')
  const origin = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`
  const client = new ContractClient(origin)
  const logs: EventLog[] = []
  let stopped = false
  const stop = async (stopStub: boolean) => {
    if (stopped) return
    stopped = true
    for (const log of logs) log.close()
    try {
      await daemon.close()
      stopDaemonTicks()
    } finally {
      if (telemetryBefore === undefined) delete process.env[TELEMETRY_ENV]
      else process.env[TELEMETRY_ENV] = telemetryBefore
      if (stopStub) await stub.stop()
    }
  }
  return {
    daemon: Object.assign(daemon, { origin, dataDir }),
    client,
    workflows: new WorkflowClient((method, path, body) => client.call(method, path, body)),
    stub,
    install,
    manifestPath: options.manifest,
    subscribe(headers = {}) {
      const log = EventLog.subscribe(origin, headers)
      logs.push(log)
      return log
    },
    async reboot(changes = {}) {
      await stop(false)
      const manifest = changes.manifest ? resolveManifest(changes.manifest) : options.manifest
      return boot({ ...options, ...changes, manifest }, { install, stub, dataDir, firstBoot: false })
    },
    stop: () => stop(true),
  }
}
