// Changes pushed while items are shown update them in place, without a reload (checks.md flow:mgnb-setting-live-toggle,
// flow:mgnb-pending-updates-in-place, flow:mgnb-judge-timeout and flow:mgnb-classifier-unavailable (browser parts),
// flow:mgnb-backlog-order (labels), flow:mgnb-forward-verdict and flow:mgnb-forward-judge-request (the forwarding
// device's browser), flow:mgnb-web-tabs). Runs the real app over the gallery daemon; the daemon's side is its events:
// `mgnb.state` for a setting or classifier change and `media.verdict` for a final verdict (plan section 5.2), applied by
// lib/mgnb-stream.ts. Every check keeps a page-lifetime marker, so an update made by reloading fails.
import { closeGalleryApp, findIn, openGalleryApp, openTab, placePageMarker } from '../../test/mggl-app'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusTarget } from '../../test/mgen-a11y'
import type { GalleryDaemon, GalleryDaemonOptions } from '../../test/mggl-gallery-daemon'
import { blurredWith, chatWithResults, expectBlurred, expectUnblurred, judged, LIVE_UPDATE_MS, reveal, surfaceOf, unblurred } from '../../test/mgnb-scene'
import { blurText } from '../../test/mgnb-spec'
import { NSFW_OFF, NSFW_ON, type NsfwStatusWire } from '../../test/mgnb-wire'

