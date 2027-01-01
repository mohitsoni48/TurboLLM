// media-generation/workflows' approved text and values for the web tests: common.md's `string:mgwf.*` table, the test
// IDs of validation/test-ids.json, the Values table, and the capabilities read of the four test-manifest defaults
// (fixtures/manifest-v1.json with SF-34: ranges, defaults and presets from the Values table), in the shape of the
// plan's contract types (docs/dexter/media-generation-workflows-web-typescript-plan.md, section 5).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SPEC_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'specs', 'media-generation', 'workflows')
export const MGWF_FIXTURES = join(SPEC_DIR, 'validation', 'fixtures')

/** The English text of every `string:mgwf.*` key, keyed without the `string:` prefix. */
export const MGWF_STRINGS: Readonly<Record<string, string>> = (() => {
  const strings: Record<string, string> = {}
  for (const match of readFileSync(join(SPEC_DIR, 'common.md'), 'utf8').matchAll(/^\| `string:(mgwf\.[a-z_.]+)` \| (.+) \|$/gm)) {
    strings[match[1]] = match[2]
  }
  return strings
})()

export const MGWF_TEST_IDS: ReadonlySet<string> = new Set(
  (JSON.parse(readFileSync(join(SPEC_DIR, 'validation', 'test-ids.json'), 'utf8')) as { ids: string[] }).ids,
)

/** The spec text of `key` with its placeholders filled; fails on an unknown key or a missing value. */
export function mgwfText(key: string, values: Record<string, string | number> = {}): string {
  const template = MGWF_STRINGS[key]
  if (template === undefined) throw new Error(`common.md has no string ${key}`)
  return template.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
    const value = values[name]
    if (value === undefined) throw new Error(`no value for {${name}} of ${key}`)
    return String(value)
  })
}

