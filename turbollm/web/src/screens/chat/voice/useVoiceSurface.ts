// Which voice surface the chat shows while a conversation is on (arch §1.6, plan P4-10/P4-11): the overlay over the
// messages, or the pill above the composer. The user's collapse choice decides, except for a reply that waits on them
// (an approval, a routine Confirm card): for that reply the overlay steps aside by itself and says why, without touching
// the saved choice (QG-5), and the user can still expand it. Also the speaking envelope the orb's rings follow, fed from
// the speaker's words while the conversation is on.
import { useEffect, useMemo, useState } from 'react'
import type { Message } from '../../../lib/chat-types'
import type { LiveBlock } from '../../../lib/live-timeline'
import { ANSWER_NEEDED_NOTICE, liveReplyCalls, replyNeedsAnswer, savedReplyCalls } from '../../../lib/voice/reply-needs-answer'
import { TtsEnvelope } from '../../../lib/voice/tts-envelope'
import { speaker } from '../../../lib/voice/tts'
import { voiceView } from '../../../lib/voice/voice-view'
import { useVoiceStore } from '../../../stores/voice'

export interface VoiceSurfaceInput {
  /** The voice conversation is on. */
  active: boolean
  /** The reply streaming in the open chat. */
  live: { assistantId: string; timeline: LiveBlock[] } | null
  /** The last message shown in the open chat. */
  lastSaved: Pick<Message, 'id' | 'role' | 'toolCalls'> | undefined
}

export interface VoiceSurface {
  shown: 'overlay' | 'pill' | null
  envelope: TtsEnvelope
  /** The user expanded the pill by hand: the overlay comes back even for a reply that waits on them. */
  expandedByHand: () => void
}

export function useVoiceSurface({ active, live, lastSaved }: VoiceSurfaceInput): VoiceSurface {
  const collapsed = useVoiceStore((s) => s.overlayCollapsed)
  const envelope = useSpeakingEnvelope(active)
  const answerReplyId = live?.assistantId ?? lastSaved?.id ?? null
  const awaitsAnswer = useReplyAwaitsAnswer(live, lastSaved)
  const [expandedByHandFor, setExpandedByHandFor] = useState<string | null>(null)
  const steppedAside = active && awaitsAnswer && expandedByHandFor !== answerReplyId
  useAnswerNeededNotice(steppedAside)
  const shown = !active ? null : collapsed || steppedAside ? 'pill' : 'overlay'
  return { shown, envelope, expandedByHand: () => setExpandedByHandFor(answerReplyId) }
}

/** The latest reply holds a card that waits for the user: the live one while it streams, else the last saved one. */
function useReplyAwaitsAnswer(live: VoiceSurfaceInput['live'], lastSaved: VoiceSurfaceInput['lastSaved']): boolean {
  const timeline = live?.timeline
  return useMemo(() => {
    if (timeline) return replyNeedsAnswer(liveReplyCalls(timeline))
    return replyNeedsAnswer(savedReplyCalls(lastSaved?.role === 'assistant' ? lastSaved.toolCalls ?? [] : []))
  }, [timeline, lastSaved])
}

function useAnswerNeededNotice(steppedAside: boolean): void {
  useEffect(() => {
    if (steppedAside) voiceView.patch({ notice: ANSWER_NEEDED_NOTICE })
    else if (voiceView.get().notice === ANSWER_NEEDED_NOTICE) voiceView.patch({ notice: null })
  }, [steppedAside])
}

/** The assistant's rings follow the words the speaker reports, while the conversation is on. */
function useSpeakingEnvelope(active: boolean): TtsEnvelope {
  const [envelope] = useState(() => new TtsEnvelope())
  useEffect(() => {
    if (!active) return
    return speaker.onProgress((progress) => envelope.feed(progress))
  }, [active, envelope])
  return envelope
}
