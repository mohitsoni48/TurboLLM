// The Workflows section of Settings > Media generation as the web flows of media-generation/workflows see it: the
// real App opened at `/settings?section=media_generation` over the workflow fake daemon (mgwf-fake-daemon.ts), every
// element selected by its test ID from validation/test-ids.json, and the daemon answers the section's routes return
// (plan section 6), built from the committed fixtures and vectors so no expected value is typed by hand.
//
// Assumed wire shapes, beyond the ones mgwf-fake-daemon.ts and the daemon's workflow-client.ts name:
// - `POST /imports` answers `{ importId, name, nodes, proposals, ranges, frames, readiness }`; `nodes` is
//   `Record<nodeId, { type, title, inputs }>`, `ranges` is `Partial<Record<field, { min, max, default }>>` and
//   `frames` is `{ fps, rule: { multiple, offset } }` in video modes, else null.
// - a refused save or edit answers 400 `{ error: { code, problems: [{ code, field?, params }] } }`.
// - `mgwf.download` carries `{ mode, set: { state, received, total, percent }, files: DownloadFile[] }`.
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { expect, vi } from 'vitest'
import { setAuthToken } from '../lib/api'
import { formatSize } from '../media/mgen-strings'
import { type RenderedApp, renderApp } from './mgen-app'
import { waitForEventStream } from './mgen-status-surfaces'
import { installWorkflowDaemon, type WorkflowDaemon, type WorkflowDaemonOptions, type WorkflowRequest } from './mgwf-fake-daemon'
import {
  DEFAULT_MODELS,
  type DownloadFile,
  type DownloadSet,
  FIELDS,
  type Field,
  MGWF_FIXTURES,
  type Mode,
  type ModeModels,
  mgwfFixtureText,
  mgwfText,
  type Readiness,
  READY,
  type WorkflowCapabilities,
  type WorkflowCapability,
} from './mgwf-spec'

export const WORKFLOWS_SETTINGS = '/settings?section=media_generation'
export const WORKFLOWS_API = '/api/v1/media-generation/workflows'
export const COMFYUI_MODELS_FOLDER = '/home/tester/ComfyUI/models'
export const MODEL_HOST = 'models.mgwf.test'

export type Mapping = Partial<Record<Field, [string, string][]>>
export interface FieldRange {
  min: number
  max: number
  default: number | null
}

export interface ImportAnswer {
  importId: string
  name: string
  nodes: Record<string, { type: string; title: string | null; inputs: string[] }>
  proposals: Record<Mode, Mapping>
  ranges: Partial<Record<Field, FieldRange>>
  frames: { fps: number; rule: { multiple: number; offset: number } } | null
  readiness: Readiness
}

/** One open App per test: `open` installs the daemon and renders, `close` undoes every global the test touched. */
export function workflowsSession() {
  const state: { daemon?: WorkflowDaemon; app?: RenderedApp } = {}
  return {
    /** Installs the workflow daemon, lets `prepare` add routes in front of it, and opens the App at `path`, waiting
     *  for its one event stream. */
    async openApp(options: WorkflowDaemonOptions = {}, path = WORKFLOWS_SETTINGS, wrap?: (app: ReactNode) => ReactNode, prepare?: (daemon: WorkflowDaemon) => void) {
      const daemon = installWorkflowDaemon(options)
      state.daemon = daemon
      prepare?.(daemon)
      if (options.credential && options.credential !== 'owner') setAuthToken(`${options.credential}-token`)
      state.app = wrap ? await renderApp(path, wrap) : await renderApp(path)
      await waitForEventStream(daemon)
      return { daemon, app: state.app, user: userEvent.setup() }
    },
    /** Opens the Workflows section and waits until it shows. */
    async openSection(options: WorkflowDaemonOptions = {}, wrap?: (app: ReactNode) => ReactNode, prepare?: (daemon: WorkflowDaemon) => void) {
      const opened = await this.openApp(options, WORKFLOWS_SETTINGS, wrap, prepare)
      await screen.findByTestId('mgwf.section', {}, { timeout: 5_000 })
      return opened
    },
    close() {
      state.app?.unmount()
      state.app = undefined
      state.daemon?.uninstall()
      state.daemon = undefined
      vi.restoreAllMocks()
      localStorage.clear()
      for (const marker of document.querySelectorAll('[data-page-marker]')) marker.remove()
    },
  }
}

