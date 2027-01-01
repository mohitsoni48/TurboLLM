// The chat corpus (RTMD-C-002, RTMD-C-011): at least one success per chat route, every refusal it gives on the base
// commit, and a malformed-body case per route that reads a JSON body (listing RTMD-C-011, whose answer changes).
import { attachmentRefId } from '../../../chat/attachments'
import type { CaseDefinition, CaseWorld } from './corpus'
import { PNG_1X1, VOICE_CLIP } from './fixtures'
import { HOST, LAN_K, OPEN_LAN, REMOTE } from './rtmd-daemon'
import { SseReader } from './sse'

export const MALFORMED_BODY = '{"content":'
export const UNKNOWN_CONV = 'rtmd-unknown-conversation'
const FIX = ['RTMD-C-011']
const conv = (id: string, rest = '') => `/api/v1/conversations/${id}${rest}`
const post = (body?: unknown) => ({ method: 'POST', ...(body === undefined ? {} : { body }) })
const patch = (body: unknown) => ({ method: 'PATCH', body })
const put = (body: unknown) => ({ method: 'PUT', body })

type ChatCase = CaseDefinition<CaseWorld>

const folders: ChatCase[] = [
  { id: 'ch-folders-list', criteria: ['RTMD-C-002.1'], group: 'folders', route: 'GET /api/v1/folders', fresh: true, prepare: async (w) => {
    await w.fx.folder('Listed')
    return { caller: HOST, path: '/api/v1/folders' }
  } },
  { id: 'ch-folder-create', criteria: ['RTMD-C-002.1'], group: 'folders', route: 'POST /api/v1/folders', prepare: async () => ({ caller: HOST, path: '/api/v1/folders', ...post({ name: 'Created' }) }) },
  { id: 'ch-folder-create-empty', criteria: ['RTMD-C-002.1'], group: 'folders', route: 'POST /api/v1/folders', prepare: async () => ({ caller: HOST, path: '/api/v1/folders', ...post({ name: '  ' }) }) },
  { id: 'ch-folder-create-not-string', criteria: ['RTMD-C-002.1'], group: 'folders', route: 'POST /api/v1/folders', prepare: async () => ({ caller: HOST, path: '/api/v1/folders', ...post({ name: 5 }) }) },
  { id: 'ch-folder-create-not-object', criteria: ['RTMD-C-002.1'], group: 'folders', route: 'POST /api/v1/folders', prepare: async () => ({ caller: HOST, path: '/api/v1/folders', ...post([1]) }) },
  { id: 'ch-folder-create-malformed', criteria: ['RTMD-C-011.5'], group: 'folders', route: 'POST /api/v1/folders', changedBy: FIX, malformed: 'chat', prepare: async () => ({ caller: HOST, path: '/api/v1/folders', ...post(MALFORMED_BODY) }) },
  { id: 'ch-folder-rename', criteria: ['RTMD-C-002.1'], group: 'folders', route: 'PATCH /api/v1/folders/:id', prepare: async (w) => ({ caller: HOST, path: `/api/v1/folders/${await w.fx.folder()}`, ...patch({ name: 'Renamed' }) }) },
  { id: 'ch-folder-rename-404', criteria: ['RTMD-C-002.1'], group: 'folders', route: 'PATCH /api/v1/folders/:id', prepare: async () => ({ caller: HOST, path: '/api/v1/folders/rtmd-unknown-folder', ...patch({ name: 'Renamed' }) }) },
  { id: 'ch-folder-rename-empty', criteria: ['RTMD-C-002.1'], group: 'folders', route: 'PATCH /api/v1/folders/:id', prepare: async (w) => ({ caller: HOST, path: `/api/v1/folders/${await w.fx.folder()}`, ...patch({ name: '' }) }) },
  { id: 'ch-folder-rename-malformed', criteria: ['RTMD-C-011.5'], group: 'folders', route: 'PATCH /api/v1/folders/:id', changedBy: FIX, malformed: 'chat', prepare: async (w) => ({ caller: HOST, path: `/api/v1/folders/${await w.fx.folder()}`, ...patch(MALFORMED_BODY) }) },
  { id: 'ch-folder-delete', criteria: ['RTMD-C-002.1'], group: 'folders', route: 'DELETE /api/v1/folders/:id', prepare: async (w) => ({ caller: HOST, path: `/api/v1/folders/${await w.fx.folder()}`, method: 'DELETE' }) },
  { id: 'ch-folder-delete-404', criteria: ['RTMD-C-002.1'], group: 'folders', route: 'DELETE /api/v1/folders/:id', prepare: async () => ({ caller: HOST, path: '/api/v1/folders/rtmd-unknown-folder', method: 'DELETE' }) },
]

