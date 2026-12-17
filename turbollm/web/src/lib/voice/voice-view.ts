// What the voice overlay shows (arch §2.10): one small store outside React that the conversation controller writes and
// the overlay reads through useSyncExternalStore. Captions change at the pace of words and the level at the pace of
// frames; kept here, they re-render the overlay alone and never ChatScreen (arch A9).
import type { ConversationPhase } from './conversation-mode'

/** The state word the overlay shows. */
export type VoiceLabel =
  | 'listening' | 'hearing' | 'thinking' | 'tool' | 'speaking' | 'paused-listening' | 'paused' | 'interrupted'

export interface AssistantCaption {
  /** The piece being read. */
  text: string
  /** How much of it has been said. */
  spokenTo: number
}

export interface VoiceView {
  phase: ConversationPhase
  label: VoiceLabel
  /** The last transcript; '' while the user is being heard (the waveform shows that). */
  userCaption: string
  assistantCaption: AssistantCaption | null
  /** Something the user should know: detection fell back, an answer is needed below, why the loop paused. */
  notice: string | null
}

export interface VoiceViewStore {
  get(): VoiceView
  subscribe(listener: () => void): () => void
  patch(changes: Partial<VoiceView>): void
}

export const VOICE_VIEW_OFF: VoiceView = Object.freeze({
  phase: 'idle',
  label: 'paused',
  userCaption: '',
  assistantCaption: null,
  notice: null,
})

/** PURE: the state word for where the conversation is. A tool running outranks speech: the reply is waiting on it. */
export function voiceLabel(phase: ConversationPhase, flags: { toolPending: boolean; speaking: boolean }): VoiceLabel {
  switch (phase) {
    case 'idle': return 'paused'
    case 'listening': return 'listening'
    case 'capturing': return 'hearing'
    case 'transcribing': return 'thinking'
    case 'generating': return generatingLabel(flags)
    case 'speaking': return 'speaking'
    case 'ducked':
    case 'confirming':
      return 'paused-listening'
    default: return unmapped(phase)
  }
}

function generatingLabel(flags: { toolPending: boolean; speaking: boolean }): VoiceLabel {
  if (flags.toolPending) return 'tool'
  return flags.speaking ? 'speaking' : 'thinking'
}

/** A phase added to the machine without a label here fails the typecheck. */
function unmapped(phase: never): never {
  throw new Error(`No voice label for phase ${String(phase)}`)
}

/** Whose turn a state word is: the user's, TurboLLM speaking, TurboLLM working the reply out, or nobody's. The orb's
 *  colour and the state dot both follow it, so they always agree. */
export type LabelRole = 'you' | 'assistant' | 'working' | 'rest'

const LABEL_ROLE: Record<VoiceLabel, LabelRole> = {
  listening: 'you',
  hearing: 'you',
  'paused-listening': 'you',
  speaking: 'assistant',
  thinking: 'working',
  tool: 'working',
  interrupted: 'rest',
  paused: 'rest',
}

export function labelRole(label: VoiceLabel): LabelRole {
  return LABEL_ROLE[label]
}

const LABEL_TEXT: Record<VoiceLabel, string> = {
  listening: 'Listening',
  hearing: 'Hearing you',
  thinking: 'Thinking',
  tool: 'Using a tool',
  speaking: 'Speaking',
  'paused-listening': 'Paused, listening',
  paused: 'Paused',
  interrupted: 'Interrupted',
}

export function voiceLabelText(label: VoiceLabel): string {
  return LABEL_TEXT[label]
}

export function createVoiceView(): VoiceViewStore {
  let view: VoiceView = VOICE_VIEW_OFF
  const listeners = new Set<() => void>()
  return {
    get: () => view,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    patch: (changes) => {
      if (!changesAnything(view, changes)) return
      view = { ...view, ...changes }
      for (const listener of listeners) listener()
    },
  }
}

function changesAnything(view: VoiceView, changes: Partial<VoiceView>): boolean {
  return (Object.keys(changes) as (keyof VoiceView)[]).some((key) =>
    key === 'assistantCaption' ? !sameCaption(view.assistantCaption, changes.assistantCaption ?? null) : !Object.is(view[key], changes[key]))
}

function sameCaption(a: AssistantCaption | null, b: AssistantCaption | null): boolean {
  if (a === null || b === null) return a === b
  return a.text === b.text && a.spokenTo === b.spokenTo
}

/** The page's one voice view. */
export const voiceView: VoiceViewStore = createVoiceView()
