// Blur never blocks a download or an export (checks.md flow:mgnb-download-unrevealed, flow:mgnb-export-unchanged, the
// browser parts). The blur wrapper does not gate the gallery's address routes: a blurred item downloads through the same
// short-lived address with no reveal first, and stays blurred. The bytes themselves are the daemon's (its own tests hash
// them against the stored file); here the page must ask for and hand over the address of the unrevealed item. Runs the
// real app over the gallery daemon.
import { closeGalleryApp, findIn, openGalleryApp, tileOf } from '../../test/mggl-app'
import { fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { blurredWith, chatWithResults, expectBlurred, judged, surfaceOf } from '../../test/mgnb-scene'
import { NSFW_ON } from '../../test/mgnb-wire'

vi.setConfig({ testTimeout: 60_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const addressRequests = (daemon: GalleryDaemon, purpose: string) =>
  daemon.galleryRequestsTo('POST', /^\/api\/v1\/media\/[^/]+\/address$/).filter((request) => (request.body as { purpose?: string } | null)?.purpose === purpose)

describe('downloading a blurred item', () => {
  it('MGNB-C-001.3 the viewer downloads a flagged, unrevealed image and video through their download addresses without a reveal, and they stay blurred', async () => {
    const { tab, daemon, savedLinks } = await openGalleryApp('/workspace/media', { scene: { nsfw: NSFW_ON } }, (d) =>
      chatWithResults(d, 'A', [
        { id: 'img', fields: judged('flagged') },
        { id: 'vid', type: 'video', fields: judged('flagged') },
      ]),
    )
    for (const id of ['img', 'vid']) {
      await waitFor(() => tileOf(tab.root, id), { timeout: 10_000 })
      fireEvent.click(tileOf(tab.root, id))
      const viewer = await findIn(tab.root, 'mggl.viewer')
      await blurredWith(viewer, 'viewer', id, 'mgnb.overlay.flagged')
      const saved = savedLinks.length
      fireEvent.click(within(viewer).getByTestId('mggl.viewer.download'))
      await waitFor(() => expect(addressRequests(daemon, 'download').filter((request) => request.path === `/api/v1/media/${id}/address`)).toHaveLength(1))
      await waitFor(() => expect(savedLinks.length).toBe(saved + 1))
      expect(savedLinks.at(-1)?.href).toMatch(/^\/api\/v1\/media-transfer\/tok-/)
      expectBlurred(surfaceOf(viewer, 'viewer', id) as HTMLElement, 'mgnb.overlay.flagged')
      fireEvent.click(within(viewer).getByTestId('mggl.viewer.close'))
    }
  })
})

describe('exporting a chat with blurred items', () => {
  it('MGNB-C-001.5 a with-media export of a chat whose flagged image and video are blurred is saved with no reveal first, and both stay blurred', async () => {
    const { tab, daemon, savedLinks } = await openGalleryApp('/workspace/chat/A', { scene: { nsfw: NSFW_ON } }, (d) => {
      chatWithResults(d, 'A', [
        { id: 'img', fields: judged('flagged') },
        { id: 'vid', type: 'video', fields: judged('flagged') },
      ])
      d.exportPlans.set('A', { files: 2, bytes: 3_000_000, entries: 3, archive_bytes: 3_002_000, decision: 'allowed' })
    })
    for (const id of ['img', 'vid']) await blurredWith(tab.root, 'card', id, 'mgnb.overlay.flagged')
    const user = userEvent.setup()
    await user.click(await waitFor(() => within(tab.root).getByTitle('Share or export this chat'), { timeout: 15_000 }))
    await user.click(await findIn(tab.root, 'chat.export.action'))
    const dialog = await findIn(tab.root, 'mggl.export.dialog')
    await user.click(within(dialog).getByTestId('mggl.export.include_media'))
    await user.click(within(dialog).getByTestId('mggl.export.start'))
    await waitFor(() => expect(savedLinks).toHaveLength(1))
    const exports = daemon.galleryRequestsTo('POST', /^\/api\/v1\/conversations\/A\/export-address$/)
    expect(exports.map((request) => (request.body as { include_media?: boolean }).include_media)).toEqual([true])
    for (const id of ['img', 'vid']) expectBlurred(surfaceOf(tab.root, 'card', id) as HTMLElement, 'mgnb.overlay.flagged')
  })
})
