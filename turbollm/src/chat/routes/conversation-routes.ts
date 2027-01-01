// The conversations group: list, create, read, change and delete a chat, move it to a folder, and save it as a skill.
import type { Context, Hono } from 'hono'
import { SKILL_AUTHORING_REFUSED, saveSkillFromConversation } from '../../agents/skill-jobs'
import { CHAT_UNSUPPORTED_SKILL_IDS, SkillStore } from '../../agents/skills'
import { isLocalOrAuthenticated } from '../../auth'
import type { Deps } from '../../deps'
import { nonStringField } from '../../util/string-fields'
import { setAsideFrozenCut } from '../chat-compaction'
import { CREATE_FIELDS, conversationBodyError, PATCH_FIELDS, patchFields } from '../conversation-body'
import type { ConversationStore } from '../db'
import { conversationView } from '../media/chat-media-hooks'
import { chatError, conversationNotFound, forClient, listPage, readChatBody } from './chat-route-support'

interface CreateBody {
  title?: string
  systemPrompt?: string
  modelKey?: string
  toolPolicy?: string
  chatAgentId?: string
  skillIds?: string[]
  allowedTools?: string[]
  sampling?: Record<string, number>
  preserveThinking?: boolean
}

const ROUTINE_CONVERSATION_REFUSED = 'This conversation belongs to a routine run. Its tools come from the routine\u2019s agent, so its agent cannot be switched here.'

export function registerConversationRoutes(app: Hono, d: Deps): void {
  const { db } = d
  // Without `q`: most recently updated first, a page at a time (?limit, ?cursor). A search (`q`) is one capped result
  // list, with nextCursor null.
  app.get('/api/v1/conversations', (c) => {
    const q = c.req.query('q')
    const page = q ? { conversations: db.listConversations(q, 'chat'), nextCursor: null } : listPage(c, (p) => db.listConversationsPage('chat', p))
    if (page instanceof Response) return page
    // `running`: a turn holds the chat's slot, for the sidebar of a page that did not start it.
    const conversations = page.conversations.map((conv) => ({ ...conv, running: d.chatTurns.slotState(conv.id).runningReplyId !== null }))
    return c.json({ conversations, nextCursor: page.nextCursor })
  })

  app.post('/api/v1/conversations', (c) => createConversation(c, d))

  // Save this conversation as a reusable skill. It writes a SKILL.md into the shared library, which every Code
  // session's catalog lists and auto mode can run with bash: the same host-side action as POST /api/v1/skills, so the
  // same isLocalOrAuthenticated gate.
  app.post('/api/v1/conversations/:id/save-skill', (c) => {
    if (!isLocalOrAuthenticated(c, d)) return chatError(c, 403, 'forbidden', SKILL_AUTHORING_REFUSED)
    const conv = db.getConversation(c.req.param('id'))
    if (!conv) return conversationNotFound(c)
    const taskId = saveSkillFromConversation(d, conv.id)
    return c.json({ ok: true, learning: !!taskId })
  })

  app.get('/api/v1/conversations/:id', (c) => {
    const conv = db.getConversation(c.req.param('id'))
    if (!conv) return conversationNotFound(c)
    // Every active message, each image as its short reference. The compaction as the turns see it: a cut on a branch
    // the user left is not this branch's, so the chat shows no divider, summary or Undo for it.
    conv.messages = db.getMessagesForDisplay(conv.id)
    const shown = setAsideFrozenCut(db, conv)
    return c.json({ ...shown, messages: conversationView(d, forClient(shown.messages ?? [])), ...d.chatTurns.slotState(conv.id) })
  })

  app.patch('/api/v1/conversations/:id', (c) => updateConversation(c, d, c.req.param('id')))

  // Stops a generation still running for it, which would otherwise keep the engine busy for a chat that no longer
  // exists. Its own unwind releases the in-flight entry.
  app.delete('/api/v1/conversations/:id', (c) => {
    d.chatTurns.abort(c.req.param('id'))
    d.transcripts?.cancelConversation(c.req.param('id'))
    if (!db.deleteConversation(c.req.param('id'))) return conversationNotFound(c)
    return c.json({ ok: true })
  })

  // Move to a folder (v10), apart from the PATCH so that route's patch surface stays unchanged. `folderId` null moves
  // the conversation out of any folder.
  app.patch('/api/v1/conversations/:id/folder', async (c) => {
    const b = await readChatBody<{ folderId?: string | null }>(c)
    if (b instanceof Response) return b
    const notObject = conversationBodyError(b, [])
    if (notObject) return chatError(c, 400, 'invalid_input', notObject)
    if (nonStringField(b, ['folderId'])) return chatError(c, 400, 'invalid_input', 'folderId must be a string.')
    const res = db.moveConversationToFolder(c.req.param('id'), b.folderId ?? null)
    if (!res.ok) return res.reason === 'folder_not_found' ? chatError(c, 404, 'not_found', 'Folder not found.') : conversationNotFound(c)
    return c.json(db.getConversation(c.req.param('id'))!)
  })
}

