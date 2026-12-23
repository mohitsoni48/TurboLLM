// TSUP-C-042 characterisation (flow:tsup-toast-in-app, before the toast host moves into the app shell): in a remote
// browser whose credential lacks config write, toggling the blur switch hands the daemon's forbidden refusal to the
// toast API exactly once, the switch stays off and the daemon's setting is unchanged. It observes the toast call
// rather than mounting a toast host of its own, so it holds before and after the move without being a second host
// around the app (TSUP-C-042.3).
import { closeGalleryApp, findIn, openGalleryApp } from '../../test/mggl-app'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from '../../components/ui/sonner'
import { focusTarget } from '../../test/mgen-a11y'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { NEW_ELEMENT_MS } from '../../test/mgnb-scene'
import { NSFW_OFF } from '../../test/mgnb-wire'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const SETTINGS = '/settings?section=media_generation'

function isChecked(control: HTMLElement): boolean {
  return control instanceof HTMLInputElement ? control.checked : control.getAttribute('aria-checked') === 'true'
}

function blurWrites(daemon: GalleryDaemon): unknown[] {
  return daemon
    .requestsTo('PATCH', /^\/api\/v1\/settings$/)
    .map((request) => (request.body as { mediaGeneration?: { blurNsfw?: unknown } } | null)?.mediaGeneration?.blurNsfw)
    .filter((value) => value !== undefined)
}

describe('the refused blur setting write (characterisation)', () => {
  it('TSUP-C-042 characterisation: MGNB-C-002.4 the refusal reaches the toast API once, the switch stays off and the setting is unchanged', async () => {
    const shownErrors = vi.spyOn(toast, 'error')
    const opened = await openGalleryApp(SETTINGS, { credential: 'remote_with_media', browser: 'remote', scene: { nsfw: NSFW_OFF } }, () => {})
    const section = await findIn(opened.tab.root, 'mgen.settings.section', 15_000)
    const control = focusTarget(await waitFor(() => within(section).getByTestId('mgnb.settings.blur'), { timeout: NEW_ELEMENT_MS }))
    expect(isChecked(control)).toBe(false)

    await act(async () => {
      fireEvent.click(control)
    })

    await waitFor(() => expect(blurWrites(opened.daemon)).toEqual([true]))
    await waitFor(() => expect(shownErrors).toHaveBeenCalledTimes(1))
    expect(String(shownErrors.mock.calls[0]?.[0])).toMatch(/forbidden/i)
    expect(isChecked(control)).toBe(false)
    expect(opened.daemon.media.scene.nsfw.blur).toBe(false)
  })
})
