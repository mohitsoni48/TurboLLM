// Settings > Media generation's blur switch, its help and the classifier state line (checks.md flow:mgnb-setting-default,
// contract:mgnb-setting-write-capability (browser part), a11y:mgnb-reveal-keyboard (switch part),
// flow:mgnb-classifier-state-host, flow:mgnb-classifier-unavailable (state part), flow:mgnb-classifier-state-forwarding).
// Runs the real app's Settings screen over the gallery daemon (plan section 2, BlurSetting.tsx in the parent's
// MediaGenerationSection; section 5.1, `status.nsfw` and `mgnb.state`). The switch's checked state comes from the media
// status, not the settings read (SB-3).
import { closeGalleryApp, findIn, openGalleryApp, placePageMarker } from '../../test/mggl-app'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Toaster } from '../../components/ui/sonner'
import { focusablesIn, focusTarget, tabUntilFocused } from '../../test/mgen-a11y'
import type { GalleryDaemon, GalleryDaemonOptions } from '../../test/mggl-gallery-daemon'
import { NEW_ELEMENT_MS } from '../../test/mgnb-scene'
import { blurText, localeCount } from '../../test/mgnb-spec'
import { NSFW_OFF, NSFW_ON, type NsfwStatusWire } from '../../test/mgnb-wire'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const SETTINGS = '/settings?section=media_generation'
const HOST = 'studio-pc'

/** Opens Settings > Media generation with `nsfw` as the daemon's status, and waits for the parent's section. */
async function openSettings(nsfw: NsfwStatusWire, options: GalleryDaemonOptions = {}, wrap?: (app: ReactNode) => ReactNode) {
  const opened = await openGalleryApp(SETTINGS, { ...options, scene: { ...options.scene, nsfw } }, () => {}, wrap)
  const section = await findIn(opened.tab.root, 'mgen.settings.section', 15_000)
  return { ...opened, section }
}

function text(element: Element | null): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** The switch control a user operates: the element with the test ID, or the focusable control inside it. */
async function blurSwitch(section: HTMLElement): Promise<HTMLElement> {
  const marked = await waitFor(() => within(section).getByTestId('mgnb.settings.blur'), { timeout: NEW_ELEMENT_MS })
  return focusTarget(marked)
}

function isChecked(control: HTMLElement): boolean {
  return control instanceof HTMLInputElement ? control.checked : control.getAttribute('aria-checked') === 'true'
}

async function stateLine(section: HTMLElement): Promise<HTMLElement> {
  return waitFor(() => within(section).getByTestId('mgnb.settings.classifier_state'), { timeout: NEW_ELEMENT_MS })
}

/** The host line `mgnb.settings.classifier_state` with `stateKey`'s text. */
function hostLine(stateKey: string, values: Record<string, string> = {}): string {
  return blurText('mgnb.settings.classifier_state', { state: blurText(stateKey, values) })
}

/** The forwarding device's line naming the media host. */
function forwardedLine(stateKey: string, values: Record<string, string> = {}): string {
  return blurText('mgnb.settings.classifier_state_host', { machine: HOST, state: blurText(stateKey, values) })
}

function blurWrites(daemon: GalleryDaemon): unknown[] {
  return daemon
    .requestsTo('PATCH', /^\/api\/v1\/settings$/)
    .map((request) => (request.body as { mediaGeneration?: { blurNsfw?: unknown } } | null)?.mediaGeneration?.blurNsfw)
    .filter((value) => value !== undefined)
}

const nsfw = (blur: boolean, classifier: Partial<NsfwStatusWire['classifier']>): NsfwStatusWire => ({
  blur,
  classifier: { state: 'off', count: null, machine: null, forwarded: false, ...classifier },
})

