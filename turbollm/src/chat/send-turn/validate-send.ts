// The send's validate step (route-modules RTMD-C-103, RTMD-C-014.7): the parsed body to what the turn needs, a forced
// generation's answer, or the request's refusal. The checks run in the base commit's order (rtmd_send_refusal_order):
// non-string fields, forced generation, field types, reply mode, voice clips, a clip in images, a non-image
// attachment, an empty message. The body cap and the malformed body are answered before, at the read.
import { isAttachmentRef, isAudioAttachment, isCanonicalDataUrl, isImageAttachmentRef } from '../attachments'
import type { ForcedAnswer } from '../media/forced-send'
import { parseReasoningEffort, type ReasoningEffort } from '../reasoning-effort'
import { nonStringField } from '../../util/string-fields'
import type { TurnRefusal } from './turn-refusal'

/** A message may carry this many voice clips: the page sends one per recording, and a handful is already minutes. */
const MAX_VOICE_CLIPS = 8
/** A clip's data URL may be this long: about 32 MB of audio, a quarter of an hour of the WAV the page records. Past
 *  it the request is a file upload, not a voice message, and every later turn would resend it. */
const MAX_VOICE_CLIP_CHARS = 44 * 1024 * 1024
/** The largest POST /messages body: eight clips at their size cap, plus room for images, files and the text. Larger is
 *  refused before the JSON is read, so a caller cannot make the daemon hold gigabytes. */
export const MAX_MESSAGE_BODY_BYTES = MAX_VOICE_CLIPS * MAX_VOICE_CLIP_CHARS + 64 * 1024 * 1024

export const VOICE_NOT_BOOLEAN = 'voice must be a boolean.'

/** What a turn asks of its generation, for a send and a continue alike. */
export interface TurnRequest {
  thinkingBudget: number
  reasoningEffort: ReasoningEffort | undefined
  /** The `model` the request named (a Turbo Link `<machine>/<model>` id, or a local one). */
  model: string | undefined
  /** A hands-free cascade turn (ADR-501, ADR-502). */
  voiceTurn: boolean
}

/** What a send asks of its model and its store besides the generation options. */
export interface SendNeeds extends TurnRequest {
  content: string
  images: string[]
  audio: string[]
  textAttachments: string[]
  docContext: string | undefined
  replyAudio: boolean
  streamAudio: boolean
  /** The text a spoken reply answers: the typed text with any document context. */
  spokenText: string
}

/** A forced generation (`/image `, `/video `, output image or video) of the send, or null when it is a model turn. */
export interface ForcedPort {
  fromSend(body: Record<string, unknown>): Promise<ForcedAnswer | null> | ForcedAnswer | null
}

interface SendBody {
  content?: string
  images?: unknown
  audio?: unknown
  textAttachments?: unknown
  docContext?: unknown
  replyAudio?: unknown
  streamAudio?: unknown
  voice?: unknown
  thinkingBudget?: number
  reasoningEffort?: string
  model?: string
}

type ReplyMode = { replyAudio: boolean; streamAudio: boolean; voiceTurn: boolean }

export async function validateSend(body: unknown, ports: { forced: ForcedPort }): Promise<{ needs: SendNeeds } | { forced: ForcedAnswer } | { refusal: TurnRefusal }> {
  const b = body as SendBody
  // Trimmed later (the content, and the model in resolveChatUpstream): anything but a string threw, a bare 500.
  const notString = nonStringField(b, ['content', 'model'])
  if (notString) return invalid(`${notString} must be a string.`)
  const forced = await ports.forced.fromSend(b as Record<string, unknown>)
  if (forced) return { forced }
  const shapeRefusal = fieldTypesRefusal(b)
  if (shapeRefusal) return invalid(shapeRefusal)
  const replyMode = sendReplyMode(b)
  if ('refusal' in replyMode) return invalid(replyMode.refusal)
  const needs = needsOf(b, replyMode)
  const contentRefusal = mediaRefusal(needs) ?? emptyRefusal(needs)
  return contentRefusal ? invalid(contentRefusal) : { needs }
}

function invalid(message: string): { refusal: TurnRefusal } {
  return { refusal: { status: 400, code: 'invalid_input', message } }
}

/** Checked before anything is stored: a string passed the emptiness check on its own .length and was saved on the
 *  user row, which then broke the chat's view and every resend. */
