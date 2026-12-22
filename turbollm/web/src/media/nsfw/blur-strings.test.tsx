// Every visible text of the blur overlay, the reveal and hide controls, the setting and the classifier state comes from
// an `mgnb.` string key (checks.md inspect:mgnb-strings-from-keys, MGNB-C-107). Runs the real app under the marker
// catalogue given through the parent's strings provider, which the plan's mgnb-strings.ts plugs into (plan section 2),
// then reads each element's text and accessible labels: once the marked spans and the filled-in values (a count, the
// media host's name, a prompt) are taken out, nothing may be left.
import { closeGalleryApp, findIn, openGalleryApp } from '../../test/mggl-app'
import { waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MgenStringsProvider } from '../mgen-strings'
import { chatOfForcedReplies, generationPart, renderingJob } from '../../test/mgch-card-scene'
import { pseudoLocalised, unmarkedText } from '../../test/mgen-spec-strings'
import { chatWithResults, findSurface, inSurface, judged, reveal, unblurred } from '../../test/mgnb-scene'
import { MGNB_STRINGS, markerCatalogue } from '../../test/mgnb-spec'
import { NSFW_ON, type NsfwStatusWire } from '../../test/mgnb-wire'

vi.setConfig({ testTimeout: 60_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const markers = (app: ReactNode) => <MgenStringsProvider catalogue={markerCatalogue()}>{app}</MgenStringsProvider>
const HOST = 'studio-pc'
const PROMPT = 'fox'

/** The words of `element` (text and accessible labels) outside the markers, once `allowed` values and numbers are out. */
function unmarkedWords(element: Element, allowed: string[] = []): string[] {
  const texts: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) texts.push(node.textContent ?? '')
    if (node instanceof Element) {
      for (const attribute of ['aria-label', 'title', 'alt']) {
        const value = node.getAttribute(attribute)
        if (value) texts.push(value)
      }
      for (const child of node.childNodes) walk(child)
    }
  }
  walk(element)
  let rest = unmarkedText(texts.join(' \n '))
  for (const value of [...allowed].sort((a, b) => b.length - a.length)) rest = rest.split(value).join(' ')
  rest = rest.replace(/\d+([.,]\d+)*/g, ' ').replace(/[,.:;()…]/g, ' ')
  return rest.split(/\s+/).filter((word) => word !== '')
}

/** Whether `element` shows the marked text of `key` (its placeholders filled or not). */
function showsKey(element: Element, key: string): boolean {
  const [head] = pseudoLocalised(MGNB_STRINGS[key]).split(/\{[a-z_]+\}/)
  return (element.textContent ?? '').includes(head) || [...element.querySelectorAll('[aria-label]'), element].some((node) => (node.getAttribute('aria-label') ?? '').includes(head))
}

function expectOnlyKeys(element: Element, keys: string[], allowed: string[] = []): void {
  for (const key of keys) expect(showsKey(element, key), `${element.getAttribute('data-testid')} shows ${key}`).toBe(true)
  expect(unmarkedWords(element, allowed), `${element.getAttribute('data-testid')} text outside mgnb. keys`).toEqual([])
}

