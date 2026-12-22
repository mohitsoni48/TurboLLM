// Export chat asks first with media off, shows what the media option would carry or why it cannot, refuses a
// with-media export the credential, the media host or the archive limits do not allow while offering the text-only
// export, and saves every export through a short-lived address handed to the browser's download manager, named in the
// page's time zone (checks.md flow:mggl-export-dialog, contract:mggl-export-hidden-branch (MGGL-C-030.4),
// flow:mggl-metadata-notice (MGGL-C-021.2), contract:mggl-permission-denied (MGGL-C-010.2),
// flow:mggl-export-host-unreachable, flow:mggl-export-limits, flow:mggl-web-export-download; plan SB-21, SF-5). Runs the
// real app at the chat over the gallery daemon (plan section 2, transfer/ExportDialog, useChatExport; section 5,
// export plan and export address).
import { anywhere, closeGalleryApp, findIn, openGalleryApp } from '../../../test/mggl-app'
import { waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExportPlanSeed, GalleryDaemon, GalleryDaemonOptions } from '../../../test/mggl-gallery-daemon'
import { galleryText, localeCount, localeSize, MGGL_VALUES, normalisedText } from '../../../test/mggl-spec'
import { conversationMessages, T0 } from '../../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const pageTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
const TWO_IMAGES: ExportPlanSeed = { files: 2, bytes: 6_000_000, entries: 3, archive_bytes: 6_002_000, decision: 'allowed' }

async function openChatWithPlan(plan: ExportPlanSeed | null, options: GalleryDaemonOptions = {}, chatId = 'B') {
  return openGalleryApp(`/workspace/chat/${chatId}`, options, (d: GalleryDaemon) => {
    d.addChat(chatId, 'Trip ideas', T0, conversationMessages(chatId, 4))
    if (plan) d.exportPlans.set(chatId, plan)
  })
}

/** Opens Export chat from the chat header's share menu and waits for the dialog. */
async function openExportDialog(root: HTMLElement): Promise<HTMLElement> {
  const user = userEvent.setup()
  await user.click(await waitFor(() => within(root).getByTitle('Share or export this chat'), { timeout: 15_000 }))
  await user.click(await findIn(root, 'chat.export.action'))
  return findIn(root, 'mggl.export.dialog')
}

const exportAddresses = (d: GalleryDaemon) => d.galleryRequestsTo('POST', /^\/api\/v1\/conversations\/[^/]+\/export-address$/)
const option = (dialog: HTMLElement) => within(dialog).getByTestId('mggl.export.include_media')
const isOn = (control: HTMLElement) => (control instanceof HTMLInputElement ? control.checked : control.getAttribute('aria-checked') === 'true')
const isOff = (control: HTMLElement) => !isOn(control)
const cannotTurnOn = (control: HTMLElement) => (control as HTMLInputElement).disabled || control.getAttribute('aria-disabled') === 'true' || control.hasAttribute('data-disabled')