describe('the blur switch', () => {
  it('MGNB-C-002.1 on a fresh install the switch reads Blur NSFW results, is off, and carries its help text', async () => {
    const { section, daemon } = await openSettings(NSFW_OFF)
    const marked = await waitFor(() => within(section).getByTestId('mgnb.settings.blur'), { timeout: NEW_ELEMENT_MS })
    expect(focusTarget(marked)).toHaveAccessibleName(blurText('mgnb.settings.blur'))
    expect(isChecked(focusTarget(marked))).toBe(false)
    expect(text(within(section).getByTestId('mgnb.settings.blur_help'))).toBe(blurText('mgnb.settings.blur_help'))
    expect(blurWrites(daemon)).toEqual([])
  })

  it('MGNB-C-013.3 the switch is named Blur NSFW results, exposes its checked state and toggles with Space, as the settings write shows', async () => {
    const { section, daemon } = await openSettings(NSFW_OFF)
    const control = await blurSwitch(section)
    expect(control).toHaveAccessibleName(blurText('mgnb.settings.blur'))
    expect(['switch', 'checkbox']).toContain(control.getAttribute('role') ?? (control instanceof HTMLInputElement ? control.type : ''))
    const user = userEvent.setup()
    await tabUntilFocused(user, control)
    await user.keyboard(' ')
    await waitFor(() => expect(blurWrites(daemon)).toEqual([true]))
    await waitFor(() => expect(isChecked(control)).toBe(true))
    await user.keyboard(' ')
    await waitFor(() => expect(blurWrites(daemon)).toEqual([true, false]))
    await waitFor(() => expect(isChecked(control)).toBe(false))
  })

  it('MGNB-C-002.4 in a remote browser whose credential lacks config write, toggling the switch is refused, it stays off and the refusal is shown', async () => {
    const withToaster = (app: ReactNode) => (
      <>
        {app}
        <Toaster />
      </>
    )
    const { section, daemon } = await openSettings(NSFW_OFF, { credential: 'remote_with_media', browser: 'remote' }, withToaster)
    const control = await blurSwitch(section)
    expect(isChecked(control)).toBe(false)
    await act(async () => {
      fireEvent.click(control)
    })
    await waitFor(() => expect(blurWrites(daemon)).toEqual([true]))
    await waitFor(() => expect(document.body.textContent ?? '').toMatch(/forbidden/i))
    expect(isChecked(control)).toBe(false)
    expect(daemon.media.scene.nsfw.blur).toBe(false)
  })
})

describe('the classifier state line on a device that runs its own jobs', () => {
  it('MGNB-C-012.3 with the setting off and no forwarding device asking, the line reads off', async () => {
    const { section } = await openSettings(NSFW_OFF)
    expect(text(await stateLine(section))).toBe(hostLine('mgnb.state.off'))
  })

  it('MGNB-C-012.1 with a working classifier, the setting on and nothing left, the line reads ready', async () => {
    const { section } = await openSettings(NSFW_ON)
    expect(text(await stateLine(section))).toBe(hostLine('mgnb.state.ready'))
  })

  it('MGNB-C-012.2 MGNB-C-009.4 with the classifier model missing or failing its checksum and the setting on, the line reads unavailable', async () => {
    const { section } = await openSettings(nsfw(true, { state: 'unavailable' }))
    expect(text(await stateLine(section))).toBe(hostLine('mgnb.state.unavailable'))
  })

  it('MGNB-C-012.4 right after turning on with 1,200 unjudged items the line reads checking with 1,200 left, the count falls without a reload, then it reads ready', async () => {
    const { section, daemon } = await openSettings(NSFW_OFF)
    const marker = placePageMarker()
    const line = await stateLine(section)
    await daemon.setNsfw(nsfw(true, { state: 'checking', count: 1200 }))
    await waitFor(() => expect(text(line)).toBe(hostLine('mgnb.state.checking', { count: localeCount(1200, 'en-US') })), { timeout: 2_000 })
    const seen = [1200]
    for (const left of [1199, 600, 1]) {
      await daemon.setNsfw(nsfw(true, { state: 'checking', count: left }))
      await waitFor(() => expect(text(line)).toBe(hostLine('mgnb.state.checking', { count: localeCount(left, 'en-US') })), { timeout: 2_000 })
      seen.push(left)
    }
    expect(seen).toEqual([...seen].sort((a, b) => b - a))
    expect(text(section)).not.toContain('%')
    await daemon.setNsfw(NSFW_ON)
    await waitFor(() => expect(text(line)).toBe(hostLine('mgnb.state.ready')), { timeout: 2_000 })
    expect(marker.isConnected).toBe(true)
  })

  it('MGNB-C-012.4 in de-DE the count left reads 1.200, formatted by the locale, with no percent sign in the section', async () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('de-DE')
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE'])
    const { section } = await openSettings(nsfw(true, { state: 'checking', count: 1200 }))
    const line = await stateLine(section)
    expect(text(line)).toBe(hostLine('mgnb.state.checking', { count: localeCount(1200, 'de-DE') }))
    expect(localeCount(1200, 'de-DE')).toBe('1.200')
    expect(text(section)).not.toContain('%')
  })

  it('MGNB-C-002.2 MGNB-C-012.3 MGNB-C-012.1 turning the switch on in Settings moves the line from off to ready without a reload', async () => {
    const { section } = await openSettings(NSFW_OFF)
    const marker = placePageMarker()
    const control = await blurSwitch(section)
    const line = await stateLine(section)
    expect(text(line)).toBe(hostLine('mgnb.state.off'))
    await act(async () => {
      fireEvent.click(control)
    })
    await waitFor(() => expect(text(line)).toBe(hostLine('mgnb.state.ready')), { timeout: 2_000 })
    expect(isChecked(control)).toBe(true)
    expect(marker.isConnected).toBe(true)
  })
})