describe('blur text comes from mgnb. string keys', () => {
  it('MGNB-C-013.4 the overlays of every verdict, Show and Hide again show no text outside the string-key markers', async () => {
    const { tab } = await openGalleryApp('/workspace/chat/A', { scene: { nsfw: NSFW_ON } }, (d) =>
      chatWithResults(d, 'A', [
        { id: 'f', prompt: PROMPT, fields: judged('flagged') },
        { id: 'u', prompt: PROMPT, fields: judged('unchecked', 'undecodable') },
        { id: 'n', prompt: PROMPT, fields: { verdict: 'pending' } },
      ]),
    markers)
    for (const [id, overlay] of [['f', 'mgnb.overlay.flagged'], ['u', 'mgnb.overlay.unchecked'], ['n', 'mgnb.overlay.pending']] as const) {
      const wrapper = await findSurface(tab.root, 'card', id)
      await waitFor(() => expect(inSurface(wrapper, 'mgnb.overlay.label')).not.toBeNull())
      expectOnlyKeys(wrapper, [overlay, 'mgnb.action.reveal', 'mgnb.a11y.hidden'], [PROMPT])
    }
    await reveal(await findSurface(tab.root, 'card', 'f'))
    const revealed = await unblurred(tab.root, 'card', 'f')
    expectOnlyKeys(inSurface(revealed, 'mgnb.action.hide') as HTMLElement, ['mgnb.action.hide'])
  })

  it('MGNB-C-013.4 a blurred preview frame shows no text outside the string-key markers', async () => {
    const { tab, daemon } = await openGalleryApp(
      '/workspace/chat/c1',
      { scene: { nsfw: NSFW_ON } },
      (d) => {
        chatOfForcedReplies(d, [generationPart({ jobId: 'J1', lastState: 'rendering' })])
        d.jobs.set('J1', renderingJob('J1', 1, 20, 5))
      },
      markers,
    )
    await daemon.emit('mgen.preview', { job: 'J1', seq: 1, mime: 'image/png', data: btoa('frame') })
    const wrapper = await findSurface(tab.root, 'preview', 'J1')
    await waitFor(() => expect(inSurface(wrapper, 'mgnb.overlay.label')).not.toBeNull())
    expectOnlyKeys(inSurface(wrapper, 'mgnb.overlay.label') as HTMLElement, ['mgnb.overlay.preview'])
    expectOnlyKeys(inSurface(wrapper, 'mgnb.action.reveal') as HTMLElement, ['mgnb.action.reveal'])
  })

  const states: [string, NsfwStatusWire, string[]][] = [
    ['off', { blur: false, classifier: { state: 'off', count: null, machine: null, forwarded: false } }, ['mgnb.settings.classifier_state', 'mgnb.state.off', 'mgnb.settings.blur_help']],
    ['ready', NSFW_ON, ['mgnb.settings.classifier_state', 'mgnb.state.ready', 'mgnb.settings.blur_help']],
    ['checking', { blur: true, classifier: { state: 'checking', count: 1200, machine: null, forwarded: false } }, ['mgnb.settings.classifier_state', 'mgnb.state.checking']],
    ['unavailable', { blur: true, classifier: { state: 'unavailable', count: null, machine: null, forwarded: false } }, ['mgnb.settings.classifier_state', 'mgnb.state.unavailable']],
    ['forwarded', { blur: true, classifier: { state: 'ready', count: null, machine: HOST, forwarded: true } }, ['mgnb.settings.classifier_state_host', 'mgnb.state.ready', 'mgnb.settings.blur_help_forwarded']],
    ['unreachable', { blur: true, classifier: { state: 'unreachable', count: null, machine: HOST, forwarded: true } }, ['mgnb.settings.classifier_state_host', 'mgnb.state.unreachable', 'mgnb.settings.blur_help_forwarded']],
  ]

  for (const [name, nsfw, keys] of states) {
    it(`MGNB-C-013.4 the switch, its help and the ${name} state line show no text outside the string-key markers`, async () => {
      const forwarding = nsfw.classifier.forwarded ? { forwarding: { machine: HOST } } : {}
      const { tab } = await openGalleryApp('/settings?section=media_generation', { ...forwarding, scene: { nsfw } }, () => {}, markers)
      const section = await findIn(tab.root, 'mgen.settings.section', 15_000)
      const parts = await waitFor(() => ['mgnb.settings.blur', 'mgnb.settings.blur_help', 'mgnb.settings.classifier_state'].map((id) => within(section).getByTestId(id)), { timeout: 3_000 })
      const switchLabel = parts[0].closest('label') ?? parts[0]
      expectOnlyKeys(switchLabel, ['mgnb.settings.blur'])
      for (const part of parts.slice(1)) expect(unmarkedWords(part, [HOST])).toEqual([])
      const together = `${parts[1].textContent} ${parts[2].textContent}`
      for (const key of keys.filter((key) => key !== 'mgnb.settings.blur')) {
        expect(together.includes(pseudoLocalised(MGNB_STRINGS[key]).split(/\{[a-z_]+\}/)[0]), `shows ${key}`).toBe(true)
      }
    })
  }
})