export const modeName = (mode: Mode): string => mgwfText(`mgwf.mode.${mode}`)
export const fieldName = (field: Field): string => mgwfText(`mgwf.field.${field}`)

export function normalised(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim()
}

export const section = (): HTMLElement => screen.getByTestId('mgwf.section')
export const row = (mode: Mode): HTMLElement => within(section()).getByTestId(`mgwf.row.${mode}`)

export async function findRow(mode: Mode): Promise<HTMLElement> {
  const found = await screen.findByTestId('mgwf.section', {}, { timeout: 5_000 })
  return within(found).findByTestId(`mgwf.row.${mode}`, {}, { timeout: 3_000 })
}

/** The text of the one element with `testId` inside `container`, white space folded. */
export function textOf(container: HTMLElement, testId: string): string {
  return normalised(within(container).getByTestId(testId).textContent)
}

/** The workflow item inside `container` whose `mgwf.workflow.name` reads `name`. */
export function itemNamed(container: HTMLElement, name: string): HTMLElement {
  const items = within(container).queryAllByTestId('mgwf.workflow.item')
  const found = items.find((item) => normalised(within(item).queryByTestId('mgwf.workflow.name')?.textContent) === name)
  if (!found) throw new Error(`no mgwf.workflow.item named "${name}"; items: ${items.map((item) => normalised(item.textContent).slice(0, 60)).join(' | ')}`)
  return found
}

/** The name on the one workflow item of a card marked `string:mgwf.row.active_badge` (MGWF-C-074.4). */
export function activeName(card: HTMLElement): string {
  const badges = within(card).queryAllByTestId('mgwf.workflow.active_badge')
  if (badges.length !== 1) throw new Error(`expected one mgwf.workflow.active_badge in the card, found ${badges.length}`)
  const item = badges[0].closest('[data-testid="mgwf.workflow.item"]') as HTMLElement | null
  if (!item) throw new Error('the Active badge is not inside a mgwf.workflow.item')
  return normalised(within(item).getByTestId('mgwf.workflow.name').textContent)
}

/** The workflow requests the page sent with `method` to `WORKFLOWS_API + sub`. */
export function sent(daemon: WorkflowDaemon, method: string, sub: string): WorkflowRequest[] {
  return daemon.workflowRequests.filter((request) => request.method === method && request.path === `${WORKFLOWS_API}${sub}`)
}

/** Every workflow request other than a read: what a read-only page must never send. */
export function writesSent(daemon: WorkflowDaemon): WorkflowRequest[] {
  return daemon.workflowRequests.filter((request) => request.method !== 'GET')
}

export async function publishCapabilities(daemon: WorkflowDaemon, capabilities: WorkflowCapabilities, change = 'readiness'): Promise<void> {
  await act(async () => {
    daemon.publishCapabilities(capabilities, change)
  })
}

export async function publishDownload(daemon: WorkflowDaemon, event: Record<string, unknown>): Promise<void> {
  await act(async () => {
    daemon.publishDownload(event)
  })
}

/** `capabilities` with the models part of `mode` changed. */
export function withModels(capabilities: WorkflowCapabilities, mode: Mode, models: Partial<ModeModels>): WorkflowCapabilities {
  const current = capabilities.modes[mode]
  return { ...capabilities, modes: { ...capabilities.modes, [mode]: { ...current, models: { ...current.models, ...models } } } }
}

/** `capabilities` with `workflows` listed for `mode` after its default, and `active` chosen when given. */
export function withWorkflows(capabilities: WorkflowCapabilities, mode: Mode, workflows: WorkflowCapability[], active?: string): WorkflowCapabilities {
  const current = capabilities.modes[mode]
  const listed = [...current.workflows.filter((w) => w.kind === 'default'), ...workflows]
  return { ...capabilities, modes: { ...capabilities.modes, [mode]: { ...current, workflows: listed, active: active ?? current.active } } }
}

/** `capabilities` with the default workflow of `mode` replaced by `change(default)`. */
export function withDefault(capabilities: WorkflowCapabilities, mode: Mode, change: (current: WorkflowCapability) => WorkflowCapability): WorkflowCapabilities {
  const current = capabilities.modes[mode]
  const workflows = current.workflows.map((w) => (w.kind === 'default' ? change(w) : w))
  return { ...capabilities, modes: { ...capabilities.modes, [mode]: { ...current, workflows } } }
}

