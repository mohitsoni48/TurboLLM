// The page side of chat-engine-fixes' reply checks (CHEF-C-098, CHEF-C-099): the approved vectors and strings of
// specs/chat-engine-fixes/, stored replies as the daemon writes them, and readers for what a reply shows: its text,
// its reasoning disclosure, its figures row and the actions under it. Replies are read by test ID
// (validation/test-ids.json); the Copy and Read aloud actions have none, so they are found by accessible name.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { screen, within } from '@testing-library/react'
import { resetTtsBackend } from '../lib/voice/tts'
import { type MessageWire, messageWire } from './mgch-chat-daemon'

// jsdom rewrites import.meta.url to an http:// origin, so the spec is found from the runner's folder (turbollm/web).
const SPEC = join(process.cwd(), '../../specs/chat-engine-fixes')

export interface ChefCase<I, E> {
  id: string
  note: string
  input: I
  expect: E
}

/** The cases of one chat-engine-fixes vector file by its function name, for example `chef_reply_notice`. */
export function chefCases<I, E>(name: string): ChefCase<I, E>[] {
  return (JSON.parse(readFileSync(join(SPEC, 'validation/vectors', `${name}.json`), 'utf8')) as { cases: ChefCase<I, E>[] }).cases
}

/** `string:chef.<key>` of common.md's Strings table. */
export function chefString(key: string): string {
  const common = readFileSync(join(SPEC, 'common.md'), 'utf8')
  const row = new RegExp(`^\\| \`string:${key.replace(/\./g, '\\.')}\` \\| (.+?) \\|`, 'm').exec(common)
  if (!row) throw new Error(`common.md has no string:${key}`)
  return row[1]
}

/** The empty-reply notice (`string:chef.reply.empty`). */
export const NOTICE = chefString('chef.reply.empty')
export const CHAT = 'c1'
export const USER = 'u1'
export const REPLY = 'a1'
export const REASONING = 'The user asks about foxes. Let me think about every fox there is.'

/** The figures of a finished reply, as the daemon stores them for an mlx turn that ran its extra pass. */
export const ROUND_FIGURES = {
  totalMs: 14_200,
  ttftMs: 0,
  thinkMs: 12_000,
  promptTokens: 900,
  genTokens: 512,
  cachedTokens: 800,
  tps: 42,
  promptTps: 300,
  ctxUsed: 1412,
  ctxMax: 40_960,
  model: 'Qwen3 1.7B 4bit MLX',
  aborted: false,
}

/** A reply the daemon marked as ending with no answer (`stats.noAnswer`, plan section 0.5), with its reasoning. */
export function markedReply(content = '', extra: Partial<MessageWire> = {}): MessageWire {
  return messageWire(CHAT, REPLY, 2, 'assistant', content, { reasoning: REASONING, stats: { ...ROUND_FIGURES, noAnswer: true }, ...extra })
}

/** The user's question and `reply`, as the chat's stored messages. */
export function chatWith(reply: MessageWire, question = 'Tell me about foxes'): MessageWire[] {
  return [messageWire(CHAT, USER, 1, 'user', question), reply]
}

/** The reply bubble (`chat.message.assistant`); the chat shows one. */
export async function findReply(): Promise<HTMLElement> {
  return screen.findByTestId('chat.message.assistant', undefined, { timeout: 10_000 })
}

/** The text of every `chat.reply.text` of `reply`, whitespace collapsed, in document order. */
export function replyTexts(reply: HTMLElement): string[] {
  return within(reply)
    .queryAllByTestId('chat.reply.text')
    .map((element) => (element.textContent ?? '').replace(/\s+/g, ' ').trim())
}

/** The reasoning disclosure's button ("Thinking", "Thought for …"). */
export function disclosureOf(reply: HTMLElement): HTMLElement {
  return within(reply).getByRole('button', { name: /^(Thinking|Thought for)/ })
}

/** The figures row of `reply`: the element showing "<prompt>+<generated> tokens". */
export function figuresOf(reply: HTMLElement): HTMLElement {
  return within(reply).getByText(/\d+\+\d+ tokens/)
}

/** Whether `first` comes before `second` in the document. */
export function precedes(first: Node, second: Node): boolean {
  return (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
}

/** The actions under `reply` that act on its content: Copy, Read aloud and Edit, by what a user finds them by. */
export function contentActions(reply: HTMLElement): { copy: HTMLElement | null; speak: HTMLElement | null; edit: HTMLElement | null } {
  return {
    copy: within(reply).queryByRole('button', { name: 'Copy' }),
    speak: within(reply).queryByRole('button', { name: 'Read aloud' }),
    edit: within(reply).queryByTestId('chat.message.edit'),
  }
}

/** Gives the page a speech engine with one voice, so Read aloud is offered where a reply allows it. `stubGlobal` is the
 *  runner's (vi.stubGlobal), so the test's cleanup takes the utterance class away again. */
export function installSpeech(stubGlobal: (name: string, value: unknown) => void): void {
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    writable: true,
    value: {
      getVoices: () => [{ voiceURI: 'v0', name: 'V0', lang: 'en-US', localService: true, default: true }],
      speak: () => undefined,
      cancel: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  })
  stubGlobal('SpeechSynthesisUtterance', class {
    constructor(readonly text: string) {}
  })
  resetTtsBackend()
}

/** Takes the speech engine away again. */
export function removeSpeech(): void {
  delete (window as { speechSynthesis?: unknown }).speechSynthesis
  resetTtsBackend()
}
