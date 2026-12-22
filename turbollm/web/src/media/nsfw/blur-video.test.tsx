// A blurred video neither plays nor shows its play control until revealed (checks.md flow:mgnb-video-blur, and the
// viewer half of flow:mgnb-blur-surfaces for a video). jsdom plays nothing, so "plays" is observed as calls to the media
// element's `play()`, counted from the moment the page opens; a video that autoplays is one whose element carries
// `autoplay` or whose page calls `play()` by itself. Runs the real app over the gallery daemon.
import { closeGalleryApp, findIn, openGalleryApp, openTab, tileOf } from '../../test/mggl-app'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { blurredWith, chatWithResults, inSurface, judged, reveal, unblurred } from '../../test/mgnb-scene'
import { NSFW_ON } from '../../test/mgnb-wire'

vi.setConfig({ testTimeout: 60_000 })

let plays: MockInstance<() => Promise<void>>

beforeEach(() => {
  plays = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
})

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const CHAT = '/workspace/chat/A'
const GALLERY = '/workspace/media'

async function openVideoChat(verdict: 'flagged' | 'safe') {
  return openGalleryApp(CHAT, { scene: { nsfw: NSFW_ON } }, (d) => chatWithResults(d, 'A', [{ id: 'vid', type: 'video', fields: judged(verdict) }]))
}

function videosIn(wrapper: HTMLElement): HTMLVideoElement[] {
  return [...wrapper.querySelectorAll('video')]
}

describe('a flagged video in the chat result card', () => {
  it('MGNB-C-004.1 shows blurred with Show in place of its play control, no native controls, no autoplay, and is never played by the page', async () => {
    const { tab } = await openVideoChat('flagged')
    const wrapper = await blurredWith(tab.root, 'card', 'vid', 'mgnb.overlay.flagged')
    expect(inSurface(wrapper, 'mgnb.video.play')).toBeNull()
    for (const video of videosIn(wrapper)) {
      expect(video.hasAttribute('controls'), 'native controls while blurred').toBe(false)
      expect(video.autoplay, 'autoplay while blurred').toBe(false)
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    expect(plays).not.toHaveBeenCalled()
  })

  it('MGNB-C-004.2 activating Show offers the play control, and the video plays unblurred when it is activated', async () => {
    const { tab } = await openVideoChat('flagged')
    await reveal(await blurredWith(tab.root, 'card', 'vid', 'mgnb.overlay.flagged'))
    const wrapper = await unblurred(tab.root, 'card', 'vid')
    const play = await waitFor(() => {
      const control = inSurface(wrapper, 'mgnb.video.play')
      if (!control) throw new Error('no mgnb.video.play after reveal')
      return control
    })
    expect(plays).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(play)
    })
    await waitFor(() => expect(plays).toHaveBeenCalledTimes(1))
    expect(plays.mock.contexts[0]).toBeInstanceOf(HTMLVideoElement)
    expect(wrapper.contains(plays.mock.contexts[0] as Node)).toBe(true)
  })

  it('MGNB-C-004 bd-012 control: a safe video shows its play control and no overlay', async () => {
    const { tab } = await openVideoChat('safe')
    const wrapper = await unblurred(tab.root, 'card', 'vid')
    expect(inSurface(wrapper, 'mgnb.video.play')).not.toBeNull()
  })
})

describe('a flagged video in the gallery', () => {
  it('MGNB-C-004.3 the flagged video\'s gallery thumbnail is blurred in a second tab', async () => {
    await openVideoChat('flagged')
    const gallery = await openTab(GALLERY)
    await blurredWith(gallery.root, 'tile', 'vid', 'mgnb.overlay.flagged')
  })

  it('MGNB-C-003.3 MGNB-C-004.1 the viewer shows the flagged video blurred without play, pause, seek, volume or native controls until revealed', async () => {
    const { tab } = await openGalleryApp(GALLERY, { scene: { nsfw: NSFW_ON } }, (d) => chatWithResults(d, 'A', [{ id: 'vid', type: 'video', fields: judged('flagged') }]))
    await waitFor(() => tileOf(tab.root, 'vid'), { timeout: 10_000 })
    fireEvent.click(tileOf(tab.root, 'vid'))
    const viewer = await findIn(tab.root, 'mggl.viewer')
    const wrapper = await blurredWith(viewer, 'viewer', 'vid', 'mgnb.overlay.flagged')
    for (const id of ['mggl.viewer.play', 'mggl.viewer.pause', 'mggl.viewer.seek', 'mggl.viewer.volume']) expect(within(viewer).queryByTestId(id), id).toBeNull()
    for (const video of videosIn(viewer)) expect(video.hasAttribute('controls')).toBe(false)
    await reveal(wrapper)
    await unblurred(viewer, 'viewer', 'vid')
    await waitFor(() => expect(within(viewer).queryByTestId('mggl.viewer.play')).not.toBeNull())
    expect(plays).not.toHaveBeenCalled()
  })
})