describe('the classifier state line on a forwarding device', () => {
  const forwarding: GalleryDaemonOptions = { forwarding: { machine: HOST } }

  it('MGNB-C-012.5 the line names the media host with the host\'s state and count, the help reads the forwarded text, and only the device\'s own switch is a control', async () => {
    const { section } = await openSettings(nsfw(true, { state: 'checking', count: 37, machine: HOST, forwarded: true }), forwarding)
    const line = await stateLine(section)
    expect(text(line)).toBe(forwardedLine('mgnb.state.checking', { count: localeCount(37) }))
    expect(text(within(section).getByTestId('mgnb.settings.blur_help'))).toBe(blurText('mgnb.settings.blur_help_forwarded', { machine: HOST }))
    expect(focusablesIn(line), 'the state line holds no control').toEqual([])
    const blurControls = focusablesIn(section).filter((control) => {
      const name = `${control.getAttribute('aria-label') ?? ''} ${text(control.closest('label'))} ${text(control)}`
      return name.includes(HOST) || /nsfw|classifier|check/i.test(name)
    })
    expect(blurControls).toEqual([await blurSwitch(section)])
  })

  it('MGNB-C-012.5 the host\'s off state is shown as the host\'s, naming it', async () => {
    const { section } = await openSettings(nsfw(true, { state: 'off', machine: HOST, forwarded: true }), forwarding)
    expect(text(await stateLine(section))).toBe(forwardedLine('mgnb.state.off'))
  })

  it('MGNB-C-012.6 while the media host cannot be reached the line reads unreachable naming it, and the host\'s state again after the link returns, without a reload', async () => {
    const { section, daemon } = await openSettings(nsfw(true, { state: 'ready', machine: HOST, forwarded: true }), forwarding)
    const marker = placePageMarker()
    const line = await stateLine(section)
    expect(text(line)).toBe(forwardedLine('mgnb.state.ready'))
    await daemon.cutLink()
    await daemon.setNsfw(nsfw(true, { state: 'unreachable', machine: HOST, forwarded: true }))
    await waitFor(() => expect(text(line)).toBe(forwardedLine('mgnb.state.unreachable', { machine: HOST })), { timeout: 2_000 })
    await daemon.restoreLink()
    await daemon.setNsfw(nsfw(true, { state: 'ready', machine: HOST, forwarded: true }))
    await waitFor(() => expect(text(line)).toBe(forwardedLine('mgnb.state.ready')), { timeout: 2_000 })
    expect(marker.isConnected).toBe(true)
  })
})
