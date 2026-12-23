// The chat routes' forced branches (plan section 3): the send's `/image ` and `/video ` commands and its `output`
// choice (send-route.ts), and /continue's Regenerate of a forced reply and edit to a forced command. Each answers null
// for a message the model answers, so the route goes on as before. A forced send with a request key the chat already
// processed answers with the stored question, reply and job (MGCH-C-016.2); two such sends at once make one, through
// the daemon's request key registry (CHEF-C-053). A forced Regenerate or edit holds the chat's slot from its claim
// until its run starts or it is refused (CHEF-C-054).
import { randomUUID } from 'node:crypto'
import type { Context } from 'hono'
import type { Deps } from '../../deps'
import { chatRefusalBody } from '../chat-refusal'
import type { Conversation, Message } from '../db'
import { ChatMediaPort } from './chat-media-port'
import { generationFields } from './domain/generation-fields'
import type { GenerationPart } from './domain/generation-part'
import { leadingCommand, type SendOutput, sendRoute } from './domain/send-route'
import type { GenerateMode } from './domain/tool-call'
import { type ForcedAnswer, forcedRefusal, replayForced, type StoreForced, submitForced } from './forced-send'
import { storedForcedSend } from './generation-parts-store'
import { referenceBytes, sentImageBytes } from './input-image'

const RULES = { prompt: 'must not be empty', input_image: 'must be one image' } as const

/** POST /conversations/:id/messages: the forced branch, or null for the model's turn. */
export async function forcedFromSend(c: Context, d: Deps, convId: string, b: Record<string, unknown>): Promise<ForcedAnswer | null> {
  const port = ChatMediaPort.of(d)
  if (!port) return null
  const text = typeof b.content === 'string' ? b.content.trim() : ''
  const images = Array.isArray(b.images) ? b.images.filter((image): image is string => typeof image === 'string') : []
  const credential = port.credentialOf(c)
  const output = b.output === 'image' || b.output === 'video' ? (b.output as SendOutput) : 'auto'
  const route = sendRoute({ text, output, imageCount: images.length, hasMediaGenerate: port.mayGenerate(credential) })
  if (route.route === 'model') return null
  if (route.route === 'refused') {
    if (route.category === 'permission_denied') return forcedRefusal(port, 'permission_denied', { capability: 'media:generate' })
    return forcedRefusal(port, 'invalid_input', { fields: [{ field: route.field, rule: RULES[route.field] }] })
  }
  if (!d.db.getConversation(convId)) return { refused: { status: 404, body: chatRefusalBody('not_found', 'Conversation not found.') } }
  const clientKey = typeof b.requestKey === 'string' && b.requestKey !== '' ? b.requestKey : null
  const send = () => freshSend(d, port, { convId, text, images, b, mode: route.mode, prompt: route.prompt, identity: credential.identity, output: output === 'auto' ? leadingCommand(text)?.command ?? 'image' : output, requestKey: clientKey ? `chat:${convId}:${clientKey}` : null })
  return clientKey ? once(d, port, convId, `chat:${convId}:${clientKey}`, send) : send()
}

interface FreshSend {
  convId: string
  text: string
  images: string[]
  b: Record<string, unknown>
  mode: GenerateMode
  prompt: string
  identity: string
  output: string
  requestKey: string | null
}

async function freshSend(d: Deps, port: ChatMediaPort, send: FreshSend): Promise<ForcedAnswer> {
  const { fields, failures } = generationFields(send.b, await port.sizePresets(send.mode, send.b))
  if (failures.length > 0) return forcedRefusal(port, 'invalid_input', { fields: failures })
  const image = send.images[0] ? await sentImageBytes(d.db, send.images[0]) : null
  if (send.images[0] && !image) return forcedRefusal(port, 'invalid_input', { fields: [{ field: 'input_image', rule: 'must be an image' }] })
  const attachments = await d.db.attachments.save(send.images)
  const replyId = randomUUID()
  const store: StoreForced = (part) => {
    const question = d.db.addMessage(send.convId, 'user', send.text, { attachments })
    addForcedReply(d, send.convId, replyId, part)
    return { userMessageId: question.id }
  }
  return submitForced(d, port, { ...send, replyId, fields, image, inputRef: attachments[0] ?? null }, store)
}

/** Runs `send` for request key `key` once: a send with the key under way is waited for, then claimed again, and one
 *  already stored (also after a restart) is answered from the store. */
async function once(d: Deps, port: ChatMediaPort, convId: string, key: string, send: () => Promise<ForcedAnswer>): Promise<ForcedAnswer> {
  for (;;) {
    const claim = d.chatTurns.requestKeys.claim(key)
    if ('waits' in claim) {
      await claim.waits
      continue
    }
    try {
      const stored = storedForcedSend(d.db, convId, key)
      if (stored) return replayForced(d, port, convId, stored.reply, stored.question, stored.part)
      return await send()
    } finally {
      claim.runs()
    }
  }
}

/** Runs a forced Regenerate or edit holding `convId`'s slot, taken in one step, until its run starts or it is refused
 *  (CHEF-C-054); a held slot answers the in-flight refusal. */