/** A file line of `mode`'s default set: the `index`th manifest file with `received` bytes. */
export function fileLine(mode: Mode, index: number, change: Partial<DownloadFile> = {}): DownloadFile {
  const model = DEFAULT_MODELS[mode][index]
  return {
    downloadId: `dl-${mode}-${index}`,
    name: model.name,
    folderKind: model.folderKind,
    state: 'downloading',
    received: 0,
    total: model.bytes,
    bytesPerSec: 262_144,
    failure: null,
    ...change,
  }
}

/** A set over `files`, with `percent` as the daemon reports it (the set's received over total unless given). */
export function downloadSet(files: DownloadFile[], state: DownloadSet['state'] = 'downloading', percent?: number): DownloadSet {
  const received = files.reduce((sum, file) => sum + file.received, 0)
  const total = files.reduce((sum, file) => sum + file.total, 0)
  return { state, received, total, percent: percent ?? (received / total) * 100, files }
}

/** The `mgwf.download` event of `mode`'s set. */
export function downloadEvent(mode: Mode, set: DownloadSet): Record<string, unknown> {
  return { mode, set: { state: set.state, received: set.received, total: set.total, percent: set.percent }, files: set.files }
}

/** What `GET /models/:mode/offer` answers for every manifest file of `mode`'s default. */
export function downloadOffer(mode: Mode, free = 1_073_741_824) {
  const files = DEFAULT_MODELS[mode].map((model) => ({
    name: model.name,
    folderKind: model.folderKind,
    bytes: model.bytes,
    source: `https://${MODEL_HOST}/${mode}/${model.name}`,
    licence: model.licence,
  }))
  return { key: `offer-${mode}`, files, total: files.reduce((sum, file) => sum + file.bytes, 0), free, destination: COMFYUI_MODELS_FOLDER }
}

/** What `GET /models/:mode/removal` answers: every file of `mode`'s default, marked with the other modes using it. */
export function removalOffer(mode: Mode) {
  const files = DEFAULT_MODELS[mode].map((model) => ({
    name: model.name,
    folderKind: model.folderKind,
    bytes: model.bytes,
    path: `${COMFYUI_MODELS_FOLDER}/${model.folderKind}/${model.name}`,
    sharedWith: (Object.keys(DEFAULT_MODELS) as Mode[]).filter((other) => other !== mode && DEFAULT_MODELS[other].some((m) => m.name === model.name)),
  }))
  return { files, total: files.reduce((sum, file) => sum + file.bytes, 0) }
}

export interface MappingProblem {
  code: string
  field?: Field
  params: Record<string, string | number>
}

/** A refusal body the daemon sends for a save or edit with `problems`. */
export function problemsAnswer(problems: MappingProblem[]) {
  return { status: 400, body: { error: { code: problems[0]?.code ?? 'invalid_input', problems } } }
}

/** Whether `text` shows `bytes` as a size: the parent's decimal format, or a binary one with at most one decimal. */
export function showsSize(text: string, bytes: number, locale = 'en-US'): boolean {
  const shown = normalised(text)
  const oneDecimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const spellings = [normalised(formatSize(bytes, locale)), `${oneDecimal.format(bytes / 2 ** 20)} MiB`, `${oneDecimal.format(bytes / 2 ** 20)} MB`]
  return spellings.some((spelling) => shown.includes(spelling))
}

/** A JSON file the user picks or drops, holding a committed graph fixture under `fileName`. */
export function graphFile(graph: string, fileName = graph): File {
  return new File([mgwfFixtureText(`graphs/${graph}`)], fileName, { type: 'application/json' })
}

interface ProposalCase {
  input: { graph: string; mode: Mode }
  expect: { mapping: Mapping }
}

const PROPOSALS: ProposalCase[] = (
  JSON.parse(readFileSync(join(MGWF_FIXTURES, '..', 'vectors', 'mgwf_proposal.json'), 'utf8')) as { cases: ProposalCase[] }
).cases

/** The proposal of `mgwf_proposal` for `graph` in `mode`, or every field unmapped when the vectors have no case. */
export function proposalFor(graph: string, mode: Mode): Mapping {
  const found = PROPOSALS.find((c) => c.input.graph === graph && c.input.mode === mode)
  return found?.expect.mapping ?? Object.fromEntries(FIELDS.map((field) => [field, []]))
}

