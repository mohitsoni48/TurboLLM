// Which voice surface the chat shows while a conversation is on (arch §1.6, plan P4-10/P4-11): the overlay over the
// messages, or the pill above the composer. The user's collapse choice decides, except for a reply that waits on them
// (an approval, a routine Confirm card): for that reply the overlay steps aside by itself, without touching the saved
// choice (QG-5), and the user can still expand it; the conversation says why (its notice). Also the speaking envelope
// the orb's rings follow, fed from the speaker's words while the conversation is on.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Message } from '../../../lib/chat-types'
import type { LiveBlock } from '../../../lib/live-timeline'
import { liveReplyCalls, replyNeedsAnswer, savedReplyCalls } from '../../../lib/voice/reply-needs-answer'
import { TtsEnvelope, type VoiceLevel } from '../../../lib/voice/tts-envelope'
import { speaker } from '../../../lib/voice/tts'
import { waitingCards } from '../../../lib/waiting-cards'
import { useVoiceStore } from '../../../stores/voice'

export interface AnswerStepAsideInput {
  /** The reply streaming in the open chat. */
  live: { assistantId: string; timeline: LiveBlock[] } | null
  /** The last message shown in the open chat. */
  lastSaved: Pick<Message, 'id' | 'role' | 'toolCalls'> | undefined
}

export interface AnswerStepAside {
  /** The latest reply waits on the user, and they have not expanded the overlay over it by hand. */
  answerNeeded: boolean
  /** The user expanded the pill by hand: the overlay comes back even for a reply that waits on them. */
  expandedByHand: () => void
}

/** Whether the overlay should step aside for the latest reply. Known before the conversation hook runs, which writes
 *  the notice that goes with it (review P4 B-4). */
export function useAnswerStepAside({ live, lastSaved }: AnswerStepAsideInput): AnswerStepAside {
  const answerReplyId = live?.assistantId ?? lastSaved?.id ?? null
  const awaitsAnswer = useReplyAwaitsAnswer(live, lastSaved)
  const [expandedByHandFor, setExpandedByHandFor] = useState<string | null>(null)
  return {
    answerNeeded: awaitsAnswer && expandedByHandFor !== answerReplyId,
    expandedByHand: () => setExpandedByHandFor(answerReplyId),
  }
}

export interface VoiceSurface {
  shown: 'overlay' | 'pill' | null
  envelope: TtsEnvelope
  /** Collapse pressed: the pill, saved as the user's choice. */
  collapse: () => void
  /** Expand pressed: the overlay, saved as the user's choice, also over a reply that waits on them. */
  expand: () => void
}

/** Which surface shows: none while the conversation is off, the pill when the user collapsed it or a reply waits on
 *  them, else the overlay. */
export interface VoiceSurfaceInput extends AnswerStepAside {
  active: boolean
  /** How loud the reply's voice sounds now, when it can tell (the stream player); null otherwise. */
  voiceLevel: VoiceLevel
}

export function useVoiceSurface({ active, answerNeeded, expandedByHand, voiceLevel }: VoiceSurfaceInput): VoiceSurface {
  const collapsed = useVoiceStore((s) => s.overlayCollapsed)
  const setCollapsed = useVoiceStore((s) => s.setOverlayCollapsed)
  const envelope = useSpeakingEnvelope(active, voiceLevel)
  const shown = !active ? null : collapsed || answerNeeded ? 'pill' : 'overlay'
  useFocusFollowsSurface(shown)
  const collapse = (): void => setCollapsed(true)
  const expand = (): void => {
    setCollapsed(false)
    expandedByHand()
  }
  return { shown, envelope, collapse, expand }
}

/** The latest reply holds a card that waits for the user: the live one while it streams, else the last saved one. A
 *  card the user answered stops waiting at once (the cards on screen say so, X-4). */
function useReplyAwaitsAnswer(live: AnswerStepAsideInput['live'], lastSaved: AnswerStepAsideInput['lastSaved']): boolean {
  const timeline = live?.timeline
  const cards = useSyncExternalStore(waitingCards.subscribe, waitingCards.get)
  return useMemo(() => {
    if (timeline) return replyNeedsAnswer(liveReplyCalls(timeline), cards)
    return replyNeedsAnswer(savedReplyCalls(lastSaved?.role === 'assistant' ? lastSaved.toolCalls ?? [] : []), cards)
  }, [timeline, lastSaved, cards])
}

/** A keyboard user on the surface that goes away lands on the other one's toggle (the pill's Expand, the overlay's
 *  Collapse), not on <body> (review P4 B-7). Focus elsewhere is left where it is. */
function useFocusFollowsSurface(shown: VoiceSurface['shown']): void {
  const focusWasOnASurface = useRef(false)
  useEffect(() => {
    const onFocusIn = (e: FocusEvent): void => {
      focusWasOnASurface.current = e.target instanceof Element && e.target.closest('[data-voice-surface]') !== null
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [])
  const previous = useRef(shown)
  useLayoutEffect(() => {
    const was = previous.current
    previous.current = shown
    if (!was || !shown || was === shown || !focusWasOnASurface.current) return
    if (document.activeElement && document.activeElement !== document.body) return
    document.querySelector<HTMLElement>(`[data-voice-surface="${shown}"] [data-voice-surface-toggle]`)?.focus()
  }, [shown])
}

/** The assistant's rings: the reply voice's real level when it can tell (a spoken reply's own audio, X-5), else the
 *  words the speaker reports, while the conversation is on. */
function useSpeakingEnvelope(active: boolean, voiceLevel: VoiceLevel): TtsEnvelope {
  const [envelope] = useState(() => new TtsEnvelope())
  const level = useRef(voiceLevel)
  level.current = voiceLevel
  useEffect(() => envelope.followVoice(() => level.current()), [envelope])
  useEffect(() => {
    if (!active) return
    return speaker.onProgress((progress) => envelope.feed(progress))
  }, [active, envelope])
  return envelope
}