describe('the export dialog', () => {
  it('MGGL-C-030.1 the dialog opens with include media off, also right after an export made with it on', async () => {
    const { tab, daemon, savedLinks } = await openChatWithPlan(TWO_IMAGES)
    let dialog = await openExportDialog(tab.root)
    expect(normalisedText(dialog)).toContain(galleryText('mggl.export.title'))
    expect(isOff(option(dialog))).toBe(true)
    await userEvent.setup().click(option(dialog))
    expect(isOn(option(dialog))).toBe(true)
    await userEvent.setup().click(within(dialog).getByTestId('mggl.export.start'))
    await waitFor(() => expect(savedLinks).toHaveLength(1))
    expect((exportAddresses(daemon)[0].body as { include_media?: boolean }).include_media).toBe(true)
    await waitFor(() => expect(anywhere('mggl.export.dialog')).toBeNull())
    dialog = await openExportDialog(tab.root)
    expect(isOff(option(dialog))).toBe(true)
  })

  it('MGGL-C-030.2 for a chat with two generated images of 3 MB each the option\'s detail shows 2 files and about 6 MB', async () => {
    const { tab, daemon } = await openChatWithPlan(TWO_IMAGES)
    const dialog = await openExportDialog(tab.root)
    await waitFor(() =>
      expect(normalisedText(within(dialog).getByTestId('mggl.export.include_media_detail'))).toBe(
        galleryText('mggl.export.include_media_detail', { count: localeCount(2), size: localeSize(6_000_000) }),
      ),
    )
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/conversations\/B\/export-plan$/).length).toBeGreaterThan(0)
  })

  it('MGGL-C-030.4 with one image on the shown branch and one on a regenerated-away branch, the detail shows 1 file and that image\'s size', async () => {
    const { tab } = await openChatWithPlan({ files: 1, bytes: 3_000_000, entries: 2, archive_bytes: 3_001_000, decision: 'allowed' })
    const dialog = await openExportDialog(tab.root)
    await waitFor(() =>
      expect(normalisedText(within(dialog).getByTestId('mggl.export.include_media_detail'))).toBe(
        galleryText('mggl.export.include_media_detail', { count: localeCount(1), size: localeSize(3_000_000) }),
      ),
    )
  })

  it('MGGL-C-030.3 for a chat with no generated media the option cannot be turned on, even by keyboard, and says so', async () => {
    const { tab } = await openChatWithPlan(null)
    const dialog = await openExportDialog(tab.root)
    await waitFor(() => expect(normalisedText(within(dialog).getByTestId('mggl.export.no_media'))).toBe(galleryText('mggl.export.no_media')))
    expect(cannotTurnOn(option(dialog))).toBe(true)
    option(dialog).focus()
    await userEvent.setup().keyboard(' ')
    expect(isOff(option(dialog))).toBe(true)
  })

  it('MGGL-C-021.2 the export dialog of a chat with generated media shows the metadata notice; one without media does not', async () => {
    const withMedia = await openChatWithPlan(TWO_IMAGES)
    const dialog = await openExportDialog(withMedia.tab.root)
    await waitFor(() => expect(normalisedText(within(dialog).getByTestId('mggl.export.metadata_notice'))).toBe(galleryText('mggl.metadata_notice')))
    closeGalleryApp()
    const without = await openChatWithPlan(null, {}, 'C')
    const plain = await openExportDialog(without.tab.root)
    await waitFor(() => within(plain).getByTestId('mggl.export.no_media'))
    expect(within(plain).queryByTestId('mggl.export.metadata_notice')).toBeNull()
  })
})

describe('saving an export', () => {
  it('MGGL-W-002.4 a with-media export is saved by the browser\'s download manager from its export address, never read into the page', async () => {
    const { tab, daemon, savedLinks } = await openChatWithPlan(TWO_IMAGES)
    const dialog = await openExportDialog(tab.root)
    await userEvent.setup().click(option(dialog))
    const objectUrls = vi.mocked(URL.createObjectURL).mock.calls.length
    await userEvent.setup().click(within(dialog).getByTestId('mggl.export.start'))
    await waitFor(() => expect(savedLinks).toHaveLength(1))
    expect(savedLinks[0].href).toMatch(/^\/api\/v1\/media-transfer\/export-/)
    expect(savedLinks[0].download).not.toBeNull()
    const body = exportAddresses(daemon)[0].body as { include_media?: boolean; tz?: string }
    expect(body).toMatchObject({ include_media: true, tz: pageTimeZone() })
    expect(vi.mocked(URL.createObjectURL).mock.calls.length).toBe(objectUrls)
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media-transfer\//)).toHaveLength(0)
  })

  it('MGGL-C-031.1 SB-21 a text-only export through the dialog is named in the page\'s time zone: it asks for an export address with the page\'s zone, not the UTC-named download', async () => {
    const { tab, daemon, savedLinks } = await openChatWithPlan(TWO_IMAGES)
    const dialog = await openExportDialog(tab.root)
    await userEvent.setup().click(within(dialog).getByTestId('mggl.export.start'))
    await waitFor(() => expect(savedLinks).toHaveLength(1))
    expect(exportAddresses(daemon).map((r) => r.body)).toEqual([expect.objectContaining({ include_media: false, tz: pageTimeZone() })])
    expect(daemon.requests.filter((r) => /\/conversations\/B\/export$/.test(r.path))).toHaveLength(0)
  })
})