const memoryAndUsage: ChatCase[] = [
  { id: 'ch-memory-list', criteria: ['RTMD-C-002.1'], group: 'memory and usage', route: 'GET /api/v1/memory', fresh: true, prepare: async (w) => {
    w.fx.memoryFact()
    return { caller: HOST, path: '/api/v1/memory' }
  } },
  { id: 'ch-memory-list-unknown-cursor', criteria: ['RTMD-C-002.1'], group: 'memory and usage', route: 'GET /api/v1/memory', prepare: async () => ({ caller: HOST, path: '/api/v1/memory?cursor=rtmd-never-issued' }) },
  { id: 'ch-memory-delete', criteria: ['RTMD-C-002.1'], group: 'memory and usage', route: 'DELETE /api/v1/memory/:id', prepare: async (w) => ({ caller: HOST, path: `/api/v1/memory/${w.fx.memoryFact('The user lives in Lisbon.')}`, method: 'DELETE' }) },
  { id: 'ch-memory-delete-404', criteria: ['RTMD-C-002.1'], group: 'memory and usage', route: 'DELETE /api/v1/memory/:id', prepare: async () => ({ caller: HOST, path: '/api/v1/memory/rtmd-unknown-fact', method: 'DELETE' }) },
  // The usage stats read the clock and the local zone (the window, its hourly buckets, the peak hour): both are fixed
  // from the turn to the answer, so the case answers alike at any time and place.
  { id: 'ch-tokens-usage', criteria: ['RTMD-C-002.1'], group: 'memory and usage', route: 'GET /api/v1/tokens/usage', fresh: true, prepare: async (w) => {
    const resetClock = w.rtmd.fixedClock()
    const resetZone = w.rtmd.fixedZone()
    w.fx.later(async () => {
      resetClock()
      resetZone()
    })
    await w.fx.chatWithTurn()
    return { caller: HOST, path: '/api/v1/tokens/usage?range=7d' }
  }, settle: (w) => w.fx.settleLater() },
]

const tools: ChatCase[] = [{ id: 'ch-tools-list', criteria: ['RTMD-C-002.1'], group: 'tool approvals', route: 'GET /api/v1/tools', prepare: async () => ({ caller: HOST, path: '/api/v1/tools' }) }]

const conversations: ChatCase[] = [
  {
    id: 'ch-conv-list-first-page',
    criteria: ['RTMD-C-002.2'],
    group: 'conversations',
    route: 'GET /api/v1/conversations',
    fresh: true,
    prepare: async (w) => {
      await w.fx.conversationsInOrder(['One', 'Two', 'Three'])
      return { caller: HOST, path: '/api/v1/conversations?limit=2' }
    },
  },
  {
    id: 'ch-conv-list-next-page',
    criteria: ['RTMD-C-002.2'],
    group: 'conversations',
    route: 'GET /api/v1/conversations',
    fresh: true,
    prepare: async (w) => {
      await w.fx.conversationsInOrder(['One', 'Two', 'Three'])
      const first = await w.rtmd.json<{ nextCursor: string }>(HOST, '/api/v1/conversations?limit=2')
      return { caller: HOST, path: `/api/v1/conversations?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}` }
    },
  },
  { id: 'ch-conv-list-unknown-cursor', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'GET /api/v1/conversations', prepare: async () => ({ caller: HOST, path: '/api/v1/conversations?cursor=rtmd-never-issued' }) },
  { id: 'ch-conv-create', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'POST /api/v1/conversations', prepare: async () => ({ caller: HOST, path: '/api/v1/conversations', ...post({ title: 'Created', systemPrompt: 'Be brief.' }) }) },
  { id: 'ch-conv-create-bad-field', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'POST /api/v1/conversations', prepare: async () => ({ caller: HOST, path: '/api/v1/conversations', ...post({ title: 7 }) }) },
  { id: 'ch-conv-create-malformed', criteria: ['RTMD-C-011.5'], group: 'conversations', route: 'POST /api/v1/conversations', changedBy: FIX, malformed: 'chat', prepare: async () => ({ caller: HOST, path: '/api/v1/conversations', ...post(MALFORMED_BODY) }) },
  {
    id: 'ch-conv-read',
    criteria: ['RTMD-C-002.2'],
    group: 'conversations',
    route: 'GET /api/v1/conversations/:id',
    prepare: async (w) => {
      const id = await w.fx.conversation()
      await w.fx.sendWith(id, { content: 'Summarise the document', docContext: 'RTMD STORED DOCUMENT TEXT' })
      return { caller: HOST, path: conv(id) }
    },
  },
  { id: 'ch-conv-read-404', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'GET /api/v1/conversations/:id', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV) }) },
  { id: 'ch-conv-update', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'PATCH /api/v1/conversations/:id', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation()), ...patch({ title: 'Updated' }) }) },
  { id: 'ch-conv-update-404', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'PATCH /api/v1/conversations/:id', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV), ...patch({ title: 'Updated' }) }) },
  { id: 'ch-conv-update-bad-field', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'PATCH /api/v1/conversations/:id', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation()), ...patch({ title: false }) }) },
  { id: 'ch-conv-update-malformed', criteria: ['RTMD-C-011.5'], group: 'conversations', route: 'PATCH /api/v1/conversations/:id', changedBy: FIX, malformed: 'chat', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation()), ...patch(MALFORMED_BODY) }) },
  { id: 'ch-conv-delete', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'DELETE /api/v1/conversations/:id', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation()), method: 'DELETE' }) },
  { id: 'ch-conv-delete-404', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'DELETE /api/v1/conversations/:id', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV), method: 'DELETE' }) },
  {
    id: 'ch-conv-folder-move',
    criteria: ['RTMD-C-002.2'],
    group: 'conversations',
    route: 'PATCH /api/v1/conversations/:id/folder',
    prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/folder'), ...patch({ folderId: await w.fx.folder() }) }),
  },
  { id: 'ch-conv-folder-move-unknown-folder', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'PATCH /api/v1/conversations/:id/folder', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/folder'), ...patch({ folderId: 'rtmd-unknown-folder' }) }) },
  { id: 'ch-conv-folder-move-404', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'PATCH /api/v1/conversations/:id/folder', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV, '/folder'), ...patch({ folderId: null }) }) },
  { id: 'ch-conv-folder-move-not-string', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'PATCH /api/v1/conversations/:id/folder', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/folder'), ...patch({ folderId: 3 }) }) },
  { id: 'ch-conv-folder-move-malformed', criteria: ['RTMD-C-011.5'], group: 'conversations', route: 'PATCH /api/v1/conversations/:id/folder', changedBy: FIX, malformed: 'chat', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/folder'), ...patch(MALFORMED_BODY) }) },
  { id: 'ch-save-skill', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'POST /api/v1/conversations/:id/save-skill', prepare: async (w) => ({ caller: HOST, path: conv((await w.fx.chatWithTurn()).convId, '/save-skill'), ...post() }) },
  { id: 'ch-save-skill-404', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'POST /api/v1/conversations/:id/save-skill', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV, '/save-skill'), ...post() }) },
  { id: 'ch-save-skill-remote', criteria: ['RTMD-C-002.2'], group: 'conversations', route: 'POST /api/v1/conversations/:id/save-skill', prepare: async (w) => ({ caller: REMOTE, path: conv(await w.fx.conversation(), '/save-skill'), ...post() }) },
]

