// The approved validation of media-generation/workflows (specs/media-generation/workflows/validation/): vector files,
// committed fixtures, the Strings and Values tables of common.md, and the test names that carry the criterion IDs a
// report maps back to. The large import files and the model files are written at test time by the fixture generator
// (checks.md, Harness: "written at test time by --large <dir> and --models <dir> and never committed").
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpDir } from '../../../../test-support/tmp'

const REPO = fileURLToPath(new URL('../../../../../../', import.meta.url))
export const VALIDATION = join(REPO, 'specs/media-generation/workflows/validation')
const COMMON = join(REPO, 'specs/media-generation/workflows/common.md')
const FIXTURE_GENERATOR = join(REPO, 'tools/reference/mgwf_fixtures.py')

export type Mode = 'text_to_image' | 'text_to_video' | 'image_to_image' | 'image_to_video'
export const MODES: readonly Mode[] = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video']
export const VIDEO_MODES: readonly Mode[] = ['text_to_video', 'image_to_video']
export type WorkflowField = 'prompt' | 'negative_prompt' | 'input_image' | 'width' | 'height' | 'length' | 'seed' | 'steps'
export const FIELDS: readonly WorkflowField[] = ['prompt', 'negative_prompt', 'input_image', 'width', 'height', 'length', 'seed', 'steps']

/** A mapping as the record and the vectors hold it: field to `[nodeId, inputName]` targets. */
export type Mapping = Partial<Record<WorkflowField, [string, string][]>>

export interface VectorCase<I = Record<string, unknown>, E = Record<string, unknown>> {
  id: string
  note: string
  input: I
  expect: E
}

export interface VectorFile<I = Record<string, unknown>, E = Record<string, unknown>> {
  function: string
  description: string
  cases: VectorCase<I, E>[]
}

/** One `mgwf_*` vector file by its function name. */
export function loadMgwfVectors<I = Record<string, unknown>, E = Record<string, unknown>>(name: string): VectorFile<I, E> {
  return JSON.parse(readFileSync(join(VALIDATION, 'vectors', `${name}.json`), 'utf8')) as VectorFile<I, E>
}

/** Absolute path of a committed fixture (`manifest-v1.json`, `graphs/t2i-basic.json`, `object-info.json`). */
export function mgwfFixturePath(name: string): string {
  return join(VALIDATION, 'fixtures', name)
}

export function mgwfFixtureBytes(name: string): Buffer {
  return readFileSync(mgwfFixturePath(name))
}

export type Graph = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: string } }>

/** A committed API-format graph by file name (`t2i-basic.json`). */
export function fixtureGraph(name: string): Graph {
  return JSON.parse(mgwfFixtureBytes(`graphs/${name}`).toString('utf8')) as Graph
}

/** The committed node definition listing in ComfyUI's `/object_info` format. */
export function objectInfo(): Record<string, { input: { required?: Record<string, unknown[]>; optional?: Record<string, unknown[]> }; output: string[]; output_node: boolean }> {
  return JSON.parse(mgwfFixtureBytes('object-info.json').toString('utf8'))
}

export interface ManifestModel {
  name: string
  folder_kind: string
  bytes: number
  sha256: string
  address: string
  licence: string
}

export interface ManifestEntry {
  id: string
  version: number
  name: string
  graph: Graph
  mapping: Mapping
  models: ManifestModel[]
  /** The native width and height of the entry's model (MGWF-C-066.1, MGWF-C-102). */
  native?: { width: number; height: number } | null
  presets?: { name: string; width: number; height: number; default: boolean }[]
  frames_per_second?: number
  frame_rule?: { multiple: number; offset: number }
}

export interface Manifest {
  comfyui_version: string
  built_in_listing: string
  defaults: ManifestEntry[]
}

export function fixtureManifest(name: string): Manifest {
  return JSON.parse(mgwfFixtureBytes(name).toString('utf8')) as Manifest
}

export function manifestEntry(manifest: Manifest, mode: Mode): ManifestEntry {
  const entry = manifest.defaults.find((e) => e.id === `default.${mode}`)
  assert.ok(entry, `the manifest has no default for ${mode}`)
  return entry
}

/** Each generator flag's output folder, written once per process. */
const generated = new Map<string, string>()

/** The folder holding every manifest model file, its `.v2` and its `.bad` variant. */
export function modelFiles(): string {
  return generate('--models', 'tllm-mgwf-models-')
}

