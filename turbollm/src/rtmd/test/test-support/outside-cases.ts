// Routes outside the refactor's scope (RTMD-C-001.6, RTMD-C-011.7): the conversation import route, the folder file
// routes and the chat agent routes, each with its refusals and a malformed body where it reads one; and the routes
// outside scope that read the shared body reader (a routine, the settings patch, onboarding), each with a malformed
// body. None lists `changedBy`: their answers stay as recorded.
import type { CaseDefinition, CaseWorld } from './corpus'
import { HOST, OPEN_LAN } from './rtmd-daemon'

const MALFORMED_BODY = '{"content":'
const post = (body?: unknown) => ({ method: 'POST', ...(body === undefined ? {} : { body }) })
const put = (body: unknown) => ({ method: 'PUT', body })

type OutsideCase = CaseDefinition<CaseWorld>
const O = 'RTMD-C-001.6'

const importAndFiles: OutsideCase[] = [
  { id: 'out-import', criteria: [O], group: 'import', route: 'POST /api/v1/conversations/import', prepare: async (w) => {
    const turn = await w.fx.chatWithTurn()
    const exported = await (await w.rtmd.call(HOST, `/api/v1/conversations/${turn.convId}/export?format=export&tz=UTC`)).text()
    return { caller: HOST, path: '/api/v1/conversations/import', ...post(exported) }
  } },
  { id: 'out-import-not-export', criteria: [O], group: 'import', route: 'POST /api/v1/conversations/import', prepare: async () => ({ caller: HOST, path: '/api/v1/conversations/import', ...post({ hello: 'world' }) }) },
  { id: 'out-import-malformed', criteria: [O], group: 'import', route: 'POST /api/v1/conversations/import', prepare: async () => ({ caller: HOST, path: '/api/v1/conversations/import', ...post(MALFORMED_BODY) }) },
  { id: 'out-folder-files', criteria: [O], group: 'folder files', route: 'GET /api/v1/folders/:id/files', prepare: async (w) => ({ caller: HOST, path: `/api/v1/folders/${await w.fx.folder()}/files` }) },
  { id: 'out-folder-files-404', criteria: [O], group: 'folder files', route: 'GET /api/v1/folders/:id/files', prepare: async () => ({ caller: HOST, path: '/api/v1/folders/rtmd-unknown-folder/files' }) },
  { id: 'out-folder-file-delete-404', criteria: [O], group: 'folder files', route: 'DELETE /api/v1/folders/:id/files/:fileId', prepare: async (w) => ({ caller: HOST, path: `/api/v1/folders/${await w.fx.folder()}/files/rtmd-unknown-file`, method: 'DELETE' }) },
  { id: 'out-folder-file-content-404', criteria: [O], group: 'folder files', route: 'GET /api/v1/folders/:id/files/:fileId/content', prepare: async (w) => ({ caller: HOST, path: `/api/v1/folders/${await w.fx.folder()}/files/rtmd-unknown-file/content` }) },
  { id: 'out-folder-delete-preview', criteria: [O], group: 'folder files', route: 'GET /api/v1/folders/:id/delete-preview', prepare: async (w) => ({ caller: HOST, path: `/api/v1/folders/${await w.fx.folder()}/delete-preview` }) },
]

const agents: OutsideCase[] = [
  { id: 'out-agents-list', criteria: [O], group: 'chat agents', route: 'GET /api/v1/chat-agents', prepare: async () => ({ caller: HOST, path: '/api/v1/chat-agents' }) },
  { id: 'out-agent-create', criteria: [O], group: 'chat agents', route: 'POST /api/v1/chat-agents', prepare: async () => ({ caller: HOST, path: '/api/v1/chat-agents', ...post({ name: 'Helper', description: '', systemPrompt: '', skillIds: [], tools: [] }) }) },
  { id: 'out-agent-create-no-name', criteria: [O], group: 'chat agents', route: 'POST /api/v1/chat-agents', prepare: async () => ({ caller: HOST, path: '/api/v1/chat-agents', ...post({ tools: [] }) }) },
  { id: 'out-agent-create-mcp-open-lan', criteria: [O], group: 'chat agents', route: 'POST /api/v1/chat-agents', prepare: async () => ({ caller: OPEN_LAN, path: '/api/v1/chat-agents', ...post({ name: 'MCP', tools: ['mcp__rtmd__lookup'] }) }) },
  { id: 'out-agent-create-malformed', criteria: [O, 'RTMD-C-011.7'], group: 'chat agents', route: 'POST /api/v1/chat-agents', prepare: async () => ({ caller: HOST, path: '/api/v1/chat-agents', ...post(MALFORMED_BODY) }) },
  { id: 'out-agent-update-404', criteria: [O], group: 'chat agents', route: 'PUT /api/v1/chat-agents/:id', prepare: async () => ({ caller: HOST, path: '/api/v1/chat-agents/rtmd-unknown-agent', ...put({ name: 'x' }) }) },
  { id: 'out-agent-update-malformed', criteria: [O, 'RTMD-C-011.7'], group: 'chat agents', route: 'PUT /api/v1/chat-agents/:id', prepare: async () => ({ caller: HOST, path: '/api/v1/chat-agents/rtmd-plain-agent', ...put(MALFORMED_BODY) }) },
  { id: 'out-agent-delete-404', criteria: [O], group: 'chat agents', route: 'DELETE /api/v1/chat-agents/:id', prepare: async () => ({ caller: HOST, path: '/api/v1/chat-agents/rtmd-unknown-agent', method: 'DELETE' }) },
  { id: 'out-builtin-overrides', criteria: [O], group: 'chat agents', route: 'GET /api/v1/chat-agents/builtin-overrides', prepare: async () => ({ caller: HOST, path: '/api/v1/chat-agents/builtin-overrides' }) },
  { id: 'out-builtin-override-malformed', criteria: [O, 'RTMD-C-011.7'], group: 'chat agents', route: 'PUT /api/v1/chat-agents/builtin-overrides/:id', prepare: async () => ({ caller: HOST, path: '/api/v1/chat-agents/builtin-overrides/general', ...put(MALFORMED_BODY) }) },
]

const sharedReader: OutsideCase[] = [
  { id: 'out-routine-create-malformed', criteria: ['RTMD-C-011.7'], group: 'shared reader', route: 'POST /api/v1/routines', prepare: async (w) => {
    w.rtmd.deps.store.update((c) => {
      c.daemon.experimental.routines = true
    })
    return { caller: HOST, path: '/api/v1/routines', ...post(MALFORMED_BODY) }
  } },
  { id: 'out-settings-patch-malformed', criteria: ['RTMD-C-011.7'], group: 'shared reader', route: 'PATCH /api/v1/settings', prepare: async () => ({ caller: HOST, path: '/api/v1/settings', method: 'PATCH', body: MALFORMED_BODY }) },
  { id: 'out-onboarding-malformed', criteria: ['RTMD-C-011.7'], group: 'shared reader', route: 'PUT /api/v1/onboarding', fresh: true, prepare: async () => ({ caller: HOST, path: '/api/v1/onboarding', ...put(MALFORMED_BODY) }) },
]

export const OUTSIDE_CASES: OutsideCase[] = [...importAndFiles, ...agents, ...sharedReader]