const approve = (convId: string, callId: string) => conv(convId, `/tool-calls/${callId}/approve`)
const approvals: ChatCase[] = [
  ...(['allow', 'deny', 'allow_chat', 'always_allow'] as const).map(
    (decision): ChatCase => ({
      id: `ch-approve-${decision.replace('_', '-')}`,
      criteria: ['RTMD-C-002.5'],
      group: 'tool approvals',
      route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve',
      prepare: async (w) => {
        const id = await w.fx.conversation()
        const pending = w.fx.pendingApproval(id, 'fetch_url', `call_${decision}`)
        return { caller: HOST, path: approve(id, pending.callId), ...post({ toolName: 'fetch_url', decision }) }
      },
    }),
  ),
  { id: 'ch-approve-no-pending', criteria: ['RTMD-C-002.5'], group: 'tool approvals', route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve', prepare: async (w) => ({ caller: HOST, path: approve(await w.fx.conversation(), 'call_none'), ...post({ toolName: 'fetch_url', decision: 'allow' }) }) },
  { id: 'ch-approve-unknown-conversation', criteria: ['RTMD-C-002.5'], group: 'tool approvals', route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve', prepare: async () => ({ caller: HOST, path: approve(UNKNOWN_CONV, 'call_x'), ...post({ toolName: 'fetch_url', decision: 'allow' }) }) },
  { id: 'ch-approve-no-tool-name', criteria: ['RTMD-C-002.5'], group: 'tool approvals', route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve', prepare: async (w) => ({ caller: HOST, path: approve(await w.fx.conversation(), 'call_x'), ...post({ decision: 'allow' }) }) },
  { id: 'ch-approve-tool-name-not-string', criteria: ['RTMD-C-002.5'], group: 'tool approvals', route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve', prepare: async (w) => ({ caller: HOST, path: approve(await w.fx.conversation(), 'call_x'), ...post({ toolName: 4, decision: 'allow' }) }) },
  { id: 'ch-approve-bad-decision', criteria: ['RTMD-C-002.5'], group: 'tool approvals', route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve', prepare: async (w) => ({ caller: HOST, path: approve(await w.fx.conversation(), 'call_x'), ...post({ toolName: 'fetch_url', decision: 'maybe' }) }) },
  { id: 'ch-approve-always-ask-tool', criteria: ['RTMD-C-002.5'], group: 'tool approvals', route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve', prepare: async (w) => ({ caller: HOST, path: approve(await w.fx.conversation(), 'call_x'), ...post({ toolName: 'run_python', decision: 'allow_chat' }) }) },
  {
    id: 'ch-approve-code-allow-remote',
    criteria: ['RTMD-C-002.5'],
    group: 'tool approvals',
    route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve',
    prepare: async (w) => {
      const id = w.fx.codeConversation()
      const pending = w.fx.pendingApproval(id, 'bash', 'call_code_remote')
      return { caller: REMOTE, path: approve(id, pending.callId), ...post({ toolName: 'bash', decision: 'allow' }) }
    },
  },
  {
    id: 'ch-approve-mcp-allow-remote',
    criteria: ['RTMD-C-002.5'],
    group: 'tool approvals',
    route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve',
    prepare: async (w) => {
      const id = await w.fx.conversation()
      const pending = w.fx.pendingApproval(id, 'mcp__rtmd__lookup', 'call_mcp_remote')
      return { caller: REMOTE, path: approve(id, pending.callId), ...post({ toolName: 'mcp__rtmd__lookup', decision: 'allow' }) }
    },
  },
  {
    id: 'ch-approve-always-allow-remote',
    criteria: ['RTMD-C-002.5'],
    group: 'tool approvals',
    route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve',
    prepare: async (w) => {
      const id = await w.fx.conversation()
      const pending = w.fx.pendingApproval(id, 'fetch_url', 'call_always_remote')
      return { caller: REMOTE, path: approve(id, pending.callId), ...post({ toolName: 'fetch_url', decision: 'always_allow' }) }
    },
  },
  {
    id: 'ch-approve-always-allow-open-lan',
    criteria: ['RTMD-C-002.5'],
    group: 'tool approvals',
    route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve',
    prepare: async (w) => {
      const id = await w.fx.conversation()
      const pending = w.fx.pendingApproval(id, 'fetch_url', 'call_always_open')
      return { caller: OPEN_LAN, path: approve(id, pending.callId), ...post({ toolName: 'fetch_url', decision: 'always_allow' }) }
    },
  },
  {
    id: 'ch-approve-allow-chat-denied-tool-open-lan',
    criteria: ['RTMD-C-002.5'],
    group: 'tool approvals',
    route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve',
    prepare: async (w) => {
      w.rtmd.deps.store.update((c) => {
        c.tools.toolPolicies = { ...(c.tools.toolPolicies ?? {}), web_search: 'deny' }
      })
      const id = await w.fx.conversation()
      const pending = w.fx.pendingApproval(id, 'web_search', 'call_denied_open')
      return { caller: OPEN_LAN, path: approve(id, pending.callId), ...post({ toolName: 'web_search', decision: 'allow_chat' }) }
    },
  },
  { id: 'ch-approve-malformed', criteria: ['RTMD-C-011.5'], group: 'tool approvals', route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve', changedBy: FIX, malformed: 'chat', prepare: async (w) => ({ caller: HOST, path: approve(await w.fx.conversation(), 'call_x'), ...post(MALFORMED_BODY) }) },
]

const runControl: ChatCase[] = [
  ...[false, true].map(
    (withMessageId): ChatCase => ({
      id: `ch-stop-running${withMessageId ? '-message' : ''}`,
      criteria: ['RTMD-C-002.7'],
      group: 'run control',
      route: 'POST /api/v1/chat/stop',
      prepare: async (w) => {
        const id = await w.fx.conversation()
        const paused = await w.fx.pausedTurn(id, `stop-${withMessageId}`)
        w.fx.later(paused.release)
        return { caller: HOST, path: '/api/v1/chat/stop', ...post({ conversationId: id, ...(withMessageId ? { messageId: paused.ids.replyId } : {}) }) }
      },
      settle: (w) => w.fx.settleLater(),
    }),
  ),
  { id: 'ch-stop-idle', criteria: ['RTMD-C-002.7'], group: 'run control', route: 'POST /api/v1/chat/stop', prepare: async (w) => ({ caller: HOST, path: '/api/v1/chat/stop', ...post({ conversationId: await w.fx.conversation() }) }) },
  { id: 'ch-stop-idle-message', criteria: ['RTMD-C-002.7'], group: 'run control', route: 'POST /api/v1/chat/stop', prepare: async (w) => ({ caller: HOST, path: '/api/v1/chat/stop', ...post({ conversationId: await w.fx.conversation(), messageId: 'rtmd-unknown-reply' }) }) },
  { id: 'ch-stop-no-conversation', criteria: ['RTMD-C-002.7'], group: 'run control', route: 'POST /api/v1/chat/stop', prepare: async () => ({ caller: HOST, path: '/api/v1/chat/stop', ...post({}) }) },
  { id: 'ch-stop-not-string', criteria: ['RTMD-C-002.7'], group: 'run control', route: 'POST /api/v1/chat/stop', prepare: async () => ({ caller: HOST, path: '/api/v1/chat/stop', ...post({ conversationId: 9 }) }) },
  { id: 'ch-stop-malformed', criteria: ['RTMD-C-011.5'], group: 'run control', route: 'POST /api/v1/chat/stop', changedBy: FIX, malformed: 'chat', prepare: async () => ({ caller: HOST, path: '/api/v1/chat/stop', ...post(MALFORMED_BODY) }) },
  { id: 'ch-heard-text-reply-chars', criteria: ['RTMD-C-002.4'], group: 'run control', route: 'POST /api/v1/conversations/:id/messages/:msgId/heard', prepare: async (w) => heardOn(await w.fx.chatWithTurn(), { heardChars: 3 }) },
  { id: 'ch-heard-not-spoken-reply', criteria: ['RTMD-C-002.4'], group: 'run control', route: 'POST /api/v1/conversations/:id/messages/:msgId/heard', prepare: async (w) => heardOn(await w.fx.chatWithTurn(), { heardMs: 100 }) },
  {
    id: 'ch-heard-spoken-reply',
    criteria: ['RTMD-C-002.4'],
    group: 'run control',
    route: 'POST /api/v1/conversations/:id/messages/:msgId/heard',
    prepare: async (w) => {
      const id = await w.fx.conversation()
      const question = w.rtmd.db.addMessage(id, 'user', 'Say something')
      const [clip] = await w.rtmd.db.attachments.save([VOICE_CLIP])
      const reply = w.rtmd.db.addMessage(id, 'assistant', 'Spoken words.', { attachments: [clip] })
      return heardOn({ convId: id, userId: question.id, replyId: reply.id }, { heardChars: 2 })
    },
  },
  { id: 'ch-heard-question', criteria: ['RTMD-C-002.4'], group: 'run control', route: 'POST /api/v1/conversations/:id/messages/:msgId/heard', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return heardOn({ ...turn, replyId: turn.userId }, { heardChars: 1 })
  } },
  { id: 'ch-heard-bad-report', criteria: ['RTMD-C-002.4'], group: 'run control', route: 'POST /api/v1/conversations/:id/messages/:msgId/heard', prepare: async (w) => heardOn(await w.fx.chatWithTurn(), { heardMs: -1 }) },
  { id: 'ch-heard-unknown-conversation', criteria: ['RTMD-C-002.4'], group: 'run control', route: 'POST /api/v1/conversations/:id/messages/:msgId/heard', prepare: async () => heardOn({ convId: UNKNOWN_CONV, userId: 'x', replyId: 'rtmd-unknown-reply' }, { heardChars: 1 }) },
  { id: 'ch-heard-unknown-message', criteria: ['RTMD-C-002.4'], group: 'run control', route: 'POST /api/v1/conversations/:id/messages/:msgId/heard', prepare: async (w) => heardOn({ convId: await w.fx.conversation(), userId: 'x', replyId: 'rtmd-unknown-reply' }, { heardChars: 1 }) },
  { id: 'ch-heard-malformed', criteria: ['RTMD-C-011.5'], group: 'run control', route: 'POST /api/v1/conversations/:id/messages/:msgId/heard', changedBy: FIX, malformed: 'chat', prepare: async (w) => heardOn(await w.fx.chatWithTurn(), MALFORMED_BODY) },
  { id: 'ch-viewer-idle', criteria: ['RTMD-C-008.2'], group: 'run control', route: 'GET /api/v1/conversations/:id/stream', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/stream') }) },
  {
    id: 'ch-viewer-run-from-3',
    criteria: ['RTMD-C-008.1'],
    group: 'run control',
    route: 'GET /api/v1/conversations/:id/stream',
    prepare: async (w) => {
      const turn = await w.fx.chatWithTurn()
      return { caller: HOST, path: conv(turn.convId, `/stream?run=${turn.replyId}&fromSeq=3`) }
    },
  },
  { id: 'ch-viewer-404', criteria: ['RTMD-C-008.2'], group: 'run control', route: 'GET /api/v1/conversations/:id/stream', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV, '/stream') }) },
]

function heardOn(turn: { convId: string; userId?: string; replyId: string }, body: unknown) {
  return { caller: HOST, path: conv(turn.convId, `/messages/${turn.replyId}/heard`), ...post(body) }
}

const message = (convId: string, msgId: string, rest = '') => conv(convId, `/messages/${msgId}${rest}`)
const messageActions: ChatCase[] = [
  { id: 'ch-edit-question', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'PUT /api/v1/conversations/:id/messages/:msgId', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: message(turn.convId, turn.userId), ...put({ content: 'Edited question' }) }
  } },
  { id: 'ch-edit-reply', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'PUT /api/v1/conversations/:id/messages/:msgId', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: message(turn.convId, turn.replyId), ...put({ content: 'Edited reply' }) }
  } },
  { id: 'ch-edit-inactive-question', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'PUT /api/v1/conversations/:id/messages/:msgId', prepare: async (w) => {
    const chat = await w.fx.chatWithInactiveQuestion()
    return { caller: HOST, path: message(chat.convId, chat.inactiveQuestionId), ...put({ content: 'Edited again' }) }
  } },
  { id: 'ch-edit-404', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'PUT /api/v1/conversations/:id/messages/:msgId', prepare: async (w) => ({ caller: HOST, path: message(await w.fx.conversation(), 'rtmd-unknown-message'), ...put({ content: 'x' }) }) },
  { id: 'ch-edit-empty', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'PUT /api/v1/conversations/:id/messages/:msgId', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: message(turn.convId, turn.userId), ...put({ content: ' ' }) }
  } },
  { id: 'ch-edit-not-string', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'PUT /api/v1/conversations/:id/messages/:msgId', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: message(turn.convId, turn.userId), ...put({ content: 1 }) }
  } },
  {
    id: 'ch-edit-busy',
    criteria: ['RTMD-C-002.4'],
    group: 'message actions',
    route: 'PUT /api/v1/conversations/:id/messages/:msgId',
    prepare: async (w) => {
      const turn = await w.fx.chatWithTurn()
      const paused = await w.fx.pausedTurn(turn.convId, 'edit-busy')
      w.fx.later(paused.release)
      return { caller: HOST, path: message(turn.convId, turn.userId), ...put({ content: 'Edited while busy' }) }
    },
    settle: (w) => w.fx.settleLater(),
  },
  { id: 'ch-edit-malformed', criteria: ['RTMD-C-011.5'], group: 'message actions', route: 'PUT /api/v1/conversations/:id/messages/:msgId', changedBy: FIX, malformed: 'chat', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: message(turn.convId, turn.userId), ...put(MALFORMED_BODY) }
  } },
  { id: 'ch-delete-message', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'DELETE /api/v1/conversations/:id/messages/:msgId', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: message(turn.convId, turn.replyId), method: 'DELETE' }
  } },
  { id: 'ch-delete-message-404', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'DELETE /api/v1/conversations/:id/messages/:msgId', prepare: async (w) => ({ caller: HOST, path: message(await w.fx.conversation(), 'rtmd-unknown-message'), method: 'DELETE' }) },
  { id: 'ch-variants', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'GET /api/v1/conversations/:id/messages/:msgId/variants', prepare: async (w) => {
    const chat = await w.fx.chatWithVariants()
    return { caller: HOST, path: message(chat.convId, chat.replyId, '/variants') }
  } },
  { id: 'ch-variants-single', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'GET /api/v1/conversations/:id/messages/:msgId/variants', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: message(turn.convId, turn.replyId, '/variants') }
  } },
  { id: 'ch-variants-404', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'GET /api/v1/conversations/:id/messages/:msgId/variants', prepare: async (w) => ({ caller: HOST, path: message(await w.fx.conversation(), 'rtmd-unknown-message', '/variants') }) },
  { id: 'ch-activate', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'POST /api/v1/conversations/:id/messages/:msgId/activate', prepare: async (w) => {
    const chat = await w.fx.chatWithVariants()
    return { caller: HOST, path: message(chat.convId, chat.firstReplyId, '/activate'), ...post({}) }
  } },
  { id: 'ch-activate-no-variants', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'POST /api/v1/conversations/:id/messages/:msgId/activate', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: message(turn.convId, turn.replyId, '/activate'), ...post({}) }
  } },
  { id: 'ch-activate-404', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'POST /api/v1/conversations/:id/messages/:msgId/activate', prepare: async (w) => ({ caller: HOST, path: message(await w.fx.conversation(), 'rtmd-unknown-message', '/activate'), ...post({}) }) },
  { id: 'ch-fork', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'POST /api/v1/conversations/:id/fork', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: conv(turn.convId, '/fork'), ...post({ messageId: turn.replyId }) }
  } },
  { id: 'ch-fork-no-message', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'POST /api/v1/conversations/:id/fork', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/fork'), ...post({}) }) },
  { id: 'ch-fork-404', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'POST /api/v1/conversations/:id/fork', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV, '/fork'), ...post({ messageId: 'x' }) }) },
  { id: 'ch-fork-code', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'POST /api/v1/conversations/:id/fork', prepare: async (w) => ({ caller: HOST, path: conv(w.fx.codeConversation(), '/fork'), ...post({ messageId: 'x' }) }) },
  { id: 'ch-fork-foreign-message', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'POST /api/v1/conversations/:id/fork', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/fork'), ...post({ messageId: 'rtmd-unknown-message' }) }) },
  { id: 'ch-fork-malformed', criteria: ['RTMD-C-011.5'], group: 'message actions', route: 'POST /api/v1/conversations/:id/fork', changedBy: FIX, malformed: 'chat', prepare: async (w) => ({ caller: HOST, path: conv((await w.fx.chatWithTurn()).convId, '/fork'), ...post(MALFORMED_BODY) }) },
  { id: 'ch-legacy-regenerate', criteria: ['RTMD-C-002.4'], group: 'message actions', route: 'POST /api/v1/conversations/:id/regenerate', prepare: async (w) => ({ caller: HOST, path: conv((await w.fx.chatWithTurn()).convId, '/regenerate'), ...post() }) },
  {
    id: 'ch-legacy-regenerate-busy',
    criteria: ['RTMD-C-002.4'],
    group: 'message actions',
    route: 'POST /api/v1/conversations/:id/regenerate',
    prepare: async (w) => {
      const id = await w.fx.conversation()
      const paused = await w.fx.pausedTurn(id, 'regenerate-busy')
      w.fx.later(paused.release)
      return { caller: HOST, path: conv(id, '/regenerate'), ...post() }
    },
    settle: (w) => w.fx.settleLater(),
  },
]

