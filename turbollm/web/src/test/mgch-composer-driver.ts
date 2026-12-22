// Drives the chat composer and the generation panel of media-generation/chat in the real app (mgch-chat-app.tsx) by
// test ID (validation/test-ids.json), as checks.md's steps do: typing, attaching, dropping and pasting files, opening
// the panel and reading its fields, and the daemon's side of an accepted forced send. A field's test ID marks the
// field (its label, control, hint and error); the control a keyboard user lands on is found inside it (focusTarget).
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { expect } from 'vitest'
import { focusTarget } from './mgen-a11y'
import { openChatApp } from './mgch-chat-app'
import { type ChatDaemon, type ChatDaemonOptions, type GenerationPartWire, jobSnapshot, LiveTurn, type MessageWire, messageWire } from './mgch-chat-daemon'
import { type ComposerRoutes, serveComposerRoutes } from './mgch-composer-daemon'

const PAGE_ORIGIN = 'http://localhost:3000'

/** The chat every composer and panel test opens. */
export const CHAT = 'c1'

export interface ComposerChat {
  daemon: ChatDaemon
  routes: ComposerRoutes
}

/** Opens the real app at chat `c1` holding `messages`, over the chat daemon with the composer routes. */
export async function openComposerChat(options: ChatDaemonOptions = {}, messages: MessageWire[] = []): Promise<ComposerChat> {
  const installed: { routes?: ComposerRoutes } = {}
  const { daemon } = await openChatApp(`/chat/${CHAT}`, options, (fake) => {
    fake.addConversation(CHAT, messages)
    installed.routes = serveComposerRoutes(fake)
  })
  if (!installed.routes) throw new Error('the composer routes were not installed')
  return { daemon, routes: installed.routes }
}

/** How long a test waits for an element the feature adds: short, so a run on code without it ends quickly. */
export const NEW_ELEMENT_MS = 3_000

/** The element with test ID `id`, waiting at most NEW_ELEMENT_MS for it. */
export function findNew(id: string): Promise<HTMLElement> {
  return screen.findByTestId(id, undefined, { timeout: NEW_ELEMENT_MS })
}

/** The composer's text box (`chat.composer.input`), once the chat has loaded. */
export async function composerInput(): Promise<HTMLTextAreaElement> {
  const input = focusTarget(await findNew('chat.composer.input'))
  if (!(input instanceof HTMLTextAreaElement)) throw new Error('chat.composer.input is not a text box')
  return input
}

/** Types `text` into the composer once it accepts input. */
export async function typeInComposer(user: UserEvent, text: string): Promise<HTMLTextAreaElement> {
  const input = await composerInput()
  await waitFor(() => expect(input).toBeEnabled())
  await user.type(input, text)
  return input
}

/** Presses the composer's Send (`chat.composer.send`). */
export async function pressSend(user: UserEvent): Promise<void> {
  await user.click(focusTarget(await findNew('chat.composer.send')))
}

/** Chooses `files` through the file picker behind the control `id` (`chat.composer.attach`, `mgch.panel.input_add`). */
export async function chooseFiles(user: UserEvent, id: string, files: File[]): Promise<void> {
  const control = await findNew(id)
  const picker = control.matches('input[type="file"]') ? control : (control.querySelector('input[type="file"]') ?? control.parentElement?.querySelector('input[type="file"]'))
  if (!(picker instanceof HTMLInputElement)) throw new Error(`no file picker belongs to ${id}`)
  await user.upload(picker, files)
}

/** A DataTransfer as a browser hands one file to a drop or paste handler (jsdom has none). */
function transferOf(file: File): Record<string, unknown> {
  const files = Object.assign([file], { item: (index: number) => (index === 0 ? file : null) })
  return { files, items: [{ kind: 'file', type: file.type, getAsFile: () => file }], types: ['Files'], getData: () => '', dropEffect: 'copy', effectAllowed: 'all' }
}

/** Drags `file` over `target` and drops it there. */
export function dropFile(target: Element, file: File): void {
  const dataTransfer = transferOf(file)
  fireEvent.dragEnter(target, { dataTransfer })
  fireEvent.dragOver(target, { dataTransfer })
  fireEvent.drop(target, { dataTransfer })
}

/** Pastes `file` into `target`, as a clipboard holding one image file. */
export function pasteFile(target: Element, file: File): void {
  fireEvent.paste(target, { clipboardData: transferOf(file) })
}

/** The base64 bytes of `file`, as a data URL of it carries them. */
export function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/** The base64 bytes a data URL carries. */
export function base64OfDataUrl(url: unknown): string {
  if (typeof url !== 'string' || !url.startsWith('data:')) throw new Error(`not a data URL: ${String(url).slice(0, 40)}`)
  return url.split(',')[1] ?? ''
}