async function createConversation(c: Context, d: Deps): Promise<Response> {
  const b = await readChatBody<CreateBody>(c)
  if (b instanceof Response) return b
  const bad = conversationBodyError(b, CREATE_FIELDS)
  if (bad) return chatError(c, 400, 'invalid_input', bad)
  // Only ids in the shared skill library are kept; unknown ones are dropped. Without `skillIds`, the defaults that a
  // chat supports.
  const validIds = libraryIds(d)
  const requested = Array.isArray(b.skillIds) ? b.skillIds : d.store.snapshot().defaultSkillIds
  const skillIds = requested?.filter((sid) => validIds.has(sid) && (Array.isArray(b.skillIds) || !CHAT_UNSUPPORTED_SKILL_IDS.has(sid)))
  // A custom chat Agent's tool allow-list, not checked against the live catalog: an MCP server disconnecting later
  // must not change the conversation's saved intent.
  const allowedTools = Array.isArray(b.allowedTools) ? b.allowedTools.filter((t) => typeof t === 'string') : undefined
  const sampling = b.sampling && typeof b.sampling === 'object' ? b.sampling : undefined
  const preserveThinking = typeof b.preserveThinking === 'boolean' ? b.preserveThinking : undefined
  const fields = { title: b.title, systemPrompt: b.systemPrompt, modelKey: b.modelKey, toolPolicy: b.toolPolicy, chatAgentId: b.chatAgentId }
  return c.json(d.db.createConversation({ ...fields, skillIds, allowedTools, sampling, preserveThinking }), 201)
}

async function updateConversation(c: Context, d: Deps, id: string): Promise<Response> {
  const b = await readChatBody<Record<string, unknown>>(c)
  if (b instanceof Response) return b
  const bad = conversationBodyError(b, PATCH_FIELDS)
  if (bad) return chatError(c, 400, 'invalid_input', bad)
  // A routine run's chat takes its tools from the routine's agent, so changing its agent, tool list or tool policy
  // here would change only what the page shows: refused rather than pretended.
  const changesTools = ['chatAgentId', 'allowedTools', 'toolPolicy'].some((f) => b[f] !== undefined)
  if (changesTools && d.db.getConversation(id)?.agentId) return chatError(c, 409, 'routine_conversation', ROUTINE_CONVERSATION_REFUSED)
  const patch = patchFields(b)
  if (Array.isArray(patch.skillIds)) {
    const validIds = libraryIds(d)
    patch.skillIds = (patch.skillIds as string[]).filter((sid) => validIds.has(sid))
  }
  if (!d.db.updateConversation(id, patch as Parameters<ConversationStore['updateConversation']>[1])) return conversationNotFound(c)
  return c.json(d.db.getConversation(id)!)
}

function libraryIds(d: Deps): Set<string> {
  return new Set(new SkillStore(d.store.dir()).list().map((s) => s.id))
}