describe('with-media exports that cannot be made', () => {
  async function startWithMedia(root: HTMLElement): Promise<HTMLElement> {
    const dialog = await openExportDialog(root)
    const control = option(dialog)
    if (!cannotTurnOn(control)) await userEvent.setup().click(control)
    const start = within(dialog).getByTestId('mggl.export.start')
    if (!(start as HTMLButtonElement).disabled) await userEvent.setup().click(start)
    return dialog
  }

  it('MGGL-C-035.1 MGGL-C-035.2 with the media host offline the export names the machine and saves nothing; export without media then saves the text-only file', async () => {
    const { tab, daemon, savedLinks } = await openChatWithPlan({ ...TWO_IMAGES, decision: 'host_unreachable', machine: 'studio-pc' })
    const dialog = await startWithMedia(tab.root)
    await waitFor(() => expect(normalisedText(within(dialog).getByTestId('mggl.export.message'))).toBe(galleryText('mggl.export.host_unreachable', { machine: 'studio-pc' })))
    expect(savedLinks).toHaveLength(0)
    const without = within(dialog).getByTestId('mggl.export.without_media')
    expect(normalisedText(without)).toBe(galleryText('mggl.export.without_media'))
    await userEvent.setup().click(without)
    await waitFor(() => expect(savedLinks).toHaveLength(1))
    expect(exportAddresses(daemon).at(-1)?.body).toMatchObject({ include_media: false })
  })

  it('MGGL-C-036.2 MGGL-C-036.4 media over value:mggl.import.max_bytes show the too-large text with both limits and save nothing; export without media then saves the text-only file', async () => {
    const { tab, daemon, savedLinks } = await openChatWithPlan({
      files: 3,
      bytes: 4_831_838_208,
      entries: 4,
      archive_bytes: 4_831_840_000,
      decision: 'too_large',
      max_bytes: MGGL_VALUES.importMaxBytes,
      max_entries: MGGL_VALUES.importMaxEntries,
    })
    const dialog = await startWithMedia(tab.root)
    await waitFor(() =>
      expect(normalisedText(within(dialog).getByTestId('mggl.export.message'))).toBe(
        galleryText('mggl.export.too_large', { size: localeSize(MGGL_VALUES.importMaxBytes), count: localeCount(MGGL_VALUES.importMaxEntries) }),
      ),
    )
    expect(savedLinks).toHaveLength(0)
    await userEvent.setup().click(within(dialog).getByTestId('mggl.export.without_media'))
    await waitFor(() => expect(savedLinks).toHaveLength(1))
    expect(exportAddresses(daemon).at(-1)?.body).toMatchObject({ include_media: false })
  })

  it('MGGL-C-036.3 more generated items than fit in value:mggl.import.max_entries show the too-large text', async () => {
    const { tab, savedLinks } = await openChatWithPlan({
      files: 1000,
      bytes: 1_000_000,
      entries: 1001,
      archive_bytes: 1_200_000,
      decision: 'too_large',
      max_bytes: MGGL_VALUES.importMaxBytes,
      max_entries: MGGL_VALUES.importMaxEntries,
    })
    const dialog = await startWithMedia(tab.root)
    await waitFor(() =>
      expect(normalisedText(within(dialog).getByTestId('mggl.export.message'))).toBe(
        galleryText('mggl.export.too_large', { size: localeSize(MGGL_VALUES.importMaxBytes), count: localeCount(MGGL_VALUES.importMaxEntries) }),
      ),
    )
    expect(savedLinks).toHaveLength(0)
  })

  it('MGGL-C-010.2 a credential without media:generate is refused the with-media export, and the text-only export still works', async () => {
    const { tab, daemon, savedLinks } = await openChatWithPlan({ ...TWO_IMAGES, decision: 'permission_denied' }, { credential: 'remote_without_media', browser: 'remote' })
    let dialog = await startWithMedia(tab.root)
    await waitFor(() =>
      expect(normalisedText(within(dialog).getByTestId('mggl.export.message'))).toContain(galleryText('mgen.error.permission_denied', { capability: 'media:generate' })),
    )
    expect(savedLinks).toHaveLength(0)
    if (!anywhere('mggl.export.dialog')) dialog = await openExportDialog(tab.root)
    if (isOn(option(dialog))) await userEvent.setup().click(option(dialog))
    await userEvent.setup().click(within(dialog).getByTestId('mggl.export.start'))
    await waitFor(() => expect(savedLinks).toHaveLength(1))
    expect(exportAddresses(daemon).at(-1)?.body).toMatchObject({ include_media: false })
  })
})
