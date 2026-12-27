// What the chat routes ask of media generation, one call per place (plan section 3): a turn's generate tools with its
// park and resume, the conversation read's parts, the parts frame of a reattaching viewer, the fork gate and the
// credential a turn was sent with. Every function is a no-op answer when media generation is not wired.
import type { Context } from 'hono'
import type { Deps } from '../../deps'
import type { MediaCredential } from '../../media/domain/access'
import type { TurnTool } from '../../tools/turn-tool'
import type { ChatUpstream } from '../chat-upstream'
import type { Message } from '../db'
import type { EmitSink } from '../emit-sink'
import { ChatMediaPort } from './chat-media-port'
import { forkGate } from './domain/fork-gate'
import { chatGenerateTools } from './generate-tools'
import { messageView, partsSoFar } from './generation-parts-store'
import { resumeParkedTurn } from './waiting-turn'

/** The credential of the request, for the turn's generate tools; undefined without media generation. */
export function chatMediaCredential(c: Context, d: Deps): MediaCredential | undefined {
  return ChatMediaPort.of(d)?.credentialOf(c)
}

export interface ChatMediaTurn {
  tools: TurnTool[]
  resume: (current: ChatUpstream) => Promise<ChatUpstream>
  close: () => void
}

/** Whether a turn sent with `credential` offers the generate tools. */
export function offersGenerate(d: Deps, credential: MediaCredential | undefined): boolean {
  return !!credential && !!ChatMediaPort.of(d)?.mayGenerate(credential)
}

/** One chat turn's generate tools (offered only to a credential with media:generate), how the turn resumes after a
 *  parked round, and the end of their job follow. */
export function chatMediaTurn(
  d: Deps,
  turn: { convId: string; replyId: string; credential: MediaCredential | undefined; emit: EmitSink; requestedModel: string | undefined; signal: AbortSignal },
): ChatMediaTurn {
  const port = ChatMediaPort.of(d)
  const mayGenerate = offersGenerate(d, turn.credential)
  const { tools, close } = chatGenerateTools(d, port, { convId: turn.convId, replyId: turn.replyId, identity: turn.credential?.identity ?? 'owner', mayGenerate, emit: turn.emit })
  return { tools, close, resume: (current) => resumeParkedTurn(d, turn.emit, current, turn.requestedModel, turn.signal) }
}

/** The conversation read's messages, each reply with its generation parts as their jobs stand now. */
export function conversationView(d: Deps, messages: Message[]): Message[] {
  const port = ChatMediaPort.of(d)
  return messages.map((message) => messageView(port, message))
}

/** The parts frame of a viewer attaching to reply `replyId`'s run, or null. */
export function reattachParts(d: Deps, replyId: string): { parts: Record<string, unknown>[] } | null {
  const port = ChatMediaPort.of(d)
  return port ? partsSoFar(port, d.db, replyId) : null
}

/** The first frames of a viewer attaching to a run already under way: the run's meta, then its reply's parts so far
 *  when there are any (reattachParts). */
export async function writeReattachHead(
  d: Deps,
  meta: { assistantMessageId: string },
  write: (frame: { event: string; data: string }) => Promise<void>,
): Promise<void> {
  await write({ event: 'meta', data: JSON.stringify(meta) })
  const parts = reattachParts(d, meta.assistantMessageId)
  if (parts) await write({ event: 'parts', data: JSON.stringify(parts) })
}

/** Whether Fork from here must refuse `messageId`: only while the model streams text into it (fork-gate.ts). A turn
 *  parked on its generate jobs is not streaming (MGCH-C-082.6). */
export function forkRefused(d: Deps, convId: string, messageId: string): boolean {
  const writing = d.chatTurns.slotState(convId).runningReplyId === messageId
  return !forkGate({ origin: 'text', isStreamingText: writing && !d.chatTurns.parkedOnGeneration(convId), jobState: null }).allowed
}