/** `mgwfText` as a pattern whose placeholders match any text (for lines filled with locale output). */
export function mgwfPattern(key: string): RegExp {
  const template = MGWF_STRINGS[key]
  if (template === undefined) throw new Error(`common.md has no string ${key}`)
  const parts = template.split(/\{[a-z_]+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(parts.join('.+'))
}

/** A committed fixture's text (`graphs/t2i-basic.json`). */
export function mgwfFixtureText(name: string): string {
  return readFileSync(join(MGWF_FIXTURES, name), 'utf8')
}

export type Mode = 'text_to_image' | 'text_to_video' | 'image_to_image' | 'image_to_video'
export const MODES: readonly Mode[] = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video']
export type Field = 'prompt' | 'negative_prompt' | 'input_image' | 'width' | 'height' | 'length' | 'seed' | 'steps'
export const FIELDS: readonly Field[] = ['prompt', 'negative_prompt', 'input_image', 'width', 'height', 'length', 'seed', 'steps']
export type ReadinessState = 'ready' | 'models_missing' | 'nodes_missing' | 'invalid' | 'not_checked'

export interface Readiness {
  state: ReadinessState
  missingModels: { name: string; folderKind: string }[]
  missingNodes: string[]
  reason: string | null
}

export type FieldCapability = { supported: false } | { supported: true; min?: number; max?: number; default?: number | null; multiple?: number }

export interface WorkflowCapability {
  id: string
  kind: 'default' | 'imported'
  name: string
  version: number
  readiness: Readiness
  fields: Record<Field, FieldCapability>
  presets: { name: 'square' | 'portrait' | 'landscape'; width: number; height: number; default: boolean }[] | null
  frames: { fps: number; rule: { multiple: number; offset: number } } | null
  waiting: { version: number; readiness: Readiness } | null
}

export interface ModeModels {
  /** `download` when TurboLLM can place the files, `manual` with its reason otherwise, null when nothing is missing. */
  route: 'download' | 'manual' | null
  manualReason: 'remote' | 'imported' | null
  manualFiles: { name: string; folderKind: string; source: string }[]
  /** The mode's set while it downloads, else null. */
  download: DownloadSet | null
  /** Whether TurboLLM downloaded files for this mode that can be removed. */
  removable: boolean
}

export interface DownloadSet {
  state: 'downloading' | 'paused' | 'failed' | 'done'
  received: number
  total: number
  percent: number
  files: DownloadFile[]
}

export interface DownloadFile {
  downloadId: string
  name: string
  folderKind: string
  state: 'queued' | 'downloading' | 'paused' | 'failed' | 'verified'
  received: number
  total: number
  bytesPerSec: number
  failure: 'network' | 'checksum' | 'insufficient_disk' | 'source_changed' | 'other' | null
}

export interface ModeCapabilities {
  active: string
  workflows: WorkflowCapability[]
  models: ModeModels
}

export interface WorkflowCapabilities {
  host: string | null
  modes: Record<Mode, ModeCapabilities>
}

export const READY: Readiness = { state: 'ready', missingModels: [], missingNodes: [], reason: null }
export const NOT_CHECKED: Readiness = { state: 'not_checked', missingModels: [], missingNodes: [], reason: null }

export function modelsMissing(...models: [name: string, folderKind: string][]): Readiness {
  return { state: 'models_missing', missingModels: models.map(([name, folderKind]) => ({ name, folderKind })), missingNodes: [], reason: null }
}

const MODE_NAMES: Record<Mode, string> = {
  text_to_image: 'TurboLLM text to image',
  text_to_video: 'TurboLLM text to video',
  image_to_image: 'TurboLLM image to image',
  image_to_video: 'TurboLLM image to video',
}

/** The model files of each manifest-v1 default, with folder kind, bytes and licence. */
export const DEFAULT_MODELS: Record<Mode, { name: string; folderKind: string; bytes: number; licence: string }[]> = {
  text_to_image: [{ name: 'mgwf_base_xl.safetensors', folderKind: 'checkpoints', bytes: 3_145_728, licence: 'Apache-2.0' }],
  text_to_video: [
    { name: 'mgwf_t2v_1b.safetensors', folderKind: 'diffusion_models', bytes: 4_194_304, licence: 'Apache-2.0' },
    { name: 'mgwf_umt5_text.safetensors', folderKind: 'text_encoders', bytes: 2_097_152, licence: 'Apache-2.0' },
    { name: 'mgwf_video_vae.safetensors', folderKind: 'vae', bytes: 1_048_576, licence: 'Apache-2.0' },
  ],
  image_to_image: [{ name: 'mgwf_edit_xl.safetensors', folderKind: 'checkpoints', bytes: 3_145_728, licence: 'Apache-2.0' }],
  image_to_video: [
    { name: 'mgwf_i2v_14b.safetensors', folderKind: 'diffusion_models', bytes: 5_242_880, licence: 'Apache-2.0' },
    { name: 'mgwf_umt5_text.safetensors', folderKind: 'text_encoders', bytes: 2_097_152, licence: 'Apache-2.0' },
    { name: 'mgwf_video_vae.safetensors', folderKind: 'vae', bytes: 1_048_576, licence: 'Apache-2.0' },
    { name: 'mgwf_clip_vision.safetensors', folderKind: 'clip_vision', bytes: 1_048_576, licence: 'MIT' },
  ],
}

const unsupported = { supported: false } as const

/** The capability of one manifest-v1 default (SF-34: ranges, defaults and presets from the Values table). */
export function defaultWorkflow(mode: Mode, readiness: Readiness = READY, version = 1): WorkflowCapability {
  const video = mode === 'text_to_video' || mode === 'image_to_video'
  const takesImage = mode === 'image_to_image' || mode === 'image_to_video'
  const side = video ? { min: 256, max: 1280 } : { min: 256, max: 2048 }
  const presets = video
    ? [
        { name: 'square' as const, width: 640, height: 640, default: false },
        { name: 'portrait' as const, width: 480, height: 832, default: false },
        { name: 'landscape' as const, width: 832, height: 480, default: true },
      ]
    : [
        { name: 'square' as const, width: 1024, height: 1024, default: true },
        { name: 'portrait' as const, width: 832, height: 1216, default: false },
        { name: 'landscape' as const, width: 1216, height: 832, default: false },
      ]
  const sized = mode !== 'image_to_image'
  const defaultPreset = presets.find((p) => p.default) as { width: number; height: number }
  return {
    id: `default.${mode}`,
    kind: 'default',
    name: MODE_NAMES[mode],
    version,
    readiness,
    fields: {
      prompt: { supported: true },
      negative_prompt: { supported: true },
      input_image: takesImage ? { supported: true } : unsupported,
      width: sized ? { supported: true, ...side, default: defaultPreset.width, multiple: 16 } : unsupported,
      height: sized ? { supported: true, ...side, default: defaultPreset.height, multiple: 16 } : unsupported,
      length: video ? { supported: true, min: 1, max: 5, default: 3 } : unsupported,
      seed: { supported: true, min: 0, max: 4_294_967_295, default: null },
      steps: { supported: true, min: 1, max: 150, default: video ? 20 : 25 },
    },
    presets: sized ? presets : null,
    frames: video ? { fps: 16, rule: { multiple: 4, offset: 1 } } : null,
    waiting: null,
  }
}

/** An imported workflow of `mode` (t2i-basic's mapping unless `fields` says otherwise). */
export function importedWorkflow(mode: Mode, id: string, name: string, overrides: Partial<WorkflowCapability> = {}): WorkflowCapability {
  return { ...defaultWorkflow(mode), id, kind: 'imported', name, ...overrides }
}

/** The read of a fresh install on manifest-v1: four defaults active, each with `readiness`. */
export function freshCapabilities(readiness: Partial<Record<Mode, Readiness>> = {}, models: Partial<Record<Mode, Partial<ModeModels>>> = {}): WorkflowCapabilities {
  const modes = {} as Record<Mode, ModeCapabilities>
  for (const mode of MODES) {
    const state = readiness[mode] ?? READY
    modes[mode] = {
      active: `default.${mode}`,
      workflows: [defaultWorkflow(mode, state)],
      models: {
        route: state.state === 'models_missing' ? 'download' : null,
        manualReason: null,
        manualFiles: [],
        download: null,
        removable: false,
        ...models[mode],
      },
    }
  }
  return { host: null, modes }
}
