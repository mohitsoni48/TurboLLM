// Removing the model files TurboLLM downloaded for a mode's default, from its row: the confirmation listing the files
// from the daemon's removal offer with the shared marks and the kept note, nothing sent on Cancel or Escape, one POST
// on Remove with the freed size the daemon reports, and when the control is offered at all (checks.md
// flow:mgwf-remove-models, -remove-not-offered). Selection by test ID only.
import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shortenElementErrors } from '../../test/mgen-app'
import {
  downloadSet,
  fileLine,
  findRow,
  modeName,
  normalised,
  removalOffer,
  row,
  sent,
  showsSize,
  textOf,
  withModels,
  workflowsSession,
} from '../../test/mgwf-ui-section'
import { DEFAULT_MODELS, freshCapabilities, mgwfPattern, mgwfText, modelsMissing, type WorkflowCapabilities } from '../../test/mgwf-spec'

vi.mock('../../screens/WorkspaceScreen', async () => (await import('../../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 20_000 })

const session = workflowsSession()
afterEach(() => session.close())

const OFFER = removalOffer('text_to_video')
/** One listed file was deleted by hand before Remove (MGWF-C-031.9): the daemon frees only the other two. */
const FREED = OFFER.files[0].bytes + OFFER.files[1].bytes

function downloadedVideoModes(): WorkflowCapabilities {
  return withModels(withModels(freshCapabilities(), 'text_to_video', { removable: true }), 'image_to_video', { removable: true })
}

async function sectionWithRemoval() {
  const opened = await session.openSection({
    capabilities: downloadedVideoModes(),
    answers: {
      'GET /models/text_to_video/removal': { status: 200, body: OFFER },
      'POST /models/text_to_video/removal': { status: 200, body: { deleted: OFFER.files.slice(0, 2).map((f) => f.path), freed: FREED } },
    },
  })
  await findRow('text_to_video')
  return opened
}

describe('removing downloaded models', () => {
  it('MGWF-C-031.1 MGWF-C-031.6 the confirmation lists each downloaded file with size and folder, marks the files another mode uses, states the total and the kept note', async () => {
    const { daemon, user } = await sectionWithRemoval()
    await user.click(within(row('text_to_video')).getByTestId('mgwf.row.models_remove'))
    const dialog = await screen.findByTestId('mgwf.remove.dialog', {}, { timeout: 3_000 })
    expect(sent(daemon, 'GET', '/models/text_to_video/removal')).toHaveLength(1)
    expect(normalised(dialog.textContent)).toContain(mgwfText('mgwf.remove.title', { mode: modeName('text_to_video') }))
    const lines = within(dialog).getAllByTestId('mgwf.remove.file')
    expect(lines).toHaveLength(3)
    for (const [index, file] of OFFER.files.entries()) {
      const line = normalised(lines[index].textContent)
      expect(line).toContain(file.name)
      expect(line).toContain(file.folderKind)
      expect(showsSize(line, file.bytes), `${file.name} size in "${line}"`).toBe(true)
      const shared = within(lines[index]).queryByTestId('mgwf.remove.shared')
      if (file.sharedWith.length > 0) {
        expect(normalised(shared?.textContent), file.name).toBe(mgwfText('mgwf.remove.shared', { modes: modeName('image_to_video') }))
      } else {
        expect(shared, file.name).toBeNull()
      }
    }
    expect(OFFER.files.filter((file) => file.sharedWith.length > 0).map((file) => file.name)).toEqual([
      DEFAULT_MODELS.text_to_video[1].name,
      DEFAULT_MODELS.text_to_video[2].name,
    ])
    const total = textOf(dialog, 'mgwf.remove.total')
    expect(total).toMatch(mgwfPattern('mgwf.remove.total'))
    expect(showsSize(total, OFFER.total), total).toBe(true)
    expect(textOf(dialog, 'mgwf.remove.kept_note')).toBe(mgwfText('mgwf.remove.kept_note'))
  })

  it('MGWF-C-031.2 Cancel and Escape close the confirmation and send no removal', async () => {
    const { daemon, user } = await sectionWithRemoval()
    await user.click(within(row('text_to_video')).getByTestId('mgwf.row.models_remove'))
    await user.click(within(await screen.findByTestId('mgwf.remove.dialog', {}, { timeout: 3_000 })).getByTestId('mgwf.remove.decline'))
    await waitFor(() => expect(screen.queryByTestId('mgwf.remove.dialog')).toBeNull())
    await user.click(within(row('text_to_video')).getByTestId('mgwf.row.models_remove'))
    await screen.findByTestId('mgwf.remove.dialog', {}, { timeout: 3_000 })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('mgwf.remove.dialog')).toBeNull())
    expect(sent(daemon, 'POST', '/models/text_to_video/removal')).toHaveLength(0)
  })

  it('MGWF-C-031.3 MGWF-C-031.9 Remove sends one POST and the result shows the size the daemon actually freed', async () => {
    const { daemon, user } = await sectionWithRemoval()
    await user.click(within(row('text_to_video')).getByTestId('mgwf.row.models_remove'))
    await user.click(within(await screen.findByTestId('mgwf.remove.dialog', {}, { timeout: 3_000 })).getByTestId('mgwf.remove.accept'))
    await waitFor(() => expect(sent(daemon, 'POST', '/models/text_to_video/removal')).toHaveLength(1))
    const result = normalised((await screen.findByTestId('mgwf.remove.result', {}, { timeout: 3_000 })).textContent)
    expect(result).toMatch(mgwfPattern('mgwf.remove.done'))
    expect(showsSize(result, FREED), `freed size in "${result}"`).toBe(true)
    expect(showsSize(result, OFFER.total), `the listed total in "${result}"`).toBe(false)
  })

  it('MGWF-C-031.8 no remove control when TurboLLM downloaded nothing for the mode or while its set downloads', async () => {
    const downloading = downloadSet([fileLine('image_to_video', 0, { received: 1_048_576 })])
    const missing = modelsMissing(...DEFAULT_MODELS.image_to_video.map((m): [string, string] => [m.name, m.folderKind]))
    const capabilities = withModels(
      withModels(withModels(freshCapabilities({ image_to_video: missing }), 'text_to_video', { removable: true }), 'image_to_video', {
        removable: true,
        route: 'download',
        download: downloading,
      }),
      'text_to_image',
      { removable: false },
    )
    await session.openSection({ capabilities })
    expect(within(await findRow('text_to_image')).queryByTestId('mgwf.row.models_remove')).toBeNull()
    expect(within(row('image_to_video')).getAllByTestId('mgwf.download.file')).toHaveLength(1)
    expect(within(row('image_to_video')).queryByTestId('mgwf.row.models_remove')).toBeNull()
    expect(within(row('text_to_video')).getByTestId('mgwf.row.models_remove')).toBeInTheDocument()
  })
})
