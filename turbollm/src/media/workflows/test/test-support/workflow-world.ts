// One media host for the workflows checks: a real daemon booted in the test's process with the plan's manifest seam
// (`MediaBootOptions.workflowManifest`, a file path, plan section 6 "Boot and harness seams"), a ComfyUI install folder
// (comfy-install: `models/<folder kind>/` and the gate node's `custom_nodes/turbollm_gate`), and either comfy-stub
// serving its node definition listing, a stopped ComfyUI address, or the harness's test-backend. An app update is a
// reboot on the same data folder with another `fixtures/manifest-*.json`. The "shipped manifest run" of checks.md leaves
// the seam unset (`manifest: SHIPPED`), so the daemon reads the manifest bundled into the build.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Config, ConfigStore } from '../../../../config/config'
import { freePort } from '../../../../test-support/stand-in-engine'
import { tmpDir } from '../../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../../util/atomic-write'
import { ComfyStub } from '../../../test/test-support/comfy-stub'
import type { ContractClient } from '../../../test/test-support/contract-client'
import type { EventLog } from '../../../test/test-support/event-log'
import { bootWithSeam, type MediaDaemon } from '../../../test/test-support/media-boot-seam'
import type { MediaClock } from '../../../test/test-support/media-daemon'
import { fixtureManifest, type Graph, type Manifest, type ManifestModel, mgwfFixturePath, modelFiles, objectInfo } from './mgwf-spec'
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

  /** Writes a stand-in file of `bytes` bytes, for a model the generator does not write (the bundled manifest's
   *  checkpoint: comfy-stub lists files by name only). */
  placeStandIn(model: Pick<ManifestModel, 'name' | 'folder_kind'>, bytes = 1024): string {
    const path = this.pathOf(model)
    mkdirSync(dirname(path), { recursive: true })
    writeFileAtomicSync(path, Buffer.alloc(bytes))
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

/** `WorkflowWorldOptions.manifest` for the shipped manifest run: the seam left unset. */
export const SHIPPED = 'shipped'
const BUNDLED_MANIFEST = fileURLToPath(new URL('../../manifest/default-workflows.json', import.meta.url))

/** The SD 1.5 manifest the daemon bundled before the Z-Image, FLUX.2 klein and Wan defaults. The native size checks
 *  (MGWF-C-066) state their numbers against it, so they keep running on it through the manifest seam. */
export const SD15_MANIFEST = fileURLToPath(new URL('./manifest-sd15.json', import.meta.url))

/** Loader inputs and the folder kind each loads from, for the files a graph names but its manifest entry does not list
 *  (the bundled manifest lists no model files, SF-38, so its graphs' loader files stand for "every file it names"). */
const LOADER_FOLDERS: Record<string, [input: string, folderKind: string]> = {
  CheckpointLoaderSimple: ['ckpt_name', 'checkpoints'],
  UNETLoader: ['unet_name', 'diffusion_models'],
  VAELoader: ['vae_name', 'vae'],
  CLIPLoader: ['clip_name', 'text_encoders'],
  CLIPVisionLoader: ['clip_name', 'clip_vision'],
  LoraLoader: ['lora_name', 'loras'],
}

/** Every loader file the graphs of `manifest` name, once each. */
export function graphLoaderFiles(manifest: Manifest): Pick<ManifestModel, 'name' | 'folder_kind'>[] {
  const files = new Map<string, Pick<ManifestModel, 'name' | 'folder_kind'>>()
  for (const entry of manifest.defaults) {
    for (const node of Object.values(entry.graph as Graph)) {
      const loader = LOADER_FOLDERS[node.class_type]
      const name = loader && node.inputs[loader[0]]
      if (typeof name === 'string') files.set(`${loader[1]}/${name}`, { name, folder_kind: loader[1] })
    }
  }
  return [...files.values()]
}

export interface WorkflowWorldOptions {
  /** A `fixtures/` manifest name, an absolute path, or `SHIPPED` (seam unset); default `manifest-v1.json`. */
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
  daemon: MediaDaemon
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
  if (manifest === SHIPPED || manifest === SD15_MANIFEST) placeShippedModels(install, manifest, options.models ?? 'all')
  else placeModels(install, manifest, options.models ?? 'all')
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
  if (manifest === SHIPPED) return SHIPPED
  return manifest.startsWith('/') ? manifest : mgwfFixturePath(manifest)
}

/** The shipped manifest run's comfy-install: every loader file of the bundled graphs present (checks.md Harness). */
function placeShippedModels(install: ComfyInstall, manifest: string, which: 'all' | 'none' | readonly string[]): void {
  if (which === 'none') return
  const read = JSON.parse(readFileSync(manifest === SHIPPED ? BUNDLED_MANIFEST : manifest, 'utf8')) as Manifest
  for (const file of graphLoaderFiles(read)) if (which === 'all' || which.includes(file.name)) install.placeStandIn(file)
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
  const daemon = await bootWithSeam(dataDir, {
    media: {
      backends: options.backends,
      clock: options.clock,
      platform: 'desktop',
      workflowManifest: options.manifest === SHIPPED ? undefined : options.manifest,
    },
    boot: {},
  })
  let stopped = false
  const stop = async (stopStub: boolean) => {
    if (stopped) return
    stopped = true
    try {
      await daemon.stop()
    } finally {
      if (stopStub) await stub.stop()
    }
  }
  const client = daemon.client
  return {
    daemon,
    client,
    workflows: new WorkflowClient((method, path, body) => client.call(method, path, body)),
    stub,
    install,
    manifestPath: options.manifest === SHIPPED ? BUNDLED_MANIFEST : options.manifest,
    subscribe: (headers = {}) => daemon.subscribe(headers),
    async reboot(changes = {}) {
      await stop(false)
      const manifest = changes.manifest ? resolveManifest(changes.manifest) : options.manifest
      return boot({ ...options, ...changes, manifest }, { install, stub, dataDir, firstBoot: false })
    },
    stop: () => stop(true),
  }
}
