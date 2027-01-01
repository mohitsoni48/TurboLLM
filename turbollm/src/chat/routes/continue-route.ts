// The continue group: a new reply to the existing last question without a new user message (Regenerate, Save &
// Resend, or a plain continue). It reuses the send-turn service's resolve-upstream and run steps (RTMD-C-103).
import { randomUUID } from 'node:crypto'
import type { Context, Hono } from 'hono'
import type { Deps } from '../../deps'
import { nonStringField } from '../../util/string-fields'
import { restoreSetAside } from '../chat-generation'
import type { Conversation } from '../db'
import { chatMediaCredential } from '../media/chat-media-hooks'
import { forcedFromContinue } from '../media/forced-routes'
import { parseReasoningEffort } from '../reasoning-effort'
import { chatCodeAuthorization } from '../send-turn/code-routine-decision'
import { addingRows, BUSY_MESSAGE } from '../send-turn/persist-send'
import { type ResolvedTurn, resolveTurnUpstream, voiceRecordingRefusal } from '../send-turn/resolve-upstream'
import { type ContinueTurn, continueTurnBody, heldTurn, type TurnBody } from '../send-turn/run-turn'
import { turnPorts } from '../send-turn/turn-ports'
import { slotRefusal } from '../send-turn/turn-refusal'
import { isOptionalBoolean, type TurnRequest, VOICE_NOT_BOOLEAN } from '../send-turn/validate-send'
import { branchEditedQuestion, chatError, conversationNotFound, readChatBody, refusalAnswer } from './chat-route-support'
import { type ContinueAsk, setAsideForContinue } from './continue-set-aside'
import { forcedResponse, respondWithChatRun, startDetachedTurn } from './run-viewer'

interface ContinueBody extends ContinueAsk {
  thinkingBudget?: number
  reasoningEffort?: string
  model?: string
  voice?: boolean
}

type Runnable = Exclude<ResolvedTurn, { refusal: unknown }>

export function registerContinueRoutes(app: Hono, d: Deps): void {
  app.post('/api/v1/conversations/:id/continue', (c) => continueReply(c, d, c.req.param('id')))
}

async function continueReply(c: Context, d: Deps, convId: string): Promise<Response> {
  const b = await readContinueBody(c)
  if (b instanceof Response) return b
  const conv = d.db.getConversation(convId, true)
  if (!conv) return conversationNotFound(c)
  const pendingHeardChars = d.chatTurns.pendingHeardSnapshot()
  // Regenerate of a forced reply, or an edit to `/image ` or `/video `: a forced generation (MGCH-C-080.1, MGCH-C-081.1).
  const forced = await forcedFromContinue(c, d, conv, b, (msg, content) => branchEditedQuestion(d.db, conv.id, msg, content))
  if (forced) return forcedResponse(c, d, forced)
  // Resolved as the send's, and held as there while the GPU is held for media generation (MGEN-C-031).
  const ports = turnPorts(d)
  const resolved = await resolveTurnUpstream(ports, b.model)
  if ('refusal' in resolved) return refusalAnswer(c, resolved.refusal)
  const started = startTurn(d, conv, b, resolved)
  if ('refusal' in started) return refusalAnswer(c, started.refusal)
  const turn: Omit<ContinueTurn, 'upstream'> = { ...started, ports, pendingHeardChars, isCodeAuthorized: chatCodeAuthorization(c, d), mediaCredential: chatMediaCredential(c, d) }
  const meta = { userMessageId: turn.userMsg.id, assistantMessageId: turn.assistantMsg.id }
  const run = startDetachedTurn(c, d, conv.id, turn.ac, meta, continueBody(turn, resolved))
  return respondWithChatRun(c, d, run, 0, { synthMeta: false })
}

async function readContinueBody(c: Context): Promise<ContinueBody | Response> {
  const b = await readChatBody<ContinueBody>(c)
  if (b instanceof Response) return b
  // resolveChatUpstream trims the model: anything but a string threw, a bare 500.
  if (nonStringField(b, ['model'])) return chatError(c, 400, 'invalid_input', 'model must be a string.')
  // A regenerate inside a hands-free cascade run stays a voice turn (ADR-501, ADR-502), as the send's.
  if (!isOptionalBoolean(b.voice)) return chatError(c, 400, 'invalid_input', VOICE_NOT_BOOLEAN)
  return b
}

/** The slot taken in one step before the first write (CHEF-C-105), what the turn sets aside, and its placeholder.
 *  A refusal after the claim frees the slot. */
function startTurn(d: Deps, conv: Conversation, b: ContinueBody, resolved: Runnable) {
  const convId = conv.id
  const ac = new AbortController()
  const placeholderId = randomUUID()
  const claimed = d.chatTurns.claim(convId, ac, placeholderId)
  if ('heldBy' in claimed) return { refusal: slotRefusal(d.chatTurns, claimed.heldBy, BUSY_MESSAGE) }
  // The question goes out with its voice clips, so the send's refusal of a model that cannot hear them applies here
  // too, asked before anything is set aside; a held turn asks once its model is back.
  const plan = setAsideForContinue(d.db, conv, b, 'upstream' in resolved ? resolved.upstream : undefined)
  if ('refusal' in plan) {
    d.chatTurns.release(convId, ac)
    return plan
  }
  const assistantMsg = addingRows(d.chatTurns, convId, ac, () => d.db.addMessage(convId, 'assistant', '', { id: placeholderId, stats: { aborted: false }, variantGroup: plan.variantGroup }))
  const needs: TurnRequest = { thinkingBudget: b.thinkingBudget ?? -1, reasoningEffort: parseReasoningEffort(b.reasoningEffort), model: b.model, voiceTurn: b.voice === true }
  if (needs.voiceTurn) d.chatTurns.noteVoiceTurn(convId)
  d.chatTurns.beginReply(assistantMsg.id, 'text')
  return { convId, conv, ac, assistantMsg, needs, userMsg: plan.question, replacedId: plan.replacedId, edited: plan.edited }
}

/** The continue's run: at once on the upstream resolved, or held until the model is back. A held turn the model that
 *  came back cannot hear shows again what it set aside, as an engine refusal does. */
function continueBody(turn: Omit<ContinueTurn, 'upstream'>, resolved: Runnable): TurnBody {
  if ('upstream' in resolved) return continueTurnBody({ ...turn, upstream: resolved.upstream })
  const unanswered = () => {
    restoreSetAside(turn.ports.store, turn)
  }
  return heldTurn(turn.ports, { signal: turn.ac.signal, model: turn.needs.model, unanswered, hold: resolved.hold }, async (upstream) => {
    return voiceRecordingRefusal(turn.userMsg, upstream) ?? continueTurnBody({ ...turn, upstream })
  })
}
