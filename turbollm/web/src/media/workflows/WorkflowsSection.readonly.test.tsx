// A browser whose credential lacks config:write sees the Workflows section read-only (SPEC-FEEDBACK SF-35, owner
// decision: rows and readiness shown, every write control absent, Check again and the edit read under config:write),
// so it can neither change nor ask to change anything (MGWF-C-070.1, MGWF-C-070.5). Selection by test ID only.
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shortenElementErrors } from '../../test/mgen-app'
import { downloadSet, fileLine, findRow, graphFile, itemNamed, row, section, textOf, withModels, withWorkflows, workflowsSession, writesSent } from '../../test/mgwf-ui-section'
import { DEFAULT_MODELS, freshCapabilities, importedWorkflow, MODES, mgwfText, modelsMissing, type WorkflowCapabilities } from '../../test/mgwf-spec'

vi.mock('../../screens/WorkspaceScreen', async () => (await import('../../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 20_000 })

const session = workflowsSession()
afterEach(() => session.close())

const WRITE_CONTROLS = [
  'mgwf.import.action',
  'mgwf.import.file_input',
  'mgwf.workflow.choose_active',
  'mgwf.workflow.edit',
  'mgwf.workflow.reimport',
  'mgwf.workflow.delete',
  'mgwf.row.models_download',
  'mgwf.row.models_remove',
  'mgwf.row.recheck',
  'mgwf.download.pause',
  'mgwf.download.resume',
  'mgwf.download.cancel',
  'mgwf.download.retry',
]

/** Every write control would show for an owner: an imported item, a downloadable set, removable models, a running set
 *  and a failed file. */
function everyControlScene(): WorkflowCapabilities {
  const t2iMissing = modelsMissing(['mgwf_base_xl.safetensors', 'checkpoints'])
  const i2vMissing = modelsMissing(...DEFAULT_MODELS.image_to_video.map((m): [string, string] => [m.name, m.folderKind]))
  const running = downloadSet([
    fileLine('image_to_video', 0, { received: 1_048_576 }),
    fileLine('image_to_video', 1, { state: 'failed', failure: 'network', received: 1_000 }),
    fileLine('image_to_video', 2, { state: 'paused', received: 1_000 }),
  ])
  const imported = withWorkflows(freshCapabilities({ text_to_image: t2iMissing, image_to_video: i2vMissing }), 'text_to_image', [
    importedWorkflow('text_to_image', 'wf-fox', 'Fox'),
  ])
  const downloadable = withModels(imported, 'text_to_image', { route: 'download' })
  const removable = withModels(downloadable, 'text_to_video', { removable: true })
  return withModels(removable, 'image_to_video', { route: 'download', download: running })
}

describe('Workflows section without config:write', () => {
  it('SF-35 MGWF-C-070.1 MGWF-C-070.5 rows and readiness show, no write control is rendered, and nothing but the capabilities read is requested', async () => {
    const { daemon } = await session.openSection({ capabilities: everyControlScene(), credential: 'remote_with_media', browser: 'remote' })
    for (const mode of MODES) await findRow(mode)
    expect(textOf(row('text_to_image'), 'mgwf.row.readiness')).toBe(mgwfText('mgwf.readiness.models_missing', { count: 1 }))
    expect(textOf(row('text_to_video'), 'mgwf.row.readiness')).toBe(mgwfText('mgwf.readiness.ready'))
    expect(itemNamed(row('text_to_image'), 'Fox')).toBeInTheDocument()
    expect(within(row('image_to_video')).getAllByTestId('mgwf.download.file')).toHaveLength(3)
    for (const control of WRITE_CONTROLS) expect(screen.queryAllByTestId(control), control).toHaveLength(0)

    const before = daemon.workflowRequests.length
    const file = graphFile('t2i-basic.json')
    fireEvent.drop(section(), { dataTransfer: { files: [file], items: [{ kind: 'file', type: file.type, getAsFile: () => file }], types: ['Files'] } })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.queryByTestId('mgwf.mapping.dialog')).toBeNull()
    expect(daemon.workflowRequests.slice(before)).toEqual([])
    expect(writesSent(daemon)).toEqual([])
    expect(daemon.workflowRequests.filter((request) => request.path.endsWith('/editable'))).toEqual([])
    expect(daemon.workflowRequests.every((request) => request.method === 'GET' && request.path.endsWith('/capabilities'))).toBe(true)
  })
})
