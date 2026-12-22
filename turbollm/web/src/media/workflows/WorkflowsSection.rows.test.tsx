// The mode rows of Settings > Media generation > Workflows, driven through the real App over the workflow fake
// daemon and selected by test ID only (checks.md flow:mgwf-fresh-install-rows, -update-new-model,
// -default-row-controls, -readiness-comfy-stopped, -recheck-after-manual-copy, -choose-not-ready, -manual-placement,
// -imported-no-download). Every expected text comes from common.md's Strings table.
import { waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { placePageMarker, shortenElementErrors } from '../../test/mgen-app'
import {
  findRow,
  itemNamed,
  modeName,
  normalised,
  publishCapabilities,
  row,
  sent,
  textOf,
  withDefault,
  withModels,
  withWorkflows,
  workflowsSession,
} from '../../test/mgwf-ui-section'
import {
  DEFAULT_MODELS,
  defaultWorkflow,
  freshCapabilities,
  importedWorkflow,
  MODES,
  type Mode,
  mgwfText,
  modelsMissing,
  NOT_CHECKED,
  READY,
} from '../../test/mgwf-spec'

vi.mock('../../screens/WorkspaceScreen', async () => (await import('../../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 20_000 })

const session = workflowsSession()
afterEach(() => session.close())

const READY_TEXT = mgwfText('mgwf.readiness.ready')
const NOT_CHECKED_TEXT = mgwfText('mgwf.readiness.not_checked')
const ROW_IDS = MODES.map((mode) => `mgwf.row.${mode}`)

function activeLine(mode: Mode, version = 1): string {
  return mgwfText('mgwf.row.active', { name: defaultWorkflow(mode).name, version })
}

describe('Workflows section rows', () => {
  it('MGWF-C-001.1 a fresh install shows four rows, one per mode, each with its default active, marked Default, with readiness', async () => {
    await session.openSection({ capabilities: freshCapabilities() })
    for (const mode of MODES) {
      const shown = await findRow(mode)
      expect(normalised(shown.textContent), `${mode} row label`).toContain(modeName(mode))
      expect(textOf(shown, 'mgwf.row.active'), `${mode} active line`).toBe(activeLine(mode))
      expect(textOf(shown, 'mgwf.row.default_badge'), `${mode} badge`).toBe(mgwfText('mgwf.row.default_badge'))
      expect(textOf(shown, 'mgwf.row.readiness'), `${mode} readiness`).toBe(READY_TEXT)
    }
    const rows = [...document.querySelectorAll('[data-testid^="mgwf.row."]')].filter((element) => ROW_IDS.includes(element.getAttribute('data-testid') ?? ''))
    expect(rows).toHaveLength(4)
  })

  it('MGWF-C-001.2 each row shows the version of the read: a version 2 text to image default shows 2, the others 1', async () => {
    const capabilities = withDefault(freshCapabilities(), 'text_to_image', () => defaultWorkflow('text_to_image', READY, 2))
    await session.openSection({ capabilities })
    expect(textOf(await findRow('text_to_image'), 'mgwf.row.active')).toBe(activeLine('text_to_image', 2))
    for (const mode of MODES.filter((m) => m !== 'text_to_image')) expect(textOf(row(mode), 'mgwf.row.active'), mode).toBe(activeLine(mode, 1))
    const defaultItem = itemNamed(row('text_to_image'), defaultWorkflow('text_to_image').name)
    expect(textOf(defaultItem, 'mgwf.workflow.version')).toContain('2')
  })

  it('MGWF-C-002.3 MGWF-C-005.2 a default whose new version waits for a model reads models_missing listing it, shows the previous-version line and offers Download models', async () => {
    const waiting = { version: 2, readiness: modelsMissing(['mgwf_detail_lora.safetensors', 'loras']) }
    const updated = withModels(
      withDefault(freshCapabilities(), 'text_to_image', (current) => ({ ...current, waiting })),
      'text_to_image',
      { route: 'download' },
    )
    await session.openSection({ capabilities: updated })
    const t2i = await findRow('text_to_image')
    expect(textOf(t2i, 'mgwf.row.previous_version')).toBe(mgwfText('mgwf.row.previous_version', { previous: 1, new: 2 }))
    expect(normalised(t2i.textContent)).toContain(mgwfText('mgwf.readiness.models_missing', { count: 1 }))
    expect(normalised(t2i.textContent)).toContain('mgwf_detail_lora.safetensors')
    expect(within(t2i).getByTestId('mgwf.row.models_download')).toBeInTheDocument()
    for (const mode of MODES.filter((m) => m !== 'text_to_image')) expect(within(row(mode)).queryByTestId('mgwf.row.previous_version'), mode).toBeNull()
  })

  it('MGWF-C-002.3 negative: a version 2 default with no previous version in effect shows no previous-version line and reads models_missing', async () => {
    const fresh = withModels(
      withDefault(freshCapabilities(), 'text_to_image', () => defaultWorkflow('text_to_image', modelsMissing(['mgwf_detail_lora.safetensors', 'loras']), 2)),
      'text_to_image',
      { route: 'download' },
    )
    await session.openSection({ capabilities: fresh })
    const t2i = await findRow('text_to_image')
    expect(textOf(t2i, 'mgwf.row.readiness')).toBe(mgwfText('mgwf.readiness.models_missing', { count: 1 }))
    expect(within(t2i).queryByTestId('mgwf.row.previous_version')).toBeNull()
  })

  it('MGWF-C-003.1 no default workflow item renders an edit, reimport or delete element; the imported item renders all three', async () => {
    const capabilities = withWorkflows(freshCapabilities(), 'text_to_image', [importedWorkflow('text_to_image', 'wf-fox', 'Fox portrait')])
    await session.openSection({ capabilities })
    for (const mode of MODES) {
      const defaultItem = itemNamed(await findRow(mode), defaultWorkflow(mode).name)
      for (const control of ['mgwf.workflow.edit', 'mgwf.workflow.reimport', 'mgwf.workflow.delete']) {
        expect(within(defaultItem).queryByTestId(control), `${control} on the ${mode} default`).toBeNull()
      }
    }
    const imported = itemNamed(row('text_to_image'), 'Fox portrait')
    for (const control of ['mgwf.workflow.edit', 'mgwf.workflow.reimport', 'mgwf.workflow.delete']) {
      expect(within(imported).getByTestId(control), control).toBeInTheDocument()
    }
  })

  it('MGWF-C-010.4 MGWF-C-011.1 with ComfyUI stopped every workflow reads not_checked; a published readiness change updates the rows without a reload', async () => {
    const stopped = freshCapabilities({ text_to_image: NOT_CHECKED, text_to_video: NOT_CHECKED, image_to_image: NOT_CHECKED, image_to_video: NOT_CHECKED })
    const imported = [
      importedWorkflow('text_to_image', 'wf-a', 'Fox portrait', { readiness: NOT_CHECKED }),
      importedWorkflow('text_to_image', 'wf-b', 'Night city', { readiness: NOT_CHECKED }),
    ]
    const { daemon } = await session.openSection({ capabilities: withWorkflows(stopped, 'text_to_image', imported) })
    for (const mode of MODES) expect(textOf(await findRow(mode), 'mgwf.row.readiness'), mode).toBe(NOT_CHECKED_TEXT)
    for (const name of ['Fox portrait', 'Night city']) expect(textOf(itemNamed(row('text_to_image'), name), 'mgwf.workflow.readiness'), name).toBe(NOT_CHECKED_TEXT)

    const marker = placePageMarker()
    const shownSection = row('text_to_image').closest('[data-testid="mgwf.section"]')
    const ready = withWorkflows(freshCapabilities(), 'text_to_image', [
      importedWorkflow('text_to_image', 'wf-a', 'Fox portrait'),
      importedWorkflow('text_to_image', 'wf-b', 'Night city', { readiness: { state: 'nodes_missing', missingModels: [], missingNodes: ['MgwfUltraSharpen'], reason: null } }),
    ])
    await publishCapabilities(daemon, ready, 'readiness')
    await waitFor(() => expect(textOf(row('text_to_image'), 'mgwf.row.readiness')).toBe(READY_TEXT), { timeout: 3_000 })
    for (const mode of MODES) expect(textOf(row(mode), 'mgwf.row.readiness'), mode).toBe(READY_TEXT)
    expect(textOf(itemNamed(row('text_to_image'), 'Night city'), 'mgwf.workflow.readiness')).toBe(
      mgwfText('mgwf.readiness.nodes_missing', { nodes: 'MgwfUltraSharpen' }),
    )
    expect(marker.isConnected).toBe(true)
    expect(row('text_to_image').closest('[data-testid="mgwf.section"]')).toBe(shownSection)
  })

  it('MGWF-C-011.2 Check again sends one POST recheck, Enter on the focused control another, and the published result shows ready', async () => {
    const missing = freshCapabilities({ text_to_image: modelsMissing(['mgwf_base_xl.safetensors', 'checkpoints']) })
    const { daemon, user } = await session.openSection({ capabilities: missing })
    const t2i = await findRow('text_to_image')
    expect(textOf(t2i, 'mgwf.row.readiness')).toBe(mgwfText('mgwf.readiness.models_missing', { count: 1 }))
    expect(sent(daemon, 'POST', '/recheck')).toHaveLength(0)

    await user.click(within(t2i).getByTestId('mgwf.row.recheck'))
    await waitFor(() => expect(sent(daemon, 'POST', '/recheck')).toHaveLength(1))
    await publishCapabilities(daemon, freshCapabilities(), 'readiness')
    await waitFor(() => expect(textOf(row('text_to_image'), 'mgwf.row.readiness')).toBe(READY_TEXT), { timeout: 3_000 })

    const recheck = within(row('text_to_image')).getByTestId('mgwf.row.recheck')
    recheck.focus()
    expect(recheck).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(sent(daemon, 'POST', '/recheck')).toHaveLength(2))
  })

  it('MGWF-C-050.3 an imported workflow reading models_missing can be chosen: one PUT, the row names it active, and its readiness stays shown', async () => {
    const lora = importedWorkflow('text_to_image', 'wf-lora', 't2i-lora', { readiness: modelsMissing(['mgwf_detail_lora.safetensors', 'loras']) })
    const { daemon, user } = await session.openSection({ capabilities: withWorkflows(freshCapabilities(), 'text_to_image', [lora]) })
    const item = itemNamed(await findRow('text_to_image'), 't2i-lora')
    await user.click(within(item).getByTestId('mgwf.workflow.choose_active'))
    await waitFor(() => expect(sent(daemon, 'PUT', '/active/text_to_image')).toHaveLength(1))
    expect(sent(daemon, 'PUT', '/active/text_to_image')[0].body).toEqual({ workflowId: 'wf-lora' })
    await waitFor(() => expect(textOf(row('text_to_image'), 'mgwf.row.active')).toBe(mgwfText('mgwf.row.active', { name: 't2i-lora', version: 1 })), {
      timeout: 3_000,
    })
    expect(textOf(itemNamed(row('text_to_image'), 't2i-lora'), 'mgwf.workflow.readiness')).toBe(mgwfText('mgwf.readiness.models_missing', { count: 1 }))
  })

  it('MGWF-C-028.1 MGWF-C-028.2 when TurboLLM cannot place the files the row lists each file with folder and source and offers no download', async () => {
    const t2vMissing = modelsMissing(...DEFAULT_MODELS.text_to_video.map((m): [string, string] => [m.name, m.folderKind]))
    const manualFiles = DEFAULT_MODELS.text_to_video.map((m) => ({ name: m.name, folderKind: m.folderKind, source: `https://models.mgwf.test/text_to_video/${m.name}` }))
    const capabilities = withModels(
      withModels(freshCapabilities({ text_to_video: t2vMissing, text_to_image: modelsMissing(['mgwf_base_xl.safetensors', 'checkpoints']) }), 'text_to_video', {
        route: 'manual',
        manualReason: 'remote',
        manualFiles,
      }),
      'text_to_image',
      { route: 'download' },
    )
    await session.openSection({ capabilities })
    const t2v = await findRow('text_to_video')
    expect(within(t2v).queryByTestId('mgwf.row.models_download')).toBeNull()
    const list = within(t2v).getByTestId('mgwf.row.manual_list')
    expect(normalised(list.textContent)).toContain(mgwfText('mgwf.manual.title'))
    expect(normalised(list.textContent)).toContain(mgwfText('mgwf.manual.reason_remote'))
    const lines = within(list).getAllByTestId('mgwf.row.manual_file')
    expect(lines).toHaveLength(3)
    for (const [index, file] of manualFiles.entries()) {
      expect(normalised(lines[index].textContent)).toContain(mgwfText('mgwf.manual.file', { name: file.name, folder: file.folderKind }))
      expect(normalised(lines[index].textContent)).toContain(file.source)
    }
    expect(within(row('text_to_image')).getByTestId('mgwf.row.models_download')).toBeInTheDocument()
    expect(within(row('text_to_image')).queryByTestId('mgwf.row.manual_list')).toBeNull()
  })

  it('MGWF-C-030.1 an imported workflow with a missing model lists it with its folder under the imported reason and offers no download', async () => {
    const lora = importedWorkflow('text_to_image', 'wf-lora', 't2i-lora', { readiness: modelsMissing(['mgwf_detail_lora.safetensors', 'loras']) })
    await session.openSection({ capabilities: withWorkflows(freshCapabilities(), 'text_to_image', [lora]) })
    const t2i = await findRow('text_to_image')
    const item = itemNamed(t2i, 't2i-lora')
    expect(within(t2i).queryByTestId('mgwf.row.models_download')).toBeNull()
    const list = within(item).getByTestId('mgwf.row.manual_list')
    expect(normalised(list.textContent)).toContain(mgwfText('mgwf.manual.title'))
    expect(normalised(list.textContent)).toContain(mgwfText('mgwf.manual.reason_imported'))
    const lines = within(list).getAllByTestId('mgwf.row.manual_file')
    expect(lines.map((line) => normalised(line.textContent))).toEqual([mgwfText('mgwf.manual.file', { name: 'mgwf_detail_lora.safetensors', folder: 'loras' })])
  })
})
