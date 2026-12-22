// The Workflows section, its mapping step and its confirmations take every visible text from `mgwf.` string keys
// (MGWF-C-073.1), run under a pseudo-locale catalogue given through the parent's MgenStringsProvider (plan section 2:
// one catalogue covers `mgen.` and `mgwf.`), and fractional sizes follow the browser's locale (MGWF-C-073.2)
// (checks.md inspect:mgwf-strings-from-keys, flow:mgwf-locale-numbers). Selection by test ID only.
import { screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shortenElementErrors } from '../../test/mgen-app'
import { pseudoLocalised, unmarkedText } from '../../test/mgen-spec-strings'
import {
  COMFYUI_MODELS_FOLDER,
  downloadOffer,
  downloadSet,
  fileLine,
  findRow,
  graphFile,
  importAnswer,
  itemNamed,
  MODEL_HOST,
  nodesOf,
  normalised,
  openMappingStep,
  problemsAnswer,
  removalOffer,
  row,
  textOf,
  withDefault,
  withModels,
  withWorkflows,
  workflowsSession,
} from '../../test/mgwf-ui-section'
import { DEFAULT_MODELS, defaultWorkflow, freshCapabilities, importedWorkflow, MGWF_STRINGS, MODES, modelsMissing, type WorkflowCapabilities } from '../../test/mgwf-spec'
import { MGEN_STRINGS, MgenStringsProvider } from '../mgen-strings'