/** Requests the page made to anything but its own origin (the daemon). */
export function requestsOffOrigin(daemon: ChatDaemon): string[] {
  return daemon.requests.filter((request) => new URL(request.href).origin !== PAGE_ORIGIN).map((request) => request.href)
}

/** Activates `mgch.panel.open` and returns the open panel. */
export async function openPanel(user: UserEvent): Promise<HTMLElement> {
  await user.click(focusTarget(await findNew('mgch.panel.open')))
  return findNew('mgch.panel')
}

/** The open panel's part with test ID `id`. */
export function inPanel(id: string): HTMLElement {
  return within(screen.getByTestId('mgch.panel')).getByTestId(id)
}

/** The panel part `id` when it is shown, else null. */
export function shownInPanel(id: string): HTMLElement | null {
  const panel = screen.queryByTestId('mgch.panel')
  return panel ? within(panel).queryByTestId(id) : null
}

/** The control of the panel field `id` (the element itself, or the control inside it). */
export function panelControl(id: string): HTMLElement {
  return focusTarget(inPanel(id))
}

/** Replaces the text of the panel field `id`. */
export async function setPanelField(user: UserEvent, id: string, text: string): Promise<void> {
  const control = panelControl(id)
  await user.clear(control)
  if (text) await user.type(control, text)
}

/** Expands Advanced when it is collapsed. */
export async function expandAdvanced(user: UserEvent): Promise<void> {
  const advanced = panelControl('mgch.panel.advanced')
  if (advanced.getAttribute('aria-expanded') !== 'true') await user.click(advanced)
  await waitFor(() => expect(panelControl('mgch.panel.advanced')).toHaveAttribute('aria-expanded', 'true'))
}

/** Whether a choice control (button, radio, tab or option) is the selected one. */
export function isSelected(element: Element): boolean {
  const control = focusTarget(element)
  const states = ['aria-pressed', 'aria-checked', 'aria-selected'].map((name) => control.getAttribute(name) ?? element.getAttribute(name))
  return states.includes('true') || (control instanceof HTMLInputElement && control.checked)
}

/** The values a choice field offers: its options, or its radio buttons. */
export function choiceValues(field: Element): string[] {
  const options = [...field.querySelectorAll('option')].map((option) => option.value)
  if (options.length > 0) return options
  return [...field.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((radio) => radio.value)
}

export interface ForcedRun {
  convId: string
  /** The user message as typed (the command and prompt, or the panel's prompt). */
  userText: string
  prompt: string
  mode: 'text_to_image' | 'image_to_image' | 'text_to_video' | 'image_to_video'
  partId: string
  jobId: string
}

/** The daemon's side of an accepted forced send: it stores the user message and a reply holding one queued
 *  generation part (so the conversation read has them), then writes `meta` and `part_added` on the send's run. */
export async function acceptForcedRun(daemon: ChatDaemon, turn: LiveTurn, run: ForcedRun): Promise<void> {
  const conversation = daemon.conversations.get(run.convId)
  if (!conversation) throw new Error(`no chat ${run.convId}`)
  const seq = conversation.messages.length
  const userId = `user-${run.partId}`
  const replyId = `reply-${run.partId}`
  const part: GenerationPartWire = { partId: run.partId, origin: 'forced', kind: 'owning', jobId: run.jobId, lastState: 'queued', requested: { mode: run.mode, prompt: run.prompt }, mediaItems: [] }
  conversation.messages.push(
    messageWire(run.convId, userId, seq + 1, 'user', run.userText),
    messageWire(run.convId, replyId, seq + 2, 'assistant', '', { generationParts: [part] }),
  )
  daemon.jobs.set(run.jobId, jobSnapshot(run.jobId))
  await turn.push(
    { seq: 0, event: 'meta', data: { userMessageId: userId, assistantMessageId: replyId } },
    { seq: 1, event: 'part_added', data: { partId: run.partId, jobId: run.jobId, origin: 'forced', state: 'queued' } },
  )
}

/** Activates the panel's Generate with the daemon accepting the send as a forced run; returns the send's body. */
export async function generateAccepted(user: UserEvent, daemon: ChatDaemon, prompt: string, mode: ForcedRun['mode'] = 'text_to_image'): Promise<Record<string, unknown>> {
  const before = daemon.sends().length
  const turn = new LiveTurn()
  daemon.answerNextSend(turn)
  await user.click(panelControl('mgch.panel.generate'))
  await waitFor(() => expect(daemon.sends()).toHaveLength(before + 1))
  const run = before + 1
  await acceptForcedRun(daemon, turn, { convId: CHAT, userText: prompt, prompt, mode, partId: `p${run}`, jobId: `job-${run}` })
  return daemon.sends()[before]
}
