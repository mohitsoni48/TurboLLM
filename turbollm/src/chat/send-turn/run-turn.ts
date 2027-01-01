// The run step of a send and a continue (route-modules RTMD-C-103, RTMD-C-014.7): each turn as a body that writes its
// frames to a sink, so it runs as a detached turn (chat/routes/run-viewer.ts startDetachedTurn) or in a test with a
// captured sink and a scripted engine. The held path has one shape for both: wait out the hold, resolve again, then
// run, or undo and send one `error` frame.
import type { MediaCredential } from '../../media/domain/access'
import { type ChatHold, reloadFailedMessage } from '../../media/chat-hold'
import { autoTitle } from '../auto-title'
import { runAudioReply, type SpokenTurn } from '../audio-reply-turn'
import { isAudioAttachment } from '../attachments'
import { buildEngineMessages, maybeAutoCompact, setAsideFrozenCut, userTurnContent, VOICE_MESSAGE_PLACEHOLDER } from '../chat-compaction'
import { offersGenerate } from '../media/chat-media-hooks'
import { withImagesNamed } from '../media/model-context'
import { runGeneration } from '../chat-generation'
import type { TransientSink } from '../chat-runs'
import type { ChatUpstream } from '../chat-upstream'
import type { Conversation, Message } from '../db'
import type { EmitSink } from '../emit-sink'
import { applyPendingHeard, type PendingHeardChars } from '../heard-text-cut'
import { waitOutHold } from '../media/waiting-turn'
import { localEngineWithholdsVision, reasoningAsField } from '../upstream-traits'
import type { TurnPorts } from './turn-ports'
import { isTurnRefusal, type TurnRefusal } from './turn-refusal'
import type { SendNeeds, TurnRequest } from './validate-send'

/** Where a turn's frames go. */
export interface TurnSink {
  write(event: string, data: unknown): unknown
}

/** A turn, run against a sink; `transient` is the run's live-only lane (a spoken reply's `audio_chunk`). */
export type TurnBody = (sink: TurnSink, transient?: TransientSink) => Promise<void>

/** What every turn's run reads: its slot, its rows, the conversation as read at its start and the caller's grants. */
interface TurnBase {
  ports: TurnPorts
  convId: string
  conv: Conversation
  /** The question the turn answers. */
  userMsg: Message
  assistantMsg: Message
  ac: AbortController
  pendingHeardChars: PendingHeardChars
  upstream: ChatUpstream
  /** The code-routine decision the route made for its caller (send-turn/code-routine-decision.ts). */
  isCodeAuthorized: boolean
  mediaCredential?: MediaCredential
}

export interface TextTurn extends TurnBase {
  needs: SendNeeds
  storedMedia: string[]
  spoken?: SpokenTurn
}

/** A send's turn before its upstream is known (a held send learns it when the hold ends). */
export type PendingTextTurn = Omit<TextTurn, 'upstream' | 'spoken'>

export interface ContinueTurn extends TurnBase {
  needs: TurnRequest
  /** Regenerate: the reply set aside. Save & Resend: the question version set aside and the one answered. */
  replacedId?: string
  edited?: { from: string; to: string }
}

export function textTurnBody(turn: TextTurn): TurnBody {
  return async (sink, transient) => {
    const emit = emitTo(sink)
    await autoCompactFirst(turn, emit)
    // A turn asked to be answered aloud runs its own path (audio-reply-turn.ts); everything below is the text turn.
    if (turn.spoken) return spokenTurn(turn, turn.spoken, emit, transient)
    const { ports, needs } = turn
    const engineMessages = buildEngineMessages(setAsideFrozenCut(ports.store, turn.conv), historyBefore(turn), undefined, {
      reasoningField: reasoningAsField(ports.deps, turn.upstream),
      hearsAudio: turn.upstream.hearsAudio,
      nameImages: offersGenerate(ports.deps, turn.mediaCredential),
    })
    // The document text folded into the prompt; images and voice clips attached as multimodal parts.
    const content = offersGenerate(ports.deps, turn.mediaCredential) ? withImagesNamed(turn.userMsg.attachments, needs.content) : needs.content
    engineMessages.push({ role: 'user', content: userTurnContent(content, needs.docContext, [...needs.images, ...needs.audio]) })
    // Every stored reference as its bytes: no engine understands a reference.
    await ports.store.attachments.resolveMedia(engineMessages)
    await runGeneration(ports.deps, emit, { ...generationOf(turn), engineMessages, userText: needs.content })
  }
}