vi.mock('../../screens/WorkspaceScreen', async () => (await import('../../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 40_000 })

const session = workflowsSession()
afterEach(() => session.close())

const PSEUDO: Record<string, string> = Object.fromEntries(
  Object.entries({ ...MGEN_STRINGS, ...MGWF_STRINGS }).map(([key, text]) => [key, pseudoLocalised(text)]),
)
const inPseudoLocale = (app: ReactNode) => <MgenStringsProvider catalogue={PSEUDO}>{app}</MgenStringsProvider>

/** Data the UI fills into placeholders, which stays unmarked: workflow, file, folder, node and input names, paths,
 *  hosts, addresses and licences. */
const DATA_VALUES = [
  ...MODES.map((mode) => defaultWorkflow(mode).name),
  'Fox',
  ...Object.values(DEFAULT_MODELS).flatMap((models) => models.flatMap((m) => [m.name, m.folderKind, m.licence])),
  ...MODES.flatMap((mode) => DEFAULT_MODELS[mode].map((m) => `https://${MODEL_HOST}/${mode}/${m.name}`)),
  COMFYUI_MODELS_FOLDER,
  MODEL_HOST,
  ...Object.entries(nodesOf('t2i-basic.json')).flatMap(([id, node]) => [id, node.type, node.title ?? '', ...node.inputs]),
  't2i-basic',
]
const VALUE_TOKENS = /[\d\s.,:;()%/+\-–—·×]+|\b[kKMGT]?i?B\b/g

/** Every visible text and accessible name inside `element` left outside pseudo-locale markers once data is removed. */
function unmarkedWords(element: Element): string[] {
  const texts = [element.textContent ?? '']
  for (const node of [element, ...element.querySelectorAll('*')]) {
    for (const attribute of ['aria-label', 'title', 'placeholder', 'alt']) {
      const value = node.getAttribute(attribute)
      if (value) texts.push(value)
    }
  }
  return texts.flatMap((text) => {
    let rest = unmarkedText(text)
    for (const value of [...DATA_VALUES].filter(Boolean).sort((a, b) => b.length - a.length)) rest = rest.split(value).join(' ')
    const left = rest.replace(VALUE_TOKENS, ' ').trim()
    return left ? [left] : []
  })
}

function expectAllFromKeys(element: Element, state: string): void {
  expect(unmarkedWords(element), `unmarked text in ${state}`).toEqual([])
}

/** Every row state at once: ready with an imported item, a default waiting for a model, a manual list, a running set
 *  with a failed file, and removable models. */
function everyRowState(): WorkflowCapabilities {
  const t2vMissing = modelsMissing(...DEFAULT_MODELS.text_to_video.map((m): [string, string] => [m.name, m.folderKind]))
  const i2iMissing = modelsMissing(['mgwf_edit_xl.safetensors', 'checkpoints'])
  const base = freshCapabilities({ text_to_video: t2vMissing, image_to_image: i2iMissing })
  const imported = withWorkflows(base, 'text_to_image', [importedWorkflow('text_to_image', 'wf-fox', 'Fox', { readiness: modelsMissing(['mgwf_detail_lora.safetensors', 'loras']) })])
  const waiting = withDefault(imported, 'image_to_video', (current) => ({ ...current, waiting: { version: 2, readiness: modelsMissing(['mgwf_detail_lora.safetensors', 'loras']) } }))
  const removable = withModels(waiting, 'text_to_image', { removable: true })
  const manual = withModels(removable, 'image_to_image', {
    route: 'manual',
    manualReason: 'remote',
    manualFiles: [{ name: 'mgwf_edit_xl.safetensors', folderKind: 'checkpoints', source: `https://${MODEL_HOST}/image_to_image/mgwf_edit_xl.safetensors` }],
  })
  const running = downloadSet([fileLine('text_to_video', 0, { received: 1_572_864 }), fileLine('text_to_video', 1, { state: 'failed', failure: 'network', received: 1_000 }), fileLine('text_to_video', 2, { state: 'paused', received: 1_000 })])
  return withModels(withModels(manual, 'image_to_video', { route: 'download' }), 'text_to_video', { route: 'download', download: running })
}

async function checkDialog(user: UserEvent, open: () => Promise<void>, dialogId: string, state: string): Promise<void> {
  await open()
  expectAllFromKeys(await screen.findByTestId(dialogId, {}, { timeout: 3_000 }), state)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId(dialogId)).toBeNull())
}

describe('Workflows text and locale', () => {
  it('MGWF-C-073.1 under a pseudo-locale every visible text of the section, both confirmations, the delete confirmation and the mapping step comes from an mgwf. key', async () => {
    const { daemon, user } = await session.openSection(
      {
        capabilities: everyRowState(),
        answers: {
          'GET /models/image_to_video/offer': { status: 200, body: downloadOffer('image_to_video') },
          'GET /models/text_to_image/removal': { status: 200, body: removalOffer('text_to_image') },
          'POST /imports/import-1/save': problemsAnswer([
            { code: 'mgwf.mapping.error.required', field: 'prompt', params: { field: 'prompt', mode: 'text_to_image' } },
            { code: 'mgwf.range.error.wider', field: 'steps', params: { field: 'steps', min: 1, max: 150 } },
          ]),
        },
      },
      inPseudoLocale,
    )
    for (const mode of MODES) await findRow(mode)
    expectAllFromKeys(screen.getByTestId('mgwf.section'), 'rows')

    await checkDialog(user, () => user.click(within(row('image_to_video')).getByTestId('mgwf.row.models_download')), 'mgwf.confirm.dialog', 'download confirmation')
    await checkDialog(user, () => user.click(within(row('text_to_image')).getByTestId('mgwf.row.models_remove')), 'mgwf.remove.dialog', 'removal confirmation')
    await checkDialog(user, () => user.click(within(itemNamed(row('text_to_image'), 'Fox')).getByTestId('mgwf.workflow.delete')), 'mgwf.delete.dialog', 'delete confirmation')

    const dialog = await openMappingStep(user, daemon, graphFile('t2i-basic.json'), importAnswer('t2i-basic.json', 't2i-basic.json'))
    expectAllFromKeys(dialog, 'mapping step')
    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    await within(dialog).findAllByTestId('mgwf.mapping.error', {}, { timeout: 3_000 })
    expectAllFromKeys(dialog, 'mapping step with problems')
  })

  it('MGWF-C-073.2 in de-DE a fractional download size uses a decimal comma, in progress and in the confirmation; en-US is the control', async () => {
    const shownIn = async (locale: string) => {
      vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale)
      vi.spyOn(navigator, 'languages', 'get').mockReturnValue([locale])
      const running = downloadSet([fileLine('text_to_video', 0, { received: 1_572_864 })])
      const missingI2v = modelsMissing(...DEFAULT_MODELS.image_to_video.map((m): [string, string] => [m.name, m.folderKind]))
      const capabilities = withModels(withModels(freshCapabilities({ image_to_video: missingI2v }), 'image_to_video', { route: 'download' }), 'text_to_video', { download: running })
      const { user } = await session.openSection({ capabilities, answers: { 'GET /models/image_to_video/offer': { status: 200, body: downloadOffer('image_to_video', 1_610_612_736) } } })
      const progress = textOf(within(await findRow('text_to_video')).getByTestId('mgwf.download.file'), 'mgwf.download.progress')
      await user.click(within(row('image_to_video')).getByTestId('mgwf.row.models_download'))
      const total = normalised((await screen.findByTestId('mgwf.confirm.total', {}, { timeout: 3_000 })).textContent)
      session.close()
      return { progress, total }
    }
    const german = await shownIn('de-DE')
    expect(german.progress).toMatch(/\d,\d/)
    expect(german.total).toMatch(/\d,\d/)
    const english = await shownIn('en-US')
    expect(english.progress).toMatch(/\d\.\d/)
    expect(english.total).toMatch(/\d\.\d/)
  })
})
