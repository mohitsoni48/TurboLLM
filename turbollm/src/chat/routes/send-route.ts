// The send group: POST /messages, the streaming send (spec 07 §2), as the send-turn service's steps in order
// (route-modules RTMD-C-103): read the body within its cap, validate, the conversation, resolve upstream, persist, run.
// Everything that can refuse the send is decided before a clip, image or row is written.
import type { Context, Hono } from 'hono'
import { readCappedJsonRequest } from '../../api/request-body'
import type { Deps } from '../../deps'
import { chatMediaCredential } from '../media/chat-media-hooks'
import { forcedFromSend } from '../media/forced-routes'
import { chatCodeAuthorization } from '../send-turn/code-routine-decision'
import { type PersistedSend, persistSend } from '../send-turn/persist-send'
import { modelCapabilityCheck, type ResolvedTurn, resolveTurnUpstream } from '../send-turn/resolve-upstream'
import { heldTurn, type PendingTextTurn, type TurnBody, textTurnBody } from '../send-turn/run-turn'
import { type TurnPorts, turnPorts } from '../send-turn/turn-ports'
import { MAX_MESSAGE_BODY_BYTES, validateSend } from '../send-turn/validate-send'
import { chatError, conversationNotFound, malformedBody, refusalAnswer } from './chat-route-support'
import { forcedResponse, respondWithChatRun, startDetachedTurn } from './run-viewer'

export function registerSendRoutes(app: Hono, d: Deps): void {
  app.post('/api/v1/conversations/:id/messages', (c) => sendMessage(c, d, c.req.param('id')))
}

async function sendMessage(c: Context, d: Deps, convId: string): Promise<Response> {
  const read = await readCappedJsonRequest(c.req.raw, MAX_MESSAGE_BODY_BYTES)
  if (read.kind === 'too_large') return chatError(c, 413, 'payload_too_large', 'A message with its images and voice clips can be at most about 400 MB.')
  if (read.kind === 'malformed') return malformedBody(c)
  // `/image `, `/video ` and output image or video: a forced generation, with no model (MGCH-C-010, MGCH-C-020).
  const forced = { fromSend: (body: Record<string, unknown>) => forcedFromSend(c, d, convId, body) }
  const validated = await validateSend(read.kind === 'value' ? read.value : {}, { forced })
  if ('refusal' in validated) return refusalAnswer(c, validated.refusal)
  if ('forced' in validated) return forcedResponse(c, d, validated.forced)
  if (!d.db.getConversation(convId)) return conversationNotFound(c)
  const ports = turnPorts(d)
  const { needs } = validated
  // A Turbo Link `<machine>/<model>` id resolves to that host (the local engine is not consulted); anything else takes
  // the local path. The last checks that can refuse the send, still before a clip or row is written.
  const resolved = await resolveTurnUpstream(ports, needs.model, needs)
  if ('refusal' in resolved) return refusalAnswer(c, resolved.refusal)
  const persisted = await persistSend(ports, convId, needs)
  if ('refusal' in persisted) return refusalAnswer(c, persisted.refusal)
  // The code-routine gate and the media credential are read here, the last point with the request: the turn runs on
  // after the response, and takes no request.
  const turn: PendingTextTurn = { ports, convId, needs, ...persisted, isCodeAuthorized: chatCodeAuthorization(c, d), mediaCredential: chatMediaCredential(c, d) }
  const meta = { userMessageId: persisted.userMsg.id, assistantMessageId: persisted.assistantMsg.id }
  // The turn runs in the daemon (startDetachedTurn); this response is its first viewer, its `meta` frame 0.
  const run = startDetachedTurn(c, d, convId, persisted.ac, meta, sendTurnBody(ports, turn, resolved))
  return respondWithChatRun(c, d, run, 0, { synthMeta: false, audio: needs.streamAudio })
}

/** The send's run: at once on the upstream resolved, or held until the model is back. A held send the model that came
 *  back cannot take is taken back: its question and empty reply are removed (their clips and images, no longer named
 *  by any row, go with the attachment janitor's next sweep). */
function sendTurnBody(ports: TurnPorts, turn: PendingTextTurn, resolved: Exclude<ResolvedTurn, { refusal: unknown }>): TurnBody {
  if ('upstream' in resolved) return textTurnBody({ ...turn, upstream: resolved.upstream, spoken: resolved.spoken })
  const takeBack = () => takeBackSend(ports, turn)
  return heldTurn(ports, { signal: turn.ac.signal, model: turn.needs.model, unanswered: takeBack, hold: resolved.hold }, async (upstream) => {
    const recheck = await modelCapabilityCheck(ports.deps, upstream, turn.needs)
    return 'refusal' in recheck ? recheck.refusal : textTurnBody({ ...turn, upstream, spoken: recheck.spoken })
  })
}

function takeBackSend(ports: TurnPorts, rows: Pick<PersistedSend, 'userMsg' | 'assistantMsg'>): void {
  ports.store.deleteMessage(rows.assistantMsg.id)
  ports.store.deleteMessage(rows.userMsg.id)
}
