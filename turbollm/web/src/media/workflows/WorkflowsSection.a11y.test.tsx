// Keyboard, labels, focus and announcements of the Workflows section, its mapping step and its confirmations
// (checks.md a11y:mgwf-keyboard-and-labels, a11y:mgwf-confirmation-focus, a11y:mgwf-download-announcements), on the
// parent's browser-driver parts for jsdom (mgen-a11y.ts): Tab walks, accessible names, the axe scan and the live
// region log. Selection by test ID only.
import { act, screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { accessibilityViolations, describeElement, focusablesIn, focusTarget, recordAnnouncements, tabUntilFocused } from '../../test/mgen-a11y'
import { shortenElementErrors } from '../../test/mgen-app'
import { wholePercent } from '../../test/mgen-spec-strings'
import type { WorkflowDaemon } from '../../test/mgwf-fake-daemon'
import {
  downloadEvent,
  downloadOffer,
  downloadSet,
  fileLine,
  findRow,
  graphFile,
  importAnswer,
  itemNamed,
  modeName,
  openMappingStep,
  publishCapabilities,
  publishDownload,
  removalOffer,
  row,
  section,
  showsSize,
  textOf,
  withModels,
  withWorkflows,
  workflowsSession,
} from '../../test/mgwf-ui-section'
import { DEFAULT_MODELS, freshCapabilities, importedWorkflow, type Mode, mgwfText, modelsMissing, type WorkflowCapabilities } from '../../test/mgwf-spec'

vi.mock('../../screens/WorkspaceScreen', async () => (await import('../../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 40_000 })

const session = workflowsSession()
afterEach(() => session.close())

function missingSet(mode: Mode): WorkflowCapabilities {
  const missing = modelsMissing(...DEFAULT_MODELS[mode].map((m): [string, string] => [m.name, m.folderKind]))
  return withModels(freshCapabilities({ [mode]: missing }), mode, { route: 'download' })
}

/** One imported workflow, a models_missing text to video default and removable text to image models. */
function keyboardScene(): WorkflowCapabilities {
  return withModels(withWorkflows(missingSet('text_to_video'), 'text_to_image', [importedWorkflow('text_to_image', 'wf-fox', 'Fox')]), 'text_to_image', { removable: true })
}

/** Every focusable control reached by Tab and named; returns the controls checked. */
async function expectReachableAndNamed(user: UserEvent, controls: Element[]): Promise<void> {
  for (const control of controls) {
    const target = focusTarget(control)
    await tabUntilFocused(user, target, 250)
    expect(target, describeElement(control)).toHaveAccessibleName(/\S/)
  }
}

async function startDownload(user: UserEvent, daemon: WorkflowDaemon, mode: Mode): Promise<void> {
  await user.click(within(row(mode)).getByTestId('mgwf.row.models_download'))
  await user.click(within(await screen.findByTestId('mgwf.confirm.dialog', {}, { timeout: 3_000 })).getByTestId('mgwf.confirm.accept'))
  await waitFor(() => expect(daemon.workflowRequests.some((r) => r.method === 'POST' && r.path.endsWith(`/models/${mode}/downloads`))).toBe(true))
  await waitFor(() => expect(screen.queryByTestId('mgwf.confirm.dialog')).toBeNull())
}

describe('Workflows section accessibility', () => {
  it('MGWF-C-072.1 every control of the section is reached by Tab and named, each row is named with its readiness, and the scan finds no unlabeled control', async () => {
    const { user } = await session.openSection({ capabilities: keyboardScene() })
    const t2i = await findRow('text_to_image')
    const fox = itemNamed(t2i, 'Fox')
    const controls = [
      screen.getByTestId('mgwf.import.action'),
      within(fox).getByTestId('mgwf.workflow.choose_active'),
      within(fox).getByTestId('mgwf.workflow.edit'),
      within(fox).getByTestId('mgwf.workflow.reimport'),
      within(fox).getByTestId('mgwf.workflow.delete'),
      within(t2i).getByTestId('mgwf.row.models_remove'),
      within(t2i).getByTestId('mgwf.row.recheck'),
      within(row('text_to_video')).getByTestId('mgwf.row.models_download'),
    ]
    await expectReachableAndNamed(user, controls)
    expect(row('text_to_video')).toHaveAccessibleName(new RegExp(mgwfText('mgwf.readiness.models_missing', { count: 3 })))
    expect(row('text_to_image')).toHaveAccessibleName(new RegExp(mgwfText('mgwf.readiness.ready')))
    expect(await accessibilityViolations(section())).toEqual([])
  })

  it('MGWF-C-072.1 every control of the mapping step is reached by Tab and named, and the scan finds no unlabeled control', async () => {
    const { daemon, user } = await session.openSection({ capabilities: freshCapabilities() })
    const dialog = await openMappingStep(user, daemon, graphFile('t2i-basic.json'), importAnswer('t2i-basic.json', 't2i-basic.json'), 'text_to_image')
    const named = ['mgwf.import.mode', 'mgwf.import.name', 'mgwf.import.save'].map((id) => within(dialog).getByTestId(id))
    const perField = ['mgwf.mapping.target.remove', 'mgwf.mapping.add_target', 'mgwf.range.min', 'mgwf.range.max', 'mgwf.range.default'].flatMap((id) => within(dialog).queryAllByTestId(id))
    expect(perField.length).toBeGreaterThan(8)
    for (const control of focusablesIn(dialog)) expect(control, describeElement(control)).toHaveAccessibleName(/\S/)
    await expectReachableAndNamed(user, [...named, ...perField])
    expect(await accessibilityViolations(dialog)).toEqual([])
  })

  it('MGWF-C-072.2 Enter moves focus into the download confirmation, Tab stays inside, and Escape returns focus to Download models', async () => {
    const { user } = await session.openSection({
      capabilities: missingSet('text_to_video'),
      answers: { 'GET /models/text_to_video/offer': { status: 200, body: downloadOffer('text_to_video') } },
    })
    const download = focusTarget(within(await findRow('text_to_video')).getByTestId('mgwf.row.models_download'))
    act(() => download.focus())
    await user.keyboard('{Enter}')
    const dialog = await screen.findByTestId('mgwf.confirm.dialog', {}, { timeout: 3_000 })
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    for (let press = 0; press < 6; press++) {
      await user.tab()
      expect(dialog.contains(document.activeElement), `Tab ${press + 1} left the dialog for ${describeElement(document.activeElement ?? document.body)}`).toBe(true)
    }
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('mgwf.confirm.dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(focusTarget(within(row('text_to_video')).getByTestId('mgwf.row.models_download'))))
  })

  it('MGWF-C-072.4 the removal confirmation returns focus to Remove downloaded models, and a finished removal is announced once, politely, with the freed size', async () => {
    const offer = removalOffer('text_to_image')
    const { user } = await session.openSection({
      capabilities: withModels(freshCapabilities(), 'text_to_image', { removable: true }),
      answers: {
        'GET /models/text_to_image/removal': { status: 200, body: offer },
        'POST /models/text_to_image/removal': { status: 200, body: { deleted: offer.files.map((f) => f.path), freed: offer.total } },
      },
    })
    const removeControl = () => focusTarget(within(row('text_to_image')).getByTestId('mgwf.row.models_remove'))
    await findRow('text_to_image')
    const log = recordAnnouncements(section())
    act(() => removeControl().focus())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByTestId('mgwf.remove.dialog').contains(document.activeElement)).toBe(true), { timeout: 3_000 })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(removeControl()))

    await user.keyboard('{Enter}')
    const accept = focusTarget(await screen.findByTestId('mgwf.remove.accept', {}, { timeout: 3_000 }))
    act(() => accept.focus())
    await user.keyboard('{Enter}')
    await screen.findByTestId('mgwf.remove.result', {}, { timeout: 3_000 })
    await new Promise((resolve) => setTimeout(resolve, 300))
    log.stop()
    const removals = log.announcements.filter((a) => showsSize(a.text, offer.total))
    expect(removals, JSON.stringify(log.announcements)).toHaveLength(1)
    expect(removals[0].politeness).toBe('polite')
  })

  it('MGWF-C-072.3 a full download is announced once politely at start and once at finish, and never for progress', async () => {
    const { daemon, user } = await session.openSection({
      capabilities: missingSet('text_to_video'),
      answers: {
        'GET /models/text_to_video/offer': { status: 200, body: downloadOffer('text_to_video') },
        'POST /models/text_to_video/downloads': { status: 202, body: { started: DEFAULT_MODELS.text_to_video.map((m) => m.name) } },
      },
    })
    await findRow('text_to_video')
    const log = recordAnnouncements(section())
    await startDownload(user, daemon, 'text_to_video')
    const files = (fraction: number) => DEFAULT_MODELS.text_to_video.map((model, index) => fileLine('text_to_video', index, { received: Math.floor(model.bytes * fraction) }))
    await publishDownload(daemon, downloadEvent('text_to_video', downloadSet(files(0), 'downloading', 0)))
    await waitFor(() => expect(within(row('text_to_video')).getAllByTestId('mgwf.download.file')).toHaveLength(3), { timeout: 3_000 })
    await waitFor(() => expect(log.announcements).toHaveLength(1), { timeout: 3_000 })

    for (let step = 1; step <= 20; step++) {
      const percent = step * 4.5
      await publishDownload(daemon, downloadEvent('text_to_video', downloadSet(files(percent / 100), 'downloading', percent)))
      await waitFor(() => expect(textOf(row('text_to_video'), 'mgwf.row.set_progress')).toContain(wholePercent(percent)), { timeout: 3_000 })
    }
    expect(log.announcements, JSON.stringify(log.announcements)).toHaveLength(1)

    const verified = DEFAULT_MODELS.text_to_video.map((model, index) => fileLine('text_to_video', index, { state: 'verified', received: model.bytes }))
    await publishDownload(daemon, downloadEvent('text_to_video', downloadSet(verified, 'done', 100)))
    await publishCapabilities(daemon, freshCapabilities(), 'models')
    await within(row('text_to_video')).findByTestId('mgwf.row.download_done', {}, { timeout: 3_000 })
    expect(textOf(row('text_to_video'), 'mgwf.row.download_done')).toBe(mgwfText('mgwf.download.done', { mode: modeName('text_to_video') }))
    await new Promise((resolve) => setTimeout(resolve, 300))
    log.stop()
    expect(log.announcements, JSON.stringify(log.announcements)).toHaveLength(2)
    expect(log.announcements.every((a) => a.politeness === 'polite')).toBe(true)
    expect(log.announcements[1].text).toContain(mgwfText('mgwf.download.done', { mode: modeName('text_to_video') }))
  })

  it('MGWF-C-072.3 a file failing its checksum is announced once, politely, with its reason', async () => {
    const { daemon, user } = await session.openSection({
      capabilities: missingSet('text_to_image'),
      answers: {
        'GET /models/text_to_image/offer': { status: 200, body: downloadOffer('text_to_image') },
        'POST /models/text_to_image/downloads': { status: 202, body: { started: ['mgwf_base_xl.safetensors'] } },
      },
    })
    await findRow('text_to_image')
    const log = recordAnnouncements(section())
    await startDownload(user, daemon, 'text_to_image')
    await publishDownload(daemon, downloadEvent('text_to_image', downloadSet([fileLine('text_to_image', 0, { received: 1_048_576 })])))
    await waitFor(() => expect(log.announcements).toHaveLength(1), { timeout: 3_000 })
    const failed = fileLine('text_to_image', 0, { state: 'failed', received: 0, failure: 'checksum', bytesPerSec: 0 })
    await publishDownload(daemon, downloadEvent('text_to_image', downloadSet([failed], 'failed', 0)))
    const reason = mgwfText('mgwf.download.checksum', { name: 'mgwf_base_xl.safetensors' })
    await waitFor(() => expect(textOf(row('text_to_image'), 'mgwf.download.status')).toContain(reason), { timeout: 3_000 })
    await new Promise((resolve) => setTimeout(resolve, 300))
    log.stop()
    const failures = log.announcements.filter((a) => a.text.includes(reason))
    expect(failures, JSON.stringify(log.announcements)).toHaveLength(1)
    expect(failures[0].politeness).toBe('polite')
    expect(log.announcements).toHaveLength(2)
  })
})
