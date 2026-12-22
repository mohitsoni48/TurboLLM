// The scenes and surface reads of the nsfw-blur web checks (checks.md, "Blurred" and "Unblurred" of the pass rules), on
// the gallery daemon (mggl-gallery-daemon.ts), which answers the chat, gallery, composer and settings routes from one
// store. A blur wrapper is found by its test ID (`mgnb.surface.<surface>`) and its item attribute (`data-media-id`, or
// `data-job-id` for a preview); its test hook is `data-mgnb-blurred` (seam plan, section 5.6). The overlay, reveal, hide
// and play controls are read inside one wrapper. jsdom renders no CSS filter, so the pixel half of "Blurred" is
// observed in the browser by e2e/mgnb-card-blur.spec.ts.
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { expect } from 'vitest'
import { endedJob, generationPart, replyWire } from './mgch-card-scene'
import { messageWire } from './mgch-chat-daemon'
import type { GalleryDaemon, GalleryItem } from './mggl-gallery-daemon'
import { blurText } from './mgnb-spec'

export type Surface = 'card' | 'tile' | 'viewer' | 'composer_input' | 'preview'

/** How long a test waits for an element this feature adds: short, so a run on code without it ends quickly. */
export const NEW_ELEMENT_MS = 3_000

/** How soon a pushed change must show (checks.md: "within 2 s" of a setting change or a verdict). */
export const LIVE_UPDATE_MS = 2_000

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0)

/** The wrapper of `surface` for media item (or, for a preview, job) `id` inside `root`, or null. */
export function surfaceOf(root: ParentNode, surface: Surface, id: string): HTMLElement | null {
  const attribute = surface === 'preview' ? 'data-job-id' : 'data-media-id'
  return root.querySelector<HTMLElement>(`[data-testid="mgnb.surface.${surface}"][${attribute}="${id}"]`)
}

/** The wrapper of `surface` for `id`, waiting for it (portals on the document body included). */
export function findSurface(root: HTMLElement, surface: Surface, id: string, timeout = NEW_ELEMENT_MS): Promise<HTMLElement> {
  return waitFor(
    () => {
      const found = surfaceOf(root, surface, id) ?? surfaceOf(document.body, surface, id)
      if (!found) throw new Error(`no mgnb.surface.${surface} for ${id}`)
      return found
    },
    { timeout },
  )
}

/** The element with test ID `id` inside `wrapper`, or null. */
export function inSurface(wrapper: HTMLElement, id: string): HTMLElement | null {
  return within(wrapper).queryByTestId(id)
}

function shown(element: Element | null): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** The wrapper's test hook. */
export function reportsBlurred(wrapper: HTMLElement): boolean | null {
  const hook = wrapper.getAttribute('data-mgnb-blurred')
  return hook === null ? null : hook === 'true'
}

/** "Blurred" as jsdom can observe it: the test hook, the overlay label reading `overlayKey`'s text, and the reveal
 *  control, with no hide control. */
export function expectBlurred(wrapper: HTMLElement, overlayKey: string): void {
  expect(reportsBlurred(wrapper), 'the wrapper reports blurred').toBe(true)
  expect(shown(inSurface(wrapper, 'mgnb.overlay.label')), 'the overlay label').toBe(blurText(overlayKey))
  expect(shown(inSurface(wrapper, 'mgnb.action.reveal')), 'the reveal control').toBe(blurText('mgnb.action.reveal'))
  expect(inSurface(wrapper, 'mgnb.action.hide'), 'no hide control while blurred').toBeNull()
}

/** "Unblurred": the test hook, no overlay and no reveal control. */
export function expectUnblurred(wrapper: HTMLElement): void {
  expect(reportsBlurred(wrapper), 'the wrapper reports unblurred').toBe(false)
  expect(inSurface(wrapper, 'mgnb.overlay.label'), 'no overlay').toBeNull()
  expect(inSurface(wrapper, 'mgnb.action.reveal'), 'no reveal control').toBeNull()
}

/** Revealed: unblurred, and offering Hide again. */
export function expectRevealed(wrapper: HTMLElement): void {
  expectUnblurred(wrapper)
  expect(shown(inSurface(wrapper, 'mgnb.action.hide')), 'the hide control').toBe(blurText('mgnb.action.hide'))
}