function fieldTypesRefusal(b: SendBody): string | null {
  const isStrings = (v: unknown) => v == null || (Array.isArray(v) && v.every((x) => typeof x === 'string'))
  if (isStrings(b.images) && isStrings(b.audio) && isStrings(b.textAttachments) && (b.docContext == null || typeof b.docContext === 'string')) return null
  return 'images, audio and textAttachments must be arrays of strings, and docContext a string.'
}

function needsOf(b: SendBody, mode: ReplyMode): SendNeeds {
  const content = (b.content ?? '').trim()
  const docContext = (b.docContext as string | null | undefined) ?? undefined
  return {
    content,
    images: (b.images as string[] | undefined) ?? [],
    // Voice clips, for a model that hears audio: sent to it as they are, where the page would otherwise have had
    // whisper turn them into `content` first.
    audio: (b.audio as string[] | undefined) ?? [],
    textAttachments: (b.textAttachments as string[] | undefined) ?? [],
    docContext,
    ...mode,
    spokenText: docContext ? (content ? `${docContext}\n\n${content}` : docContext) : content,
    thinkingBudget: b.thinkingBudget ?? -1,
    reasoningEffort: parseReasoningEffort(b.reasoningEffort),
    model: b.model,
  }
}

function mediaRefusal(needs: SendNeeds): string | null {
  const audioRefusal = voiceClipsRefusal(needs.audio)
  if (audioRefusal) return audioRefusal
  // A clip is told from an image by what it is, not by the field it came in (chat-compaction.ts mediaPart): sent as
  // an image it would pass every check made on `audio` and still reach the engine as audio.
  if (needs.images.some(isAudioAttachment)) return 'A voice clip goes in audio, not in images.'
  // A stored file stands in `images` only when it is an image: any other (a file run_python made for download,
  // GitHub #52) would be sent to the engine as one.
  if (needs.images.some((a) => a.startsWith('attachment:') && !isImageAttachmentRef(a))) return 'Only images go in images.'
  return null
}

/** A message is valid if it has typed text OR carries an image, a voice clip or a file attachment. */
function emptyRefusal(needs: SendNeeds): string | null {
  const carries = needs.images.length + needs.audio.length + needs.textAttachments.length
  return !needs.content && carries === 0 ? 'Type a message, record one, or attach an image or file.' : null
}

/** Why a message's `audio` is refused, or null. Each clip is a `data:audio/wav` or `data:audio/mpeg` URL (what the
 *  engines that hear audio decode), or the reference of a clip already stored. */
export function voiceClipsRefusal(audio: string[]): string | null {
  if (audio.length > MAX_VOICE_CLIPS) return `A message can carry at most ${MAX_VOICE_CLIPS} voice clips.`
  for (const clip of audio) {
    if (!isAudioAttachment(clip)) return 'Each audio entry must be a WAV or MP3 clip as a data: URL.'
    if (clip.length > MAX_VOICE_CLIP_CHARS) return 'A voice clip can be at most 32 MB.'
    if (!isAttachmentRef(clip) && !isCanonicalDataUrl(clip)) return 'A voice clip must be valid base64, with no line breaks.'
  }
  return null
}

export function isOptionalBoolean(value: unknown): boolean {
  return value == null || typeof value === 'boolean'
}

/** How a send asks to be answered, or why its answer flags cannot be taken. A spoken reply (replyAudio) is its own
 *  path with its own prompt; `streamAudio` streams its audio as it is generated; `voice` is a hands-free cascade turn,
 *  answered as a typed turn is, with only its title and memory timing and its stats mark different. */
function sendReplyMode(b: SendBody): ReplyMode | { refusal: string } {
  if (!isOptionalBoolean(b.replyAudio)) return { refusal: 'replyAudio must be a boolean.' }
  const replyAudio = b.replyAudio === true
  if (!isOptionalBoolean(b.streamAudio)) return { refusal: 'streamAudio must be a boolean.' }
  const streamAudio = b.streamAudio === true
  if (streamAudio && !replyAudio) return { refusal: 'streamAudio needs replyAudio: there is no spoken reply to stream.' }
  if (!isOptionalBoolean(b.voice)) return { refusal: VOICE_NOT_BOOLEAN }
  const voiceTurn = b.voice === true
  if (voiceTurn && replyAudio) return { refusal: 'voice and replyAudio cannot be combined: a spoken reply has its own prompt.' }
  return { replyAudio, streamAudio, voiceTurn }
}