/** The node list of a graph fixture, as the import answer carries it. */
export function nodesOf(graph: string): ImportAnswer['nodes'] {
  const parsed = JSON.parse(mgwfFixtureText(`graphs/${graph}`)) as Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: string } }>
  return Object.fromEntries(
    Object.entries(parsed).map(([id, node]) => [id, { type: node.class_type, title: node._meta?.title ?? null, inputs: Object.keys(node.inputs) }]),
  )
}

const IMAGE_RANGES: ImportAnswer['ranges'] = {
  width: { min: 256, max: 2048, default: 1024 },
  height: { min: 256, max: 2048, default: 1024 },
  seed: { min: 0, max: 4_294_967_295, default: 42 },
  steps: { min: 1, max: 150, default: 25 },
}

/** The daemon's answer to importing `graph` as `fileName`: its nodes, the proposal for every mode and its ranges. */
export function importAnswer(graph: string, fileName: string, change: Partial<ImportAnswer> = {}): ImportAnswer {
  const modes: Mode[] = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video']
  return {
    importId: 'import-1',
    name: fileName.replace(/\.[^.]+$/, ''),
    nodes: nodesOf(graph),
    proposals: Object.fromEntries(modes.map((mode) => [mode, proposalFor(graph, mode)])) as Record<Mode, Mapping>,
    ranges: IMAGE_RANGES,
    frames: null,
    readiness: READY,
    ...change,
  }
}

/** Starts an import of `file` through `mgwf.import.action` and the hidden file input, answered with `answer`, picks
 *  `mode` when given, and returns the mapping step. */
export async function openMappingStep(user: UserEvent, daemon: WorkflowDaemon, file: File, answer: ImportAnswer, mode?: Mode): Promise<HTMLElement> {
  daemon.answer('POST /imports', { status: 200, body: answer })
  await user.click(await screen.findByTestId('mgwf.import.action', {}, { timeout: 3_000 }))
  await user.upload(screen.getByTestId('mgwf.import.file_input'), file)
  const dialog = await screen.findByTestId('mgwf.mapping.dialog', {}, { timeout: 3_000 })
  if (mode) await user.selectOptions(within(dialog).getByTestId('mgwf.import.mode'), modeName(mode))
  return dialog
}

export const fieldBlock = (dialog: HTMLElement, field: Field): HTMLElement => within(dialog).getByTestId(`mgwf.mapping.field.${field}`)

/** The targets a field block shows, as `[node, input]` from their `data-node` and `data-input`. */
export function targetsOf(block: HTMLElement): [string, string][] {
  return within(block)
    .queryAllByTestId('mgwf.mapping.target')
    .map((target) => [target.getAttribute('data-node') ?? '', target.getAttribute('data-input') ?? ''])
}

export function targetElement(block: HTMLElement, node: string, input: string): HTMLElement {
  const found = within(block)
    .queryAllByTestId('mgwf.mapping.target')
    .find((target) => target.getAttribute('data-node') === node && target.getAttribute('data-input') === input)
  if (!found) throw new Error(`no mgwf.mapping.target node ${node} input ${input}; shown: ${JSON.stringify(targetsOf(block))}`)
  return found
}

/** Adds the target `node` `input` to a field block through its add control and picker. */
export async function addTarget(user: UserEvent, block: HTMLElement, node: string, input: string): Promise<void> {
  await user.click(within(block).getByTestId('mgwf.mapping.add_target'))
  const picker = await within(block).findByTestId('mgwf.mapping.target.picker')
  const options = [...picker.querySelectorAll('option')]
  const option = options.find((candidate) => new RegExp(`\\b${node}\\b`).test(candidate.textContent ?? '') && (candidate.textContent ?? '').includes(input))
  if (!option) throw new Error(`the picker offers no node ${node} ${input}: ${options.map((o) => normalised(o.textContent)).join(' | ')}`)
  await user.selectOptions(picker, option)
  await waitFor(() => expect(targetsOf(block)).toContainEqual([node, input]))
}

export async function removeTarget(user: UserEvent, block: HTMLElement, node: string, input: string): Promise<void> {
  await user.click(within(targetElement(block, node, input)).getByTestId('mgwf.mapping.target.remove'))
  await waitFor(() => expect(targetsOf(block)).not.toContainEqual([node, input]))
}

/** The whole percent a `mgwf.row.set_progress` text shows. */
export function shownPercent(text: string): number {
  const match = /(\d+)\s*%/.exec(normalised(text))
  if (!match) throw new Error(`no percent in "${text}"`)
  return Number(match[1])
}