const compaction: ChatCase[] = [
  { id: 'ch-compact-404', criteria: ['RTMD-C-002.6'], group: 'compaction', route: 'POST /api/v1/conversations/:id/compact', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV, '/compact'), ...post({}) }) },
  { id: 'ch-compact-nothing', criteria: ['RTMD-C-002.6'], group: 'compaction', route: 'POST /api/v1/conversations/:id/compact', prepare: async (w) => ({ caller: HOST, path: conv((await w.fx.chatWithTurn()).convId, '/compact'), ...post({}) }) },
  { id: 'ch-compact', criteria: ['RTMD-C-002.6'], group: 'compaction', route: 'POST /api/v1/conversations/:id/compact', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.longChat(), '/compact'), ...post({}) }) },
  {
    id: 'ch-compact-in-progress',
    criteria: ['RTMD-C-002.6'],
    group: 'compaction',
    route: 'POST /api/v1/conversations/:id/compact',
    prepare: async (w) => {
      const id = await w.fx.longChat()
      w.fx.later(await w.fx.pausedCompaction(id, 'compact-busy'))
      return { caller: HOST, path: conv(id, '/compact'), ...post({}) }
    },
    settle: (w) => w.fx.settleLater(),
  },
  { id: 'ch-compact-model-not-string', criteria: ['RTMD-C-002.6'], group: 'compaction', route: 'POST /api/v1/conversations/:id/compact', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/compact'), ...post({ model: 1 }) }) },
  { id: 'ch-compact-malformed', criteria: ['RTMD-C-011.5'], group: 'compaction', route: 'POST /api/v1/conversations/:id/compact', changedBy: FIX, malformed: 'chat', prepare: async (w) => ({ caller: HOST, path: conv((await w.fx.chatWithTurn()).convId, '/compact'), ...post(MALFORMED_BODY) }) },
  {
    id: 'ch-compact-delete',
    criteria: ['RTMD-C-002.6'],
    group: 'compaction',
    route: 'DELETE /api/v1/conversations/:id/compact',
    prepare: async (w) => {
      const id = await w.fx.longChat()
      await w.rtmd.json(HOST, conv(id, '/compact'), post({}))
      return { caller: HOST, path: conv(id, '/compact'), method: 'DELETE' }
    },
  },
  { id: 'ch-compact-delete-404', criteria: ['RTMD-C-002.6'], group: 'compaction', route: 'DELETE /api/v1/conversations/:id/compact', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV, '/compact'), method: 'DELETE' }) },
  {
    id: 'ch-compact-delete-in-progress',
    criteria: ['RTMD-C-002.6'],
    group: 'compaction',
    route: 'DELETE /api/v1/conversations/:id/compact',
    prepare: async (w) => {
      const id = await w.fx.longChat()
      w.fx.later(await w.fx.pausedCompaction(id, 'compact-delete-busy'))
      return { caller: HOST, path: conv(id, '/compact'), method: 'DELETE' }
    },
    settle: (w) => w.fx.settleLater(),
  },
]

