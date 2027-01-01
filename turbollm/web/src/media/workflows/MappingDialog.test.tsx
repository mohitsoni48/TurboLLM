// The mapping step of an import: the eight field blocks with the daemon's proposal, adding and removing targets, the
// problems the daemon lists on a refused save, the range inputs with the wider-range refusal and the defaults from
// the import read, frames in video modes, and a node title shown as text (checks.md flow:mgwf-mapping-proposal,
// -mapping-two-targets, -mapping-save-rules, -ranges-and-defaults, -markup-as-text). Selection by test ID only.
import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shortenElementErrors } from '../../test/mgen-app'
import type { WorkflowRequest } from '../../test/mgwf-fake-daemon'
import {
  addTarget,
  fieldBlock,
  fieldName,
  graphFile,
  importAnswer,
  type Mapping,
  type MappingProblem,
  modeName,
  normalised,
  openMappingStep,
  problemsAnswer,
  proposalFor,
  removeTarget,
  sent,
  targetsOf,
  textOf,
  workflowsSession,
} from '../../test/mgwf-ui-section'
import { FIELDS, type Field, freshCapabilities, type Mode, mgwfPattern, mgwfText } from '../../test/mgwf-spec'

vi.mock('../../screens/WorkspaceScreen', async () => (await import('../../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 20_000 })

const session = workflowsSession()
afterEach(() => {
  session.close()
  Reflect.deleteProperty(window, '__mgwfInjected')
})

const SAVE = 'POST /imports/import-1/save'
const UNMAPPED = mgwfText('mgwf.mapping.unmapped')

async function mappingStepFor(graph: string, mode: Mode, change: Parameters<typeof importAnswer>[2] = {}) {
  const opened = await session.openSection({ capabilities: freshCapabilities() })
  const dialog = await openMappingStep(opened.user, opened.daemon, graphFile(graph), importAnswer(graph, graph, change), mode)
  return { ...opened, dialog }
}

function savedBody(request: WorkflowRequest | undefined): { mapping: Mapping; ranges?: Partial<Record<Field, { min?: number; max?: number; default?: number }>> } {
  if (!request) throw new Error('no save was sent')
  return request.body as { mapping: Mapping }
}

describe('the mapping step', () => {
  it('MGWF-C-043.1 the eight field blocks show the proposal for the common text to image graph, each target carrying its node and input', async () => {
    const { dialog } = await mappingStepFor('t2i-basic.json', 'text_to_image')
    expect(normalised(dialog.textContent)).toContain(mgwfText('mgwf.mapping.title'))
    const proposed = proposalFor('t2i-basic.json', 'text_to_image')
    for (const field of FIELDS) {
      const block = fieldBlock(dialog, field)
      expect(normalised(block.textContent), field).toContain(fieldName(field))
      expect(targetsOf(block), field).toEqual(proposed[field] ?? [])
    }
    const prompt = within(fieldBlock(dialog, 'prompt')).getByTestId('mgwf.mapping.target')
    expect(normalised(prompt.textContent)).toMatch(/\b6\b/)
    expect(normalised(prompt.textContent)).toContain('text')
  })

  it('MGWF-C-043.2 an image to image graph maps input image to its loader', async () => {
    const { dialog } = await mappingStepFor('i2i-edit.json', 'image_to_image')
    expect(targetsOf(fieldBlock(dialog, 'input_image'))).toEqual([['12', 'image']])
  })

  it('MGWF-C-043.3 a field with no candidate shows the unmapped text and no target', async () => {
    const { dialog } = await mappingStepFor('t2i-basic.json', 'text_to_image')
    for (const field of ['input_image', 'length'] as const) {
      const block = fieldBlock(dialog, field)
      expect(targetsOf(block), field).toEqual([])
      expect(textOf(block, 'mgwf.mapping.unmapped'), field).toBe(UNMAPPED)
    }
    expect(within(fieldBlock(dialog, 'prompt')).queryByTestId('mgwf.mapping.unmapped')).toBeNull()
  })

  it('MGWF-C-043.4 a target added to seed and removed again, and prompt mapped to two inputs, are what Save sends', async () => {
    const { daemon, user, dialog } = await mappingStepFor('t2i-basic.json', 'text_to_image')
    daemon.answer(SAVE, { status: 200, body: { id: 'wf-twice', kind: 'imported', mode: 'text_to_image', name: 't2i-basic', version: 1 } })
    const seed = fieldBlock(dialog, 'seed')
    await addTarget(user, seed, '5', 'batch_size')
    expect(targetsOf(seed)).toHaveLength(2)
    await removeTarget(user, seed, '5', 'batch_size')
    expect(targetsOf(seed)).toEqual([['3', 'seed']])
    await addTarget(user, fieldBlock(dialog, 'prompt'), '7', 'text')
    await removeTarget(user, fieldBlock(dialog, 'negative_prompt'), '7', 'text')
    expect(textOf(fieldBlock(dialog, 'negative_prompt'), 'mgwf.mapping.unmapped')).toBe(UNMAPPED)

    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    await waitFor(() => expect(sent(daemon, 'POST', '/imports/import-1/save')).toHaveLength(1))
    const { mapping } = savedBody(sent(daemon, 'POST', '/imports/import-1/save')[0])
    expect(mapping.prompt).toEqual([
      ['6', 'text'],
      ['7', 'text'],
    ])
    expect(mapping.negative_prompt ?? []).toEqual([])
    expect(mapping.seed).toEqual([['3', 'seed']])
  })

  it('MGWF-C-044.1 saving with prompt unmapped sends the empty prompt and shows the required problem; the step stays open', async () => {
    const { daemon, user, dialog } = await mappingStepFor('t2i-basic.json', 'text_to_image')
    daemon.answer(SAVE, problemsAnswer([{ code: 'mgwf.mapping.error.required', field: 'prompt', params: { field: 'prompt', mode: 'text_to_image' } }]))
    await removeTarget(user, fieldBlock(dialog, 'prompt'), '6', 'text')
    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    const errors = await within(dialog).findAllByTestId('mgwf.mapping.error', {}, { timeout: 3_000 })
    expect(errors.map((error) => normalised(error.textContent))).toEqual([mgwfText('mgwf.mapping.error.required', { field: fieldName('prompt'), mode: modeName('text_to_image') })])
    const sentSaves = sent(daemon, 'POST', '/imports/import-1/save')
    if (sentSaves.length > 0) expect(savedBody(sentSaves[0]).mapping.prompt ?? []).toEqual([])
    expect(screen.getByTestId('mgwf.mapping.dialog')).toBe(dialog)
  })

  it.each([
    {
      id: 'MGWF-C-044.2',
      title: 'an image to video workflow with input image unmapped shows the required problem for input image',
      graph: 'i2v-wan.json',
      mode: 'image_to_video' as Mode,
      problems: [{ code: 'mgwf.mapping.error.required', field: 'input_image' as Field, params: { field: 'input_image', mode: 'image_to_video' } }] as MappingProblem[],
      texts: [mgwfText('mgwf.mapping.error.required', { field: fieldName('input_image'), mode: modeName('image_to_video') })],
    },
    {
      id: 'MGWF-C-044.3',
      title: 'a text to image workflow with input image mapped shows the text-mode problem',
      graph: 'i2i-edit.json',
      mode: 'text_to_image' as Mode,
      problems: [{ code: 'mgwf.mapping.error.image_in_text_mode', field: 'input_image' as Field, params: {} }] as MappingProblem[],
      texts: [mgwfText('mgwf.mapping.error.image_in_text_mode')],
    },
    {
      id: 'MGWF-C-044.4',
      title: 'seed mapped to node 6 text shows the type problem naming the node and input',
      graph: 't2i-basic.json',
      mode: 'text_to_image' as Mode,
      problems: [{ code: 'mgwf.mapping.error.type', field: 'seed' as Field, params: { field: 'seed', node: '6', input: 'text', type: 'STRING' } }] as MappingProblem[],
      texts: [mgwfPattern('mgwf.mapping.error.type')],
    },
    {
      id: 'MGWF-C-044.5',
      title: 'a save with two problems lists both',
      graph: 't2i-basic.json',
      mode: 'text_to_image' as Mode,
      problems: [
        { code: 'mgwf.mapping.error.required', field: 'prompt' as Field, params: { field: 'prompt', mode: 'text_to_image' } },
        { code: 'mgwf.mapping.error.type', field: 'seed' as Field, params: { field: 'seed', node: '6', input: 'text', type: 'STRING' } },
      ] as MappingProblem[],
      texts: [mgwfText('mgwf.mapping.error.required', { field: fieldName('prompt'), mode: modeName('text_to_image') }), mgwfPattern('mgwf.mapping.error.type')],
    },
  ])('$id $title; the step stays open', async ({ graph, mode, problems, texts }) => {
    const { daemon, user, dialog } = await mappingStepFor(graph, mode)
    daemon.answer(SAVE, problemsAnswer(problems))
    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    await waitFor(() => expect(within(dialog).queryAllByTestId('mgwf.mapping.error')).toHaveLength(texts.length), { timeout: 3_000 })
    const shown = within(dialog)
      .getAllByTestId('mgwf.mapping.error')
      .map((error) => normalised(error.textContent))
    for (const expected of texts) expect(shown.some((text) => (typeof expected === 'string' ? text === expected : expected.test(text))), `${expected} in ${JSON.stringify(shown)}`).toBe(true)
    const typeProblem = shown.find((text) => mgwfPattern('mgwf.mapping.error.type').test(text))
    if (typeProblem) {
      expect(typeProblem).toMatch(/\b6\b/)
      expect(typeProblem).toContain('text')
      expect(typeProblem).toContain(fieldName('seed'))
    }
    expect(screen.getByTestId('mgwf.mapping.dialog')).toBe(dialog)
  })

  it('MGWF-C-046.1 a steps maximum of 151 is refused with the wider message naming 1 to 150, and 150 is saved', async () => {
    const { daemon, user, dialog } = await mappingStepFor('t2i-basic.json', 'text_to_image')
    daemon.answer(SAVE, (request) => {
      const max = savedBody(request).ranges?.steps?.max
      return max !== undefined && max > 150
        ? problemsAnswer([{ code: 'mgwf.range.error.wider', field: 'steps', params: { field: 'steps', min: 1, max: 150 } }])
        : { status: 200, body: { id: 'wf-steps', kind: 'imported', mode: 'text_to_image', name: 't2i-basic', version: 1 } }
    })
    const steps = fieldBlock(dialog, 'steps')
    const maximum = within(steps).getByTestId('mgwf.range.max')
    await user.clear(maximum)
    await user.type(maximum, '151')
    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    const error = await within(steps).findByTestId('mgwf.range.error', {}, { timeout: 3_000 })
    expect(normalised(error.textContent)).toBe(mgwfText('mgwf.range.error.wider', { field: fieldName('steps'), min: 1, max: 150 }))
    expect(screen.getByTestId('mgwf.mapping.dialog')).toBe(dialog)

    await user.clear(maximum)
    await user.type(maximum, '150')
    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    await waitFor(() => expect(screen.queryByTestId('mgwf.mapping.dialog')).toBeNull(), { timeout: 3_000 })
    expect(savedBody(sent(daemon, 'POST', '/imports/import-1/save').at(-1)).ranges?.steps?.max).toBe(150)
  })

  it('MGWF-C-046.2 the steps default shown is the file value the import read gives', async () => {
    const { dialog } = await mappingStepFor('t2i-basic.json', 'text_to_image')
    const steps = fieldBlock(dialog, 'steps')
    expect(within(steps).getByTestId('mgwf.range.default')).toHaveValue(25)
    expect(within(steps).getByTestId('mgwf.range.min')).toHaveValue(1)
    expect(within(steps).getByTestId('mgwf.range.max')).toHaveValue(150)
  })

  it('MGWF-C-046.3 MGWF-C-046.4 a video mode shows frames per second and the frame rule for length, with the length default in seconds from the read; an image mode shows neither', async () => {
    const ranges = { length: { min: 1, max: 5, default: 3 }, steps: { min: 1, max: 150, default: 20 }, seed: { min: 0, max: 4_294_967_295, default: 42 } }
    const frames = { fps: 16, rule: { multiple: 1, offset: 0 } }
    const { dialog } = await mappingStepFor('t2v-basic.json', 'text_to_video', { ranges, frames })
    const length = fieldBlock(dialog, 'length')
    expect(within(length).getByTestId('mgwf.range.default')).toHaveValue(3)
    expect(within(length).getByTestId('mgwf.range.fps')).toHaveValue(16)
    expect(normalised(within(length).getByTestId('mgwf.range.frame_rule').textContent)).toContain(mgwfText('mgwf.range.frame_rule', { n: 1, offset: 0 }))
    session.close()

    const image = await mappingStepFor('t2i-basic.json', 'text_to_image')
    expect(within(fieldBlock(image.dialog, 'length')).queryByTestId('mgwf.range.fps')).toBeNull()
    expect(within(fieldBlock(image.dialog, 'length')).queryByTestId('mgwf.range.frame_rule')).toBeNull()
  })

  it('MGWF-C-071.2 a node title holding markup is shown as literal text: no image or bold element, no injected global', async () => {
    // No proposal vector covers this graph; the daemon maps its only positive prompt node (6, the markup title) to prompt.
    const graph = 't2i-markup-title.json'
    const base = importAnswer(graph, graph)
    const proposals = { ...base.proposals, text_to_image: { ...base.proposals.text_to_image, prompt: [['6', 'text']] as [string, string][] } }
    const { dialog } = await mappingStepFor(graph, 'text_to_image', { proposals })
    const label = within(fieldBlock(dialog, 'prompt')).getByTestId('mgwf.mapping.node_label')
    expect(label.textContent).toContain('<img src=x onerror="window.__mgwfInjected=1"><b>Prompt</b>')
    expect(dialog.querySelectorAll('img, b')).toHaveLength(0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(Reflect.get(window, '__mgwfInjected')).toBeUndefined()
  })
})