/** The folder holding the import boundary files (`at-limit.json`, `over-limit.json`, `nodes-at-limit.json`, ...). */
export function largeFiles(): string {
  return generate('--large', 'tllm-mgwf-large-')
}

function generate(flag: string, prefix: string): string {
  const done = generated.get(flag)
  if (done) return done
  const dir = tmpDir(prefix)
  generated.set(flag, dir)
  execFileSync('python3', ['-B', FIXTURE_GENERATOR, flag, dir], { stdio: 'pipe' })
  assert.ok(existsSync(dir), `${FIXTURE_GENERATOR} ${flag} wrote nothing`)
  return dir
}

/** The English text of common.md's Strings table, keyed without the `string:` prefix (`mgwf.row.active`). */
export function mgwfStrings(): Record<string, string> {
  const strings: Record<string, string> = {}
  for (const match of readFileSync(COMMON, 'utf8').matchAll(/^\| `string:(mgwf\.[a-z_.]+)` \| (.+) \|$/gm)) strings[match[1]] = match[2]
  return strings
}

/** A string of the table with its placeholders filled. */
export function mgwfText(key: string, params: Record<string, string | number> = {}): string {
  const template = mgwfStrings()[key]
  assert.ok(template !== undefined, `common.md has no string ${key}`)
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole))
}

/** The numbers of common.md's Values table (and the parent's bounds the workflows cite). */
export const MGWF_VALUES = {
  importMaxBytes: 5_242_880,
  importMaxNodes: 1000,
  importMaxPerMode: 20,
  nameMaxChars: 80,
  sizeMultiple: 16,
  imageSideRange: [256, 2048],
  videoSideRange: [256, 1280],
  videoLengthS: [1, 5],
  videoLengthDefaultS: 3,
  defaultFps: 16,
  diskMargin: 1.1,
  stepsRange: [1, 150],
  seedRange: [0, 4_294_967_295],
} as const

export const IMAGE_PRESETS = [
  { name: 'square', width: 1024, height: 1024 },
  { name: 'portrait', width: 832, height: 1216 },
  { name: 'landscape', width: 1216, height: 832 },
] as const

/** `value:mgwf.preset.image_sd15`: the presets of an image default whose native size is `value:mgwf.native.sd15`. */
export const IMAGE_PRESETS_SD15 = [
  { name: 'square', width: 512, height: 512 },
  { name: 'portrait', width: 512, height: 768 },
  { name: 'landscape', width: 768, height: 512 },
] as const

/** `value:mgwf.native.sd15`. */
export const NATIVE_SD15 = { width: 512, height: 512 } as const

export const VIDEO_PRESETS = [
  { name: 'square', width: 640, height: 640 },
  { name: 'portrait', width: 480, height: 832 },
  { name: 'landscape', width: 832, height: 480 },
] as const

const CRITERION_ID = /\bMGWF-[CW]-\d{3}(?:\.\d+)?\b/g
const LEADING_IDS = /^(?:MGWF-[A-Z]-\d{3}(?:\.\d+)?(?:,| and| to)?\s+)+/

/** `<criterion IDs> vector:<file>/<case id> <note>`; IDs from the note, else the description's "Proves" list. */
export function mgwfVectorTestName(file: VectorFile<unknown, unknown>, entry: VectorCase<unknown, unknown>): string {
  return `${mgwfCaseCriteria(file, entry)} vector:${file.function}/${entry.id} ${entry.note.replace(LEADING_IDS, '')}`
}

/** The bound criterion IDs a case proves: those its note names, else the file's, expanding "A to B" ranges. */
export function mgwfCaseCriteria(file: VectorFile<unknown, unknown>, entry: VectorCase<unknown, unknown>): string {
  const fromNote = boundIds(entry.note)
  if (fromNote.length > 0) return fromNote.join(' ')
  const proves = /Proves (.+?)(?:\(|$)/.exec(file.description)?.[1] ?? file.description
  const ids = boundIds(proves)
  return (ids.length > 0 ? ids : ['MGWF-C-1xx']).join(' ')
}

function boundIds(text: string): string[] {
  const ids = new Set(text.match(CRITERION_ID) ?? [])
  for (const range of text.matchAll(/(MGWF-C-(\d{3}))\.(\d+) to MGWF-C-\2\.(\d+)/g)) {
    for (let n = Number(range[3]); n <= Number(range[4]); n++) ids.add(`${range[1]}.${n}`)
  }
  return [...ids].sort()
}