const exportAndShare: ChatCase[] = [
  {
    id: 'ch-attachment-download',
    criteria: ['RTMD-C-002.3'],
    group: 'export',
    route: 'GET /api/v1/attachments/:id',
    prepare: async (w) => {
      const id = await w.fx.conversation()
      await w.fx.sendWith(id, { content: 'Look at this', images: [PNG_1X1] })
      const [question] = w.rtmd.db.getMessages(id)
      return { caller: HOST, path: `/api/v1/attachments/${attachmentRefId(question.attachments[0])}` }
    },
  },
  { id: 'ch-attachment-404', criteria: ['RTMD-C-002.3'], group: 'export', route: 'GET /api/v1/attachments/:id', prepare: async () => ({ caller: HOST, path: `/api/v1/attachments/${'0'.repeat(64)}.png` }) },
  { id: 'ch-export-debug', criteria: ['RTMD-C-002.3'], group: 'export', route: 'GET /api/v1/conversations/:id/export', prepare: async (w) => ({ caller: HOST, path: conv((await w.fx.chatWithTurn()).convId, '/export') }) },
  {
    id: 'ch-export-file',
    criteria: ['RTMD-C-002.3'],
    group: 'export',
    route: 'GET /api/v1/conversations/:id/export',
    headers: ['content-disposition'],
    prepare: async (w) => {
      const turn = await w.fx.chatWithTurn()
      const reset = w.rtmd.fixedClock()
      w.fx.later(async () => reset())
      return { caller: HOST, path: conv(turn.convId, '/export?format=export&tz=UTC') }
    },
    settle: (w) => w.fx.settleLater(),
  },
  { id: 'ch-export-404', criteria: ['RTMD-C-002.3'], group: 'export', route: 'GET /api/v1/conversations/:id/export', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV, '/export') }) },
  { id: 'ch-share-url', criteria: ['RTMD-C-002.3'], group: 'share', route: 'GET /api/v1/conversations/:id/share-url', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/share-url') }) },
  { id: 'ch-share-url-404', criteria: ['RTMD-C-002.3'], group: 'share', route: 'GET /api/v1/conversations/:id/share-url', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV, '/share-url') }) },
]

