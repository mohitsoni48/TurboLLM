// Importing, replacing and deleting an imported workflow from the Workflows section: the hidden file input and the
// drop target, the mapping step's name, mode and readiness, the save and its refusal, the replaced file's missing
// target, the delete confirmation, and where the file goes from a remote browser (checks.md
// flow:mgwf-import-text-to-image, contract:mgwf-import-limits-and-names (dialog part), flow:mgwf-import-readiness,
// -reimport-missing-target, -delete-active, -web-drop-file, -web-remote-import). Selection by test ID only.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shortenElementErrors } from '../../test/mgen-app'
import type { WorkflowDaemon, WorkflowRequest } from '../../test/mgwf-fake-daemon'
import {
  activeName,
  fieldBlock,
  findRow,
  graphFile,
  importAnswer,
  itemNamed,
  type Mapping,
  modeName,
  nodesOf,
  normalised,
  openMappingStep,
  problemsAnswer,
  proposalFor,
  removeTarget,
  row,
  sent,
  targetsOf,
  textOf,
  withWorkflows,
  workflowsSession,
} from '../../test/mgwf-ui-section'
import { freshCapabilities, importedWorkflow, MODES, mgwfFixtureText, mgwfText, NOT_CHECKED, type WorkflowCapabilities } from '../../test/mgwf-spec'