/** Waits until `surface` of `id` is blurred with `overlayKey`. */
export async function blurredWith(root: HTMLElement, surface: Surface, id: string, overlayKey: string, timeout = NEW_ELEMENT_MS): Promise<HTMLElement> {
  const wrapper = await findSurface(root, surface, id, timeout)
  await waitFor(() => expectBlurred(surfaceOf(root, surface, id) ?? surfaceOf(document.body, surface, id) ?? wrapper, overlayKey), { timeout })
  return surfaceOf(root, surface, id) ?? surfaceOf(document.body, surface, id) ?? wrapper
}

/** Waits until `surface` of `id` is unblurred. */
export async function unblurred(root: HTMLElement, surface: Surface, id: string, timeout = NEW_ELEMENT_MS): Promise<HTMLElement> {
  await findSurface(root, surface, id, timeout)
  await waitFor(() => expectUnblurred((surfaceOf(root, surface, id) ?? surfaceOf(document.body, surface, id)) as HTMLElement), { timeout })
  return (surfaceOf(root, surface, id) ?? surfaceOf(document.body, surface, id)) as HTMLElement
}

/** Activates the wrapper's reveal control. */
export async function reveal(wrapper: HTMLElement): Promise<void> {
  const control = inSurface(wrapper, 'mgnb.action.reveal')
  if (!control) throw new Error('the wrapper offers no mgnb.action.reveal')
  await act(async () => {
    fireEvent.click(control)
  })
}

/** Activates the wrapper's hide control. */
export async function hide(wrapper: HTMLElement): Promise<void> {
  const control = inSurface(wrapper, 'mgnb.action.hide')
  if (!control) throw new Error('the wrapper offers no mgnb.action.hide')
  await act(async () => {
    fireEvent.click(control)
  })
}

export interface ResultPlan {
  id: string
  type?: 'image' | 'video'
  prompt?: string
  fields?: Partial<GalleryItem>
}

/** Chat `chatId` ("Fox studies") where each result is the done reply to its own `/image` message, and the stored item
 *  of each, its record naming the same job the reply's part names. Created-time order follows `results`. */
export function chatWithResults(daemon: GalleryDaemon, chatId: string, results: ResultPlan[]): GalleryItem[] {
  const messages = results.flatMap((result, index) => {
    const jobId = `job-${result.id}`
    const prompt = result.prompt ?? `prompt of ${result.id}`
    const type = result.type ?? 'image'
    daemon.jobs.set(jobId, endedJob(jobId, 'done', { mediaIds: [result.id] }))
    const part = generationPart({
      partId: `part-${result.id}`,
      jobId,
      lastState: 'done',
      requested: { mode: type === 'video' ? 'text_to_video' : 'text_to_image', prompt },
      mediaItems: [{ id: result.id, type, width: 1024, height: 768, durationS: type === 'video' ? 4 : null }],
    })
    return [messageWire(chatId, `${chatId}-u${index + 1}`, 2 * index + 1, 'user', `/image ${prompt}`), replyWire(chatId, `${chatId}-a${index + 1}`, 2 * index + 2, [{ part }])]
  })
  daemon.addChat(chatId, 'Fox studies', T0, messages)
  return results.map((result, index) =>
    daemon.seed({
      id: result.id,
      type: result.type ?? 'image',
      prompt: result.prompt ?? `prompt of ${result.id}`,
      createdAt: T0 + 60_000 + index * 1000,
      jobId: `job-${result.id}`,
      refs: [{ chatId, messageId: `${chatId}-a${index + 1}` }],
      ...result.fields,
    }),
  )
}

/** Fields of an item already judged `verdict` by the fake classifier. */
export function judged(verdict: 'safe' | 'flagged' | 'unchecked', reason: '' | 'classifier_unavailable' | 'undecodable' | 'timeout' = ''): Partial<GalleryItem> {
  return { verdict, verdictReason: reason, classifierVersion: 'fake-1', judgedAt: T0 + 120_000 }
}

/** Every request the page made after `from` (an index into `daemon.requests`). */
export function requestsSince(daemon: GalleryDaemon, from: number): { method: string; path: string; body: unknown }[] {
  return daemon.requests.slice(from).map((request) => ({ method: request.method, path: request.path, body: request.body }))
}