/** Send, continue and Regenerate: the accepted streams and the malformed bodies (the refusals are in send-cases.ts). */
const turns: ChatCase[] = [
  { id: 'ch-send-stream', criteria: ['RTMD-C-005.4'], group: 'send', route: 'POST /api/v1/conversations/:id/messages', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/messages'), ...post({ content: 'Count to six' }) }) },
  { id: 'ch-send-malformed', criteria: ['RTMD-C-011.1', 'RTMD-C-011.5'], group: 'send', route: 'POST /api/v1/conversations/:id/messages', changedBy: FIX, malformed: 'chat', prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/messages'), ...post(MALFORMED_BODY) }) },
  { id: 'ch-send-malformed-unknown-conversation', criteria: ['RTMD-C-011.9'], group: 'send', route: 'POST /api/v1/conversations/:id/messages', changedBy: FIX, malformed: 'chat', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV, '/messages'), ...post(MALFORMED_BODY) }) },
  {
    id: 'ch-send-malformed-over-cap',
    criteria: ['RTMD-C-011.11'],
    group: 'send',
    route: 'POST /api/v1/conversations/:id/messages',
    prepare: async (w) => ({ caller: HOST, path: conv(await w.fx.conversation(), '/messages'), ...post(MALFORMED_BODY), headers: { 'content-length': String(w.fx.sendCap + 1) } }),
  },
  {
    id: 'ch-send-malformed-code-gate',
    criteria: ['RTMD-C-011.12'],
    group: 'send',
    route: 'POST /api/v1/conversations/:id/messages',
    prepare: async (w) => ({ caller: OPEN_LAN, path: conv(w.fx.codeConversation(), '/messages'), ...post(MALFORMED_BODY) }),
  },
  { id: 'ch-continue-plain', criteria: ['RTMD-C-011.6'], group: 'continue', route: 'POST /api/v1/conversations/:id/continue', prepare: async (w) => ({ caller: HOST, path: conv((await w.fx.chatWithTurn()).convId, '/continue'), method: 'POST' }) },
  { id: 'ch-continue-plain-empty-body', criteria: ['RTMD-C-011.6'], group: 'continue', route: 'POST /api/v1/conversations/:id/continue', prepare: async (w) => ({ caller: HOST, path: conv((await w.fx.chatWithTurn()).convId, '/continue'), ...post(''), headers: { 'content-type': 'application/json' } }) },
  { id: 'ch-continue-malformed', criteria: ['RTMD-C-011.2', 'RTMD-C-011.5'], group: 'continue', route: 'POST /api/v1/conversations/:id/continue', changedBy: FIX, malformed: 'chat', prepare: async (w) => ({ caller: HOST, path: conv((await w.fx.chatWithTurn()).convId, '/continue'), ...post(MALFORMED_BODY) }) },
  { id: 'ch-continue-malformed-unknown-conversation', criteria: ['RTMD-C-011.10'], group: 'continue', route: 'POST /api/v1/conversations/:id/continue', changedBy: FIX, malformed: 'chat', prepare: async () => ({ caller: HOST, path: conv(UNKNOWN_CONV, '/continue'), ...post(MALFORMED_BODY) }) },
  { id: 'ch-regenerate-stream', criteria: ['RTMD-C-007.5'], group: 'continue', route: 'POST /api/v1/conversations/:id/continue', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: conv(turn.convId, '/continue'), ...post({ regenerate: true, messageId: turn.replyId }) }
  } },
  { id: 'ch-regenerate-stale', criteria: ['RTMD-C-007.2'], group: 'continue', route: 'POST /api/v1/conversations/:id/continue', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: conv(turn.convId, '/continue'), ...post({ regenerate: true, messageId: turn.userId }) }
  } },
  { id: 'ch-continue-edit-and-regenerate', criteria: ['RTMD-C-007.3'], group: 'continue', route: 'POST /api/v1/conversations/:id/continue', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    return { caller: HOST, path: conv(turn.convId, '/continue'), ...post({ regenerate: true, edit: { messageId: turn.userId, content: 'Edited' } }) }
  } },
  { id: 'ch-continue-edit-inactive', criteria: ['RTMD-C-007.3'], group: 'continue', route: 'POST /api/v1/conversations/:id/continue', prepare: async (w) => {
    const chat = await w.fx.chatWithInactiveQuestion()
    return { caller: HOST, path: conv(chat.convId, '/continue'), ...post({ edit: { messageId: chat.inactiveQuestionId, content: 'Edited' } }) }
  } },
  {
    id: 'ch-regenerate-upstream-refused',
    criteria: ['RTMD-C-007.1'],
    group: 'continue',
    route: 'POST /api/v1/conversations/:id/continue',
    prepare: async (w) => {
      const turn = await w.fx.chatWithTurn()
      w.rtmd.model.up = false
      return { caller: HOST, path: conv(turn.convId, '/continue'), ...post({ regenerate: true, messageId: turn.replyId }) }
    },
    settle: async (w) => {
      w.rtmd.model.up = true
    },
  },
]