vi.mock('../../screens/WorkspaceScreen', async () => (await import('../../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 20_000 })

const session = workflowsSession()
afterEach(() => session.close())

const PAGE_ORIGIN = 'http://localhost:3000'
const FOX = importedWorkflow('text_to_image', 'wf-fox', 'Fox')

/** Answers a save by listing the saved workflow under its mode, as the daemon publishes it. */
function savedAndPublished(daemon: WorkflowDaemon, id: string) {
  return (request: WorkflowRequest) => {
    const saved = request.body as { mode: 'text_to_image'; name: string }
    const listed = withWorkflows(daemon.capabilities, saved.mode, [...daemon.capabilities.modes[saved.mode].workflows.filter((w) => w.kind === 'imported'), importedWorkflow(saved.mode, id, saved.name)])
    queueMicrotask(() => daemon.publishCapabilities(listed, 'workflows'))
    return { status: 200, body: { id, kind: 'imported', mode: saved.mode, name: saved.name, version: 1, mapping: (request.body as { mapping: Mapping }).mapping, readiness: listed.modes[saved.mode].workflows.at(-1)?.readiness } }
  }
}

/** A drop of `files` on the section, as a browser delivers it; `folder` makes the one entry a directory. */
function dropOn(target: HTMLElement, files: File[], folder = false): void {
  const items = files.map((file) => ({
    kind: 'file',
    type: file.type,
    getAsFile: () => file,
    webkitGetAsEntry: () => ({ isFile: !folder, isDirectory: folder, name: file.name }),
  }))
  const dataTransfer = { files, items, types: ['Files'], dropEffect: 'copy', effectAllowed: 'all', getData: () => '' }
  fireEvent.dragEnter(target, { dataTransfer })
  fireEvent.dragOver(target, { dataTransfer })
  fireEvent.drop(target, { dataTransfer })
}

describe('importing a workflow', () => {
  it('MGWF-C-040.1 MGWF-C-040.2 a file chosen through the hidden input opens the mapping step with its name prefilled; Save POSTs the mode, name and mapping and the workflow is listed under text to image only', async () => {
    const { daemon, user } = await session.openSection({ capabilities: freshCapabilities() })
    daemon.answer('POST /imports/import-1/save', savedAndPublished(daemon, 'wf-fox-portrait'))
    const dialog = await openMappingStep(user, daemon, graphFile('t2i-basic.json', 'fox portrait.json'), importAnswer('t2i-basic.json', 'fox portrait.json'), 'text_to_image')
    const imports = sent(daemon, 'POST', '/imports')
    expect(imports).toHaveLength(1)
    expect(imports[0].file).toEqual({ name: 'fox portrait.json', text: mgwfFixtureText('graphs/t2i-basic.json') })
    expect(normalised(dialog.textContent)).toContain(mgwfText('mgwf.mapping.title'))
    expect(within(dialog).getByTestId('mgwf.import.name')).toHaveValue('fox portrait')

    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    await waitFor(() => expect(sent(daemon, 'POST', '/imports/import-1/save')).toHaveLength(1))
    const body = sent(daemon, 'POST', '/imports/import-1/save')[0].body as { mode: string; name: string; mapping: Mapping }
    expect(body.mode).toBe('text_to_image')
    expect(body.name).toBe('fox portrait')
    const proposed = proposalFor('t2i-basic.json', 'text_to_image')
    for (const field of ['prompt', 'negative_prompt', 'width', 'height', 'seed', 'steps'] as const) expect(body.mapping[field], field).toEqual(proposed[field])

    const item = await waitFor(() => itemNamed(row('text_to_image'), 'fox portrait'), { timeout: 3_000 })
    expect(textOf(item, 'mgwf.workflow.version')).toBe(mgwfText('mgwf.row.version', { version: 1 }))
    expect(within(item).queryByTestId('mgwf.workflow.readiness'), 'a ready workflow that is not active shows no readiness (MGWF-C-074.6)').toBeNull()
    expect(within(item).getByTestId('mgwf.workflow.choose_active')).toBeInTheDocument()
    for (const mode of MODES.filter((m) => m !== 'text_to_image')) expect(() => itemNamed(row(mode), 'fox portrait'), mode).toThrow()
  })

  it('MGWF-C-040.4 MGWF-C-040.5 a name the daemon refuses is shown in mgwf.import.error and the mapping step stays open', async () => {
    const { daemon, user } = await session.openSection({ capabilities: freshCapabilities() })
    daemon.answer('POST /imports/import-1/save', { status: 400, body: { error: { code: 'mgwf.import.error.name', params: { max: 80, mode: 'text_to_image' } } } })
    const dialog = await openMappingStep(user, daemon, graphFile('t2i-basic.json', 'My flow.json'), importAnswer('t2i-basic.json', 'My flow.json'), 'text_to_image')
    const name = within(dialog).getByTestId('mgwf.import.name')
    await user.clear(name)
    await user.type(name, 'MY FLOW')
    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    const error = await within(dialog).findByTestId('mgwf.import.error', {}, { timeout: 3_000 })
    expect(normalised(error.textContent)).toBe(mgwfText('mgwf.import.error.name', { max: 80, mode: modeName('text_to_image') }))
    expect((sent(daemon, 'POST', '/imports/import-1/save')[0].body as { name: string }).name).toBe('MY FLOW')
    expect(screen.getByTestId('mgwf.mapping.dialog')).toBe(dialog)
  })

  it('MGWF-C-049.1 the mapping step shows nodes_missing naming the custom node before Save', async () => {
    const { daemon, user } = await session.openSection({ capabilities: freshCapabilities() })
    const readiness = { state: 'nodes_missing' as const, missingModels: [], missingNodes: ['MgwfUltraSharpen'], reason: null }
    const dialog = await openMappingStep(user, daemon, graphFile('t2i-custom-node.json'), importAnswer('t2i-custom-node.json', 't2i-custom-node.json', { readiness }), 'text_to_image')
    expect(textOf(dialog, 'mgwf.mapping.readiness')).toBe(mgwfText('mgwf.readiness.nodes_missing', { nodes: 'MgwfUltraSharpen' }))
    expect(sent(daemon, 'POST', '/imports/import-1/save')).toHaveLength(0)
  })

  it('MGWF-C-049.2 with ComfyUI stopped the mapping step shows not_checked and Save still goes through', async () => {
    const { daemon, user } = await session.openSection({ capabilities: freshCapabilities() })
    daemon.answer('POST /imports/import-1/save', savedAndPublished(daemon, 'wf-sharpen'))
    const dialog = await openMappingStep(user, daemon, graphFile('t2i-custom-node.json'), importAnswer('t2i-custom-node.json', 't2i-custom-node.json', { readiness: NOT_CHECKED }), 'text_to_image')
    expect(textOf(dialog, 'mgwf.mapping.readiness')).toBe(mgwfText('mgwf.readiness.not_checked'))
    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    await waitFor(() => expect(sent(daemon, 'POST', '/imports/import-1/save')).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('mgwf.mapping.dialog')).toBeNull(), { timeout: 3_000 })
  })

  it('MGWF-W-001.1 dropping one API-format file on the section opens the mapping step with its proposal', async () => {
    const { daemon } = await session.openSection({ capabilities: freshCapabilities() })
    daemon.answer('POST /imports', { status: 200, body: importAnswer('t2i-basic.json', 't2i-basic.json') })
    dropOn(screen.getByTestId('mgwf.section'), [graphFile('t2i-basic.json')])
    const dialog = await screen.findByTestId('mgwf.mapping.dialog', {}, { timeout: 3_000 })
    expect(sent(daemon, 'POST', '/imports').map((request) => request.file?.name)).toEqual(['t2i-basic.json'])
    expect(targetsOf(fieldBlock(dialog, 'prompt'))).toEqual([['6', 'text']])
  })

  it('MGWF-W-001.2 dropping two files, or a folder, imports nothing and says one file is expected', async () => {
    const { daemon } = await session.openSection({ capabilities: freshCapabilities() })
    daemon.answer('POST /imports', { status: 200, body: importAnswer('t2i-basic.json', 't2i-basic.json') })
    dropOn(screen.getByTestId('mgwf.section'), [graphFile('t2i-basic.json'), graphFile('t2v-basic.json')])
    expect(normalised((await screen.findByTestId('mgwf.import.drop_message', {}, { timeout: 3_000 })).textContent)).not.toBe('')
    expect(screen.queryByTestId('mgwf.mapping.dialog')).toBeNull()
    dropOn(screen.getByTestId('mgwf.section'), [new File([''], 'graphs', { type: '' })], true)
    await screen.findByTestId('mgwf.import.drop_message')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.queryByTestId('mgwf.mapping.dialog')).toBeNull()
    expect(sent(daemon, 'POST', '/imports')).toHaveLength(0)
  })

  it('MGWF-W-001.3 from a remote browser the chosen file goes only to the daemon the page came from', async () => {
    const { daemon, user } = await session.openSection({ capabilities: freshCapabilities(), browser: 'remote' })
    daemon.answer('POST /imports/import-1/save', savedAndPublished(daemon, 'wf-marker'))
    const before = daemon.requests.length
    const answer = importAnswer('t2i-addresses-and-marker.json', 't2i-addresses-and-marker.json')
    const dialog = await openMappingStep(user, daemon, graphFile('t2i-addresses-and-marker.json'), answer, 'text_to_image')
    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    await waitFor(() => expect(sent(daemon, 'POST', '/imports/import-1/save')).toHaveLength(1))
    const after = daemon.requests.slice(before)
    expect(after.filter((request) => !request.href.startsWith(`${PAGE_ORIGIN}/`))).toEqual([])
    expect(sent(daemon, 'POST', '/imports').map((request) => request.file?.text)).toEqual([mgwfFixtureText('graphs/t2i-addresses-and-marker.json')])
  })
})

describe('replacing and deleting an imported workflow', () => {
  it('MGWF-C-047.2 a replaced file flags the missing target in mgwf.mapping.error, the first Save is refused, and after removing the target the save carries the replacement', async () => {
    const { daemon, user } = await session.openSection({ capabilities: withWorkflows(freshCapabilities(), 'text_to_image', [FOX]) })
    const kept: Mapping = { ...proposalFor('t2i-basic.json', 'text_to_image') }
    const missingTarget = { code: 'mgwf.mapping.error.missing_target', field: 'negative_prompt' as const, params: { node: '7', input: 'text' } }
    daemon.answer('GET /workflows/wf-fox/editable', { status: 200, body: { nodes: nodesOf('t2i-basic.json'), mapping: kept, ranges: importAnswer('t2i-basic.json', 'x.json').ranges, frames: null } })
    daemon.answer('POST /workflows/wf-fox/replacement', { status: 200, body: { replacementId: 'rep-1', nodes: nodesOf('t2i-replaced.json'), mapping: kept, problems: [missingTarget] } })
    daemon.answer('PATCH /workflows/wf-fox', (request) => {
      const mapping = (request.body as { mapping?: Mapping }).mapping ?? {}
      const stale = (mapping.negative_prompt ?? []).some(([node]) => node === '7')
      return stale ? problemsAnswer([missingTarget]) : { status: 200, body: { ...FOX, version: 2, mapping } }
    })
    await user.click(within(itemNamed(await findRow('text_to_image'), 'Fox')).getByTestId('mgwf.workflow.reimport'))
    await user.upload(await screen.findByTestId('mgwf.import.file_input', {}, { timeout: 3_000 }), graphFile('t2i-replaced.json'))
    const dialog = await screen.findByTestId('mgwf.mapping.dialog', {}, { timeout: 3_000 })
    expect(sent(daemon, 'POST', '/workflows/wf-fox/replacement').map((request) => request.file?.name)).toEqual(['t2i-replaced.json'])
    const negative = fieldBlock(dialog, 'negative_prompt')
    expect(textOf(negative, 'mgwf.mapping.error')).toBe(mgwfText('mgwf.mapping.error.missing_target', { node: '7', input: 'text' }))
    expect(targetsOf(fieldBlock(dialog, 'prompt'))).toEqual([['6', 'text']])

    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.getByTestId('mgwf.mapping.dialog')).toBe(dialog)
    expect(textOf(negative, 'mgwf.mapping.error')).toBe(mgwfText('mgwf.mapping.error.missing_target', { node: '7', input: 'text' }))
    await removeTarget(user, negative, '7', 'text')
    await user.click(within(dialog).getByTestId('mgwf.import.save'))
    await waitFor(() => expect(screen.queryByTestId('mgwf.mapping.dialog')).toBeNull(), { timeout: 3_000 })
    const saved = sent(daemon, 'PATCH', '/workflows/wf-fox').at(-1)?.body as { replacementId: string; mapping: Mapping }
    expect(saved.replacementId).toBe('rep-1')
    expect(saved.mapping.negative_prompt ?? []).toEqual([])
    expect(saved.mapping.prompt).toEqual([['6', 'text']])
  })

  it('a cancelled Replace file does not leave the next dropped file replacing that workflow', async () => {
    const { daemon, user } = await session.openSection({ capabilities: withWorkflows(freshCapabilities(), 'text_to_image', [FOX]) })
    daemon.answer('POST /imports', { status: 200, body: importAnswer('t2i-basic.json', 'fox.json') })
    await user.click(within(itemNamed(await findRow('text_to_image'), 'Fox')).getByTestId('mgwf.workflow.reimport'))
    // The picker is dismissed: nothing is chosen. Then a file is dropped on the section.
    dropOn(await screen.findByTestId('mgwf.section'), [graphFile('t2i-basic.json', 'fox.json')])
    await screen.findByTestId('mgwf.mapping.dialog', {}, { timeout: 3_000 })
    expect(sent(daemon, 'POST', '/imports')).toHaveLength(1)
    expect(sent(daemon, 'POST', '/workflows/wf-fox/replacement')).toEqual([])
  })

  it('MGWF-C-048.1 the delete confirmation names the workflow; dismissing keeps it, accepting sends one DELETE and the row falls back to the default', async () => {
    const capabilities: WorkflowCapabilities = withWorkflows(freshCapabilities(), 'text_to_image', [FOX], 'wf-fox')
    const { daemon, user } = await session.openSection({ capabilities })
    daemon.answer('DELETE /workflows/wf-fox', () => {
      queueMicrotask(() => daemon.publishCapabilities(freshCapabilities(), 'workflows'))
      return { status: 200, body: {} }
    })
    const openConfirmation = async () => {
      await user.click(within(itemNamed(row('text_to_image'), 'Fox')).getByTestId('mgwf.workflow.delete'))
      return screen.findByTestId('mgwf.delete.dialog', {}, { timeout: 3_000 })
    }
    await findRow('text_to_image')
    const dialog = await openConfirmation()
    expect(normalised(dialog.textContent)).toContain(mgwfText('mgwf.delete.confirm', { name: 'Fox', mode: modeName('text_to_image') }))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('mgwf.delete.dialog')).toBeNull())
    expect(sent(daemon, 'DELETE', '/workflows/wf-fox')).toHaveLength(0)
    expect(activeName(row('text_to_image'))).toBe('Fox')

    await user.click(within(await openConfirmation()).getByTestId('mgwf.delete.accept'))
    await waitFor(() => expect(sent(daemon, 'DELETE', '/workflows/wf-fox')).toHaveLength(1))
    await waitFor(() => expect(() => itemNamed(row('text_to_image'), 'Fox')).toThrow(), { timeout: 3_000 })
    expect(activeName(row('text_to_image'))).toBe('TurboLLM text to image')
  })
})