vi.setConfig({ testTimeout: 60_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const CHAT = '/workspace/chat/A'
const GALLERY = '/workspace/media'
const HOST = 'studio-pc'

async function openChat(nsfw: NsfwStatusWire, prepare: (daemon: GalleryDaemon) => void, options: GalleryDaemonOptions = {}) {
  return openGalleryApp(CHAT, { ...options, scene: { ...options.scene, nsfw } }, prepare)
}

/** Waits until `surface` of `id` in `root` passes `check`, within the live update time. */
function soon(root: HTMLElement, surface: 'card' | 'tile', id: string, check: (wrapper: HTMLElement) => void): Promise<void> {
  return waitFor(
    () => {
      const wrapper = surfaceOf(root, surface, id)
      if (!wrapper) throw new Error(`no mgnb.surface.${surface} for ${id}`)
      check(wrapper)
    },
    { timeout: LIVE_UPDATE_MS },
  )
}

const forwardedNsfw = (blur: boolean, state: NsfwStatusWire['classifier']['state'] = 'ready'): NsfwStatusWire => ({
  blur,
  classifier: { state, count: null, machine: HOST, forwarded: true },
})

describe('the setting changes every open screen at once', () => {
  /** Items F flagged, U unchecked and N never judged in chat A (tab B1), and the gallery in tab B2, setting off. */
  async function openLiveToggle() {
    const opened = await openChat(NSFW_OFF, (d) =>
      chatWithResults(d, 'A', [
        { id: 'F', fields: judged('flagged') },
        { id: 'U', fields: judged('unchecked', 'classifier_unavailable') },
        { id: 'N', fields: { verdict: 'pending' } },
      ]),
    )
    const gallery = await openTab(GALLERY)
    for (const id of ['F', 'U', 'N']) await unblurred(opened.tab.root, 'card', id)
    for (const id of ['F', 'U', 'N']) await unblurred(gallery.root, 'tile', id)
    return { ...opened, chat: opened.tab, gallery, marker: placePageMarker() }
  }

  it('MGNB-C-002.2 turning the setting on blurs a flagged item in an open chat and an open gallery within 2 s, without a reload', async () => {
    const { daemon, chat, gallery, marker } = await openLiveToggle()
    await daemon.setNsfw(NSFW_ON)
    await soon(chat.root, 'card', 'F', (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.flagged'))
    await soon(gallery.root, 'tile', 'F', (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.flagged'))
    expect(marker.isConnected).toBe(true)
  })

  it('MGNB-C-002.7 turning the setting on blurs a never-judged item at once with Checking, before any verdict arrives', async () => {
    const { daemon, chat, marker } = await openLiveToggle()
    await daemon.setNsfw(NSFW_ON)
    await soon(chat.root, 'card', 'N', (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.pending'))
    expect(daemon.items.get('N')?.verdict).toBe('pending')
    expect(marker.isConnected).toBe(true)
  })

  it('MGNB-C-002.3 turning the setting off removes every blur and overlay in both tabs within 2 s, without a reload', async () => {
    const { daemon, chat, gallery, marker } = await openLiveToggle()
    await daemon.setNsfw(NSFW_ON)
    await soon(chat.root, 'card', 'U', (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.unchecked'))
    await daemon.setNsfw(NSFW_OFF)
    for (const id of ['F', 'U', 'N']) {
      await soon(chat.root, 'card', id, expectUnblurred)
      await soon(gallery.root, 'tile', id, expectUnblurred)
    }
    expect([...document.querySelectorAll('[data-mgnb-blurred="true"]')]).toEqual([])
    expect(marker.isConnected).toBe(true)
  })
})

describe('a verdict that arrives updates the item in place', () => {
  it('MGNB-C-007.4 a new result shows Checking while pending, then unblurs within 2 s of its safe verdict, without a reload', async () => {
    const { tab, daemon } = await openChat(NSFW_ON, (d) => chatWithResults(d, 'A', [{ id: 'one', fields: { verdict: 'pending' } }]))
    const marker = placePageMarker()
    await blurredWith(tab.root, 'card', 'one', 'mgnb.overlay.pending')
    await daemon.judge('one', 'safe')
    await soon(tab.root, 'card', 'one', expectUnblurred)
    expect(marker.isConnected).toBe(true)
  })

  it('MGNB-C-007.5 a pending result whose verdict becomes flagged changes its label to May contain sensitive content and stays blurred', async () => {
    const { tab, daemon } = await openChat(NSFW_ON, (d) => chatWithResults(d, 'A', [{ id: 'two', fields: { verdict: 'pending' } }]))
    const marker = placePageMarker()
    await blurredWith(tab.root, 'card', 'two', 'mgnb.overlay.pending')
    await daemon.judge('two', 'flagged')
    await soon(tab.root, 'card', 'two', (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.flagged'))
    expect(marker.isConnected).toBe(true)
  })

  it('MGNB-C-001.2 MGNB-C-007.2 a result still pending when its job ended shows Could not be checked once its verdict becomes unchecked with reason timeout', async () => {
    const { tab, daemon } = await openChat(NSFW_ON, (d) => chatWithResults(d, 'A', [{ id: 'slow', fields: { verdict: 'pending' } }]))
    await blurredWith(tab.root, 'card', 'slow', 'mgnb.overlay.pending')
    expect(daemon.jobs.get('job-slow')?.state).toBe('done')
    await daemon.judge('slow', 'unchecked', 'timeout')
    await soon(tab.root, 'card', 'slow', (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.unchecked'))
  })

  it('MGNB-C-007.1 MGNB-C-012.2 with the classifier unavailable the state line reads unavailable and a new image judged unchecked is blurred with Could not be checked and offers Show', async () => {
    const unavailable: NsfwStatusWire = { blur: true, classifier: { state: 'unavailable', count: null, machine: null, forwarded: false } }
    const { tab, daemon } = await openChat(unavailable, (d) => chatWithResults(d, 'A', [{ id: 'new', fields: { verdict: 'pending' } }]))
    const settings = await openTab('/settings?section=media_generation')
    const line = await waitFor(() => within(settings.root).getByTestId('mgnb.settings.classifier_state'), { timeout: 3_000 })
    expect((line.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe(blurText('mgnb.settings.classifier_state', { state: blurText('mgnb.state.unavailable') }))
    await daemon.judge('new', 'unchecked', 'classifier_unavailable')
    await soon(tab.root, 'card', 'new', (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.unchecked'))
  })

  it('MGNB-C-010.8 after the setting is turned on, three never-judged items each show Checking until their own verdict arrives, newest first', async () => {
    const { tab, daemon } = await openChat(NSFW_OFF, (d) =>
      chatWithResults(d, 'A', [
        { id: 'X1', fields: { verdict: 'pending' } },
        { id: 'X2', fields: { verdict: 'pending' } },
        { id: 'X3', fields: { verdict: 'pending' } },
      ]),
    )
    await daemon.setNsfw({ blur: true, classifier: { state: 'checking', count: 3, machine: null, forwarded: false } })
    for (const id of ['X1', 'X2', 'X3']) await soon(tab.root, 'card', id, (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.pending'))
    const verdicts: [string, 'safe' | 'flagged'][] = [
      ['X3', 'flagged'],
      ['X2', 'safe'],
      ['X1', 'flagged'],
    ]
    for (const [index, [id, verdict]] of verdicts.entries()) {
      await daemon.judge(id, verdict)
      await soon(tab.root, 'card', id, verdict === 'safe' ? expectUnblurred : (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.flagged'))
      for (const [waiting] of verdicts.slice(index + 1)) expectBlurred(surfaceOf(tab.root, 'card', waiting) as HTMLElement, 'mgnb.overlay.pending')
    }
  })
})

describe('on a forwarding device', () => {
  const forwarding: GalleryDaemonOptions = { forwarding: { machine: HOST } }

  it('MGNB-C-011.1 MGNB-C-011.2 a forwarded item pending on the host shows Checking on the forwarding device, then May contain sensitive content within 2 s of the host\'s verdict, without a reload', async () => {
    const { tab, daemon } = await openChat(forwardedNsfw(true), (d) => chatWithResults(d, 'A', [{ id: 'fwd', fields: { verdict: 'pending' } }]), forwarding)
    const marker = placePageMarker()
    await blurredWith(tab.root, 'card', 'fwd', 'mgnb.overlay.pending')
    await daemon.judge('fwd', 'flagged')
    await soon(tab.root, 'card', 'fwd', (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.flagged'))
    expect(marker.isConnected).toBe(true)
  })

  it('MGNB-C-011.4 turning the forwarding device\'s setting on while its host cannot be reached shows its unjudged items with Checking, and their verdicts after the link returns', async () => {
    const { tab, daemon } = await openChat(
      forwardedNsfw(false),
      (d) =>
        chatWithResults(d, 'A', [
          { id: 'f1', fields: { verdict: 'pending' } },
          { id: 'f2', fields: { verdict: 'pending' } },
        ]),
      forwarding,
    )
    const marker = placePageMarker()
    await daemon.cutLink()
    await daemon.setNsfw(forwardedNsfw(true, 'unreachable'))
    for (const id of ['f1', 'f2']) await soon(tab.root, 'card', id, (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.pending'))
    await daemon.restoreLink()
    await daemon.setNsfw(forwardedNsfw(true))
    await daemon.judge('f1', 'flagged')
    await daemon.judge('f2', 'safe')
    await soon(tab.root, 'card', 'f1', (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.flagged'))
    await soon(tab.root, 'card', 'f2', expectUnblurred)
    expect(marker.isConnected).toBe(true)
  })
})

describe('two tabs and a remote browser on one daemon', () => {
  it('MGNB-W-001.1 turning the setting on in another browser\'s Settings blurs a flagged item in an open local tab within 2 s, without a reload', async () => {
    const { tab: local } = await openChat(NSFW_OFF, (d) => chatWithResults(d, 'A', [{ id: 'A1', fields: judged('flagged') }]))
    await unblurred(local.root, 'card', 'A1')
    const marker = placePageMarker()
    const remote = await openTab('/settings?section=media_generation')
    const section = await findIn(remote.root, 'mgen.settings.section', 15_000)
    const control = focusTarget(await waitFor(() => within(section).getByTestId('mgnb.settings.blur'), { timeout: 3_000 }))
    await act(async () => {
      fireEvent.click(control)
    })
    await soon(local.root, 'card', 'A1', (wrapper) => expectBlurred(wrapper, 'mgnb.overlay.flagged'))
    expect(marker.isConnected).toBe(true)
  })

  it('MGNB-W-001.2 MGNB-C-006.4 revealing an item in one tab leaves it blurred in a second tab', async () => {
    const { tab: first } = await openChat(NSFW_ON, (d) => chatWithResults(d, 'A', [{ id: 'A1', fields: judged('flagged') }]))
    const second = await openTab(CHAT)
    await reveal(await blurredWith(first.root, 'card', 'A1', 'mgnb.overlay.flagged'))
    await unblurred(first.root, 'card', 'A1')
    await blurredWith(second.root, 'card', 'A1', 'mgnb.overlay.flagged')
  })
})