/** Code and MCP-routine conversations through the chat routes (RTMD-C-001.2 to RTMD-C-001.4). The keyless caller the
 *  gate refuses on the base commit is an open-LAN peer (see the test author's report: with a key required, lanAuth
 *  answers a keyless LAN peer 401 before the gate). */
const gate: ChatCase[] = [
  ...(['open', 'keyed'] as const).flatMap((who): ChatCase[] => {
    const caller = who === 'open' ? OPEN_LAN : LAN_K
    const criteria = ['RTMD-C-001.2']
    return [
      { id: `ch-gate-code-read-${who}`, criteria, group: 'gate', route: 'GET /api/v1/conversations/:id', prepare: async (w) => ({ caller, path: conv(w.fx.codeConversation()) }) },
      { id: `ch-gate-code-edit-${who}`, criteria, group: 'gate', route: 'PUT /api/v1/conversations/:id/messages/:msgId', prepare: async (w) => {
        const id = w.fx.codeConversation()
        const [question] = w.rtmd.db.getMessages(id)
        return { caller, path: message(id, question.id), ...put({ content: 'Rewritten task' }) }
      } },
      { id: `ch-gate-code-send-${who}`, criteria, group: 'gate', route: 'POST /api/v1/conversations/:id/messages', prepare: async (w) => ({ caller, path: conv(w.fx.codeConversation(), '/messages'), ...post({ content: 'Through the chat routes' }) }) },
      { id: `ch-gate-code-export-${who}`, criteria, group: 'gate', route: 'GET /api/v1/conversations/:id/export', prepare: async (w) => ({ caller, path: conv(w.fx.codeConversation(), '/export') }) },
    ]
  }),
  ...(['deny', 'allow'] as const).map(
    (decision): ChatCase => ({
      id: `ch-gate-code-approve-${decision}-open`,
      criteria: ['RTMD-C-001.3'],
      group: 'gate',
      route: 'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve',
      prepare: async (w) => {
        const id = w.fx.codeConversation()
        const pending = w.fx.pendingApproval(id, 'bash', `call_code_${decision}`)
        return { caller: OPEN_LAN, path: approve(id, pending.callId), ...post({ toolName: 'bash', decision }) }
      },
    }),
  ),
  ...(['mcp', 'plain'] as const).flatMap((agent): ChatCase[] => {
    const agentId = agent === 'mcp' ? 'rtmd-mcp-agent' : 'rtmd-plain-agent'
    const criteria = ['RTMD-C-001.4']
    return [
      { id: `ch-gate-routine-${agent}-edit`, criteria, group: 'gate', route: 'PUT /api/v1/conversations/:id/messages/:msgId', prepare: async (w) => {
        const run = w.fx.routineRunConversation(agentId)
        return { caller: OPEN_LAN, path: message(run.convId, run.questionId), ...put({ content: 'Rewritten routine question' }) }
      } },
      { id: `ch-gate-routine-${agent}-delete`, criteria, group: 'gate', route: 'DELETE /api/v1/conversations/:id/messages/:msgId', prepare: async (w) => {
        const run = w.fx.routineRunConversation(agentId)
        return { caller: OPEN_LAN, path: message(run.convId, run.questionId), method: 'DELETE' }
      } },
      { id: `ch-gate-routine-${agent}-continue`, criteria, group: 'gate', route: 'POST /api/v1/conversations/:id/continue', prepare: async (w) => ({ caller: OPEN_LAN, path: conv(w.fx.routineRunConversation(agentId).convId, '/continue'), ...post({}) }) },
      { id: `ch-gate-routine-${agent}-read`, criteria, group: 'gate', route: 'GET /api/v1/conversations/:id', prepare: async (w) => ({ caller: OPEN_LAN, path: conv(w.fx.routineRunConversation(agentId).convId) }) },
    ]
  }),
]

export const CHAT_CASES: ChatCase[] = [...folders, ...memoryAndUsage, ...tools, ...conversations, ...approvals, ...runControl, ...messageActions, ...compaction, ...exportAndShare, ...turns, ...gate]

/** Reads an answer's frames to the end (a stream case's settle). */
export async function drain(res: Response): Promise<void> {
  await new SseReader(res).rest()
}