export function continueTurnBody(turn: ContinueTurn): TurnBody {
  return async (sink) => {
    const emit = emitTo(sink)
    await autoCompactFirst(turn, emit)
    const { ports, upstream } = turn
    // The question goes out with its images, clips and documents, as the send first sent it.
    const engineMessages = buildEngineMessages(setAsideFrozenCut(ports.store, turn.conv), historyBefore(turn), turn.userMsg.id, {
      reasoningField: reasoningAsField(ports.deps, upstream),
      withholdImages: localEngineWithholdsVision(ports.deps, upstream),
      hearsAudio: upstream.hearsAudio,
      nameImages: offersGenerate(ports.deps, turn.mediaCredential),
    })
    await ports.store.attachments.resolveMedia(engineMessages)
    await runGeneration(ports.deps, emit, { ...generationOf(turn), engineMessages, replacedId: turn.replacedId, edited: turn.edited })
  }
}

/** What a held turn needs besides the hold: its Stop, the model it asked for, and what to undo when it is not
 *  answered (a send's rows removed, a continue's set-aside shown again). */
export interface HeldTurn {
  signal: AbortSignal
  model: string | undefined
  hold: ChatHold
  unanswered: () => void
}

/** A turn held while the GPU is held for media generation (MGEN-C-031): its stream is open and it waits with no time
 *  limit, then runs on the model the hold's end brought back, or ends with `reload_failed` naming that model when it
 *  did not come back (MGEN-C-033). `turnOn` answers with a refusal when the model that came back cannot take the
 *  turn; `unanswered` runs then too, and the refusal is the turn's `error` frame. */
export function heldTurn(ports: TurnPorts, held: HeldTurn, turnOn: (upstream: ChatUpstream) => Promise<TurnBody | TurnRefusal>): TurnBody {
  return async (sink, transient) => {
    await waitOutHold(ports.deps, emitTo(sink), held.hold, held.signal)
    if (held.signal.aborted) return
    const resolved = await ports.upstream.resolve(held.model)
    const turn = isTurnRefusal(resolved) ? { status: 503 as const, code: 'reload_failed', message: reloadFailedMessage(held.hold) } : await turnOn(resolved)
    if (typeof turn === 'function') return turn(sink, transient)
    held.unanswered()
    await sink.write('error', { code: turn.code, message: turn.message })
  }
}

function emitTo(sink: TurnSink): EmitSink {
  return async (ev) => {
    await sink.write(ev.event, ev.data)
  }
}

/** Auto-compact (ADR-420): checked before this turn's messages are built, on the history as it stood before this
 *  turn's own rows, on this turn's own upstream (a Turbo Link chat summarises on its host) and abort. */
async function autoCompactFirst(turn: TurnBase, emit: EmitSink): Promise<void> {
  const { ports, ac } = turn
  const phase = ports.turns.autoCompactionPhase(ac, async (p) => {
    await emit({ event: 'compaction', data: { phase: p } })
  })
  await maybeAutoCompact(ports.deps, turn.convId, turn.conv, turn.upstream, ac.signal, phase, { pendingHeardChars: turn.pendingHeardChars })
}

/** The history a turn answers from: its snapshot without its own placeholder, with every stopped reply still unwinding
 *  cut to what was heard of it (ADR-500). */
function historyBefore(turn: TurnBase): Message[] {
  return applyPendingHeard((turn.conv.messages ?? []).filter((m) => m.id !== turn.assistantMsg.id), turn.pendingHeardChars)
}

function generationOf(turn: TurnBase & { needs: TurnRequest }) {
  const { needs } = turn
  return {
    convId: turn.convId,
    conv: turn.conv,
    assistantMsg: turn.assistantMsg,
    upstream: turn.upstream,
    ac: turn.ac,
    thinkingBudget: needs.thinkingBudget,
    reasoningEffort: needs.reasoningEffort,
    isCodeAuthorized: turn.isCodeAuthorized,
    voiceTurn: needs.voiceTurn,
    requestedModel: needs.model,
    mediaCredential: turn.mediaCredential,
  }
}

async function spokenTurn(turn: TextTurn, spoken: SpokenTurn, emit: EmitSink, transient: TransientSink | undefined): Promise<void> {
  const { ports, convId, conv, needs } = turn
  const outcome = await runAudioReply(ports.deps, emit, {
    convId,
    conv: setAsideFrozenCut(ports.store, conv),
    history: historyBefore(turn),
    assistantMsg: turn.assistantMsg,
    upstream: turn.upstream,
    ac: turn.ac,
    turn: spoken,
    userMessageId: turn.userMsg.id,
    clips: turn.storedMedia.filter(isAudioAttachment),
    live: needs.streamAudio ? transient : undefined,
  })
  const wantsTitle = conv.title === 'New chat' && ports.deps.store.snapshot().daemon.autoGenerateTitles
  if (outcome.aborted || !outcome.content || !wantsTitle) return
  const question = [{ role: 'user', content: needs.content || VOICE_MESSAGE_PLACEHOLDER }]
  ports.turns.afterReplyCall(convId, 1000, () => autoTitle(ports.deps, convId, question, outcome.content, turn.upstream), { kind: 'title' })
}