async function holdingSlot(d: Deps, convId: string, submit: (replyId: string) => Promise<ForcedAnswer>): Promise<ForcedAnswer> {
  const ac = new AbortController()
  const replyId = randomUUID()
  const claimed = d.chatTurns.claim(convId, ac, replyId)
  if ('heldBy' in claimed) return inflightAnswer(d, claimed.heldBy)
  try {
    return await submit(replyId)
  } finally {
    d.chatTurns.release(convId, ac)
  }
}

function inflightAnswer(d: Deps, held: AbortController): ForcedAnswer {
  const body = d.chatTurns.isCompaction(held)
    ? chatRefusalBody('compaction_in_progress', 'This chat is being compacted. Try again when it finishes.')
    : chatRefusalBody('generation_in_flight', 'A generation is already running for this conversation.')
  return { refused: { status: 409, body } }
}

/** /continue: Regenerate of a forced reply, or an edit whose new text is a forced command; null for the model's turn.
 *  `branchEdit` gives the question its new version (chat-routes.ts branchEditedQuestion). */
export async function forcedFromContinue(
  c: Context,
  d: Deps,
  conv: Conversation,
  b: { regenerate?: boolean; messageId?: string; edit?: { messageId?: string; content?: string } },
  branchEdit: (question: Message, content: string) => Message,
): Promise<ForcedAnswer | null> {
  const port = ChatMediaPort.of(d)
  if (!port) return null
  const credential = port.credentialOf(c)
  if (b.edit && !b.regenerate) return forcedEdit(d, port, conv, b.edit, credential, branchEdit)
  const replaced = (conv.messages ?? []).at(-1)
  const part = replaced?.role === 'assistant' ? replaced.generationParts?.find((p) => p.origin === 'forced' && p.kind === 'owning') : undefined
  if (!b.regenerate || !replaced || !part || (b.messageId != null && b.messageId !== replaced.id)) return null
  if (!port.mayGenerate(credential)) return forcedRefusal(port, 'permission_denied', { capability: 'media:generate' })
  const question = (conv.messages ?? []).filter((m) => m.role === 'user').at(-1)
  const { mode, prompt, input_image: inputRef, ...fields } = part.requested as Record<string, unknown> & { mode: GenerateMode; prompt: string; input_image?: string }
  return holdingSlot(d, conv.id, async (replyId) => {
    const image = typeof inputRef === 'string' ? await referenceBytes(d.db, port, conv.id, inputRef) : null
    const store: StoreForced = (newPart) => {
      d.db.deactivateMessage(replaced.id)
      addForcedReply(d, conv.id, replyId, newPart, d.db.getMessage(replaced.id)?.variantGroup ?? undefined)
      return { userMessageId: question?.id ?? '' }
    }
    const output = mode.endsWith('video') ? 'video' : 'image'
    return submitForced(d, port, { convId: conv.id, replyId, mode, prompt, fields, image, inputRef: typeof inputRef === 'string' ? inputRef : null, requestKey: `chat:${conv.id}:${randomUUID()}`, identity: credential.identity, output }, store)
  })
}

async function forcedEdit(
  d: Deps,
  port: ChatMediaPort,
  conv: Conversation,
  edit: { messageId?: string; content?: string },
  credential: ReturnType<ChatMediaPort['credentialOf']>,
  branchEdit: (question: Message, content: string) => Message,
): Promise<ForcedAnswer | null> {
  const content = typeof edit.content === 'string' ? edit.content.trim() : ''
  const question = typeof edit.messageId === 'string' ? d.db.getMessage(edit.messageId) : null
  if (!leadingCommand(content) || !question || question.convId !== conv.id || question.role !== 'user' || !question.isActive) return null
  const images = question.attachments.filter((a) => a.startsWith('attachment:') || a.startsWith('data:'))
  const route = sendRoute({ text: content, output: 'auto', imageCount: images.length, hasMediaGenerate: port.mayGenerate(credential) })
  if (route.route === 'model') return null
  if (route.route === 'refused') {
    if (route.category === 'permission_denied') return forcedRefusal(port, 'permission_denied', { capability: 'media:generate' })
    return forcedRefusal(port, 'invalid_input', { fields: [{ field: route.field, rule: RULES[route.field] }] })
  }
  const { mode, prompt } = route
  return holdingSlot(d, conv.id, async (replyId) => {
    const image = images[0] ? await sentImageBytes(d.db, images[0]) : null
    const store: StoreForced = (part) => {
      const edited = branchEdit(question, content)
      addForcedReply(d, conv.id, replyId, part)
      return { userMessageId: edited.id }
    }
    const output = leadingCommand(content)?.command ?? 'image'
    return submitForced(d, port, { convId: conv.id, replyId, mode, prompt, fields: {}, image, inputRef: images[0] ?? null, requestKey: `chat:${conv.id}:${randomUUID()}`, identity: credential.identity, output }, store)
  })
}

function addForcedReply(d: Deps, convId: string, replyId: string, part: GenerationPart, variantGroup?: string): void {
  d.db.addMessage(convId, 'assistant', '', { id: replyId, stats: {}, ...(variantGroup ? { variantGroup } : {}) })
  d.db.updateMessage(replyId, { generationParts: [part] })
}
