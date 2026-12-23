// The resolve-upstream step of a send and a continue (route-modules RTMD-C-103, RTMD-C-014.7): where the turn is
// generated, the hold to wait out first, or the request's refusal. Given a send's needs, it also asks what the model
// can take (hear the clips, see the images, answer aloud) before a clip or row is written.
import type { SpokenTurn } from '../audio-reply-turn'
import { prepareAudioReplyTurn } from '../audio-reply-turn'
import { isAudioAttachment } from '../attachments'
import type { ChatUpstream } from '../chat-upstream'
import type { Message } from '../db'
import type { ChatHold } from '../../media/chat-hold'
import { VISION_UNAVAILABLE } from '../../engines/compat'
import { localEngineWithholdsVision } from '../upstream-traits'
import type { Deps } from '../../deps'
import type { TurnPorts } from './turn-ports'
import { isTurnRefusal, type TurnRefusal } from './turn-refusal'
import type { SendNeeds } from './validate-send'

export type ResolvedTurn = { upstream: ChatUpstream; spoken?: SpokenTurn } | { hold: ChatHold } | { refusal: TurnRefusal }

export async function resolveTurnUpstream(ports: TurnPorts, model: string | undefined, needs?: SendNeeds): Promise<ResolvedTurn> {
  const resolved = await ports.upstream.resolve(model)
  // The chat model is swapped out for media generation (or the ComfyUI gate node holds the GPU): the turn is held,
  // not refused, and checks what its model can take once the hold ends (MGEN-C-031).
  const hold = ports.hold.holdFor(resolved)
  if (hold) return { hold }
  if (isTurnRefusal(resolved)) return { refusal: resolved }
  if (!needs) return { upstream: resolved }
  const checked = await modelCapabilityCheck(ports.deps, resolved, needs)
  return 'refusal' in checked ? checked : { upstream: resolved, spoken: checked.spoken }
}

/** The send's refusal when `upstream` cannot take it, otherwise its spoken turn when it asked to be answered aloud.
 *  Made before a clip, image or row is written when the model is up; a held send makes it once the model is back. */
export async function modelCapabilityCheck(d: Deps, upstream: ChatUpstream, needs: SendNeeds): Promise<{ refusal: TurnRefusal } | { spoken?: SpokenTurn }> {
  // Refused here rather than left to the engine, which answers audio it cannot take with an opaque 500 after the turn
  // is already on the page: a model swapped between the recording and the send, or an API caller.
  if (needs.audio.length > 0 && !upstream.hearsAudio)
    return { refusal: { status: 409, code: 'audio_unsupported', message: `${upstream.modelName} cannot take audio. Convert the recording to text and send that.` } }
  // An image is refused likewise: this machine's engine reads none (G-2), so no reply could be generated.
  if (needs.images.length && localEngineWithholdsVision(d, upstream)) return { refusal: { status: 400, code: 'vision_unavailable', message: VISION_UNAVAILABLE } }
  if (!needs.replyAudio) return {}
  // A spoken reply: a model that cannot answer aloud, a clip that is not a WAV, clips at different rates. Never a
  // silent text reply.
  const prepared = await prepareAudioReplyTurn(d, upstream, { audio: needs.audio, images: needs.images, text: needs.spokenText })
  return prepared.ok ? { spoken: prepared.turn } : { refusal: { status: prepared.status, code: prepared.code, message: prepared.message } }
}

/** A continue's refusal of a turn whose question is a voice recording `upstream` cannot hear (its clips go to the model
 *  again when it is answered again), or null. */
export function voiceRecordingRefusal(question: Message, upstream: ChatUpstream): TurnRefusal | null {
  const isVoiceRecording = (question.attachments ?? []).some(isAudioAttachment)
  if (!isVoiceRecording || upstream.hearsAudio) return null
  return { status: 409, code: 'audio_unsupported', message: `${upstream.modelName} cannot take audio, and this message is a voice recording. Load a model that hears audio to answer it again.` }
}
