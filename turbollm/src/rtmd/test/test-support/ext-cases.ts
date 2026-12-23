// The External Chat API corpus (RTMD-C-004, RTMD-C-001.5, RTMD-C-011): chats, messages, capabilities, audit and their
// shape guards; run list, read, cancel and another owner's run; generate's 202; a malformed-body case per route that
// reads JSON (the chats routes and generate).
import type { CaseDefinition, CaseRequest, CaseWorld } from './corpus'
import type { Caller } from './rtmd-daemon'

export const MALFORMED_BODY = '{"content":'
const FIX = ['RTMD-C-011']
const E1: Caller = { from: 'host', key: 'E1' }
const E3: Caller = { from: 'host', key: 'E3' }
const BASE = '/api/ext/v1'
const post = (body?: unknown) => ({ method: 'POST', ...(body === undefined ? {} : { body }) })
const patch = (body: unknown) => ({ method: 'PATCH', body })

type ExtCase = CaseDefinition<CaseWorld>

function onChat(id: string, criteria: string[], route: string, request: (chatId: string, w: CaseWorld) => Promise<Omit<CaseRequest, 'caller'>> | Omit<CaseRequest, 'caller'>, extra: Partial<ExtCase> = {}): ExtCase {
  return {
    id,
    criteria,
    group: extra.group ?? 'ext chats',
    route,
    ...extra,
    prepare: async (w) => ({ caller: E1, ...(await request(await w.fx.extChat(), w)) }),
  }
}

const C = 'RTMD-C-004.1'
const chats: ExtCase[] = [
  { id: 'ex-capabilities', criteria: [C], group: 'ext chats', route: `GET ${BASE}/capabilities`, prepare: async () => ({ caller: E1, path: `${BASE}/capabilities` }) },
  { id: 'ex-chat-create', criteria: [C], group: 'ext chats', route: `POST ${BASE}/chats`, prepare: async () => ({ caller: E1, path: `${BASE}/chats`, ...post({ title: 'Created', owner: 'alice', metadata: { ticket: 7 } }) }) },
  { id: 'ex-chat-create-owner-not-string', criteria: [C], group: 'ext chats', route: `POST ${BASE}/chats`, prepare: async () => ({ caller: E1, path: `${BASE}/chats`, ...post({ owner: 5 }) }) },
  { id: 'ex-chat-create-malformed', criteria: ['RTMD-C-011.5'], group: 'ext chats', route: `POST ${BASE}/chats`, changedBy: FIX, malformed: 'ext', prepare: async () => ({ caller: E1, path: `${BASE}/chats`, ...post(MALFORMED_BODY) }) },
  { id: 'ex-chat-list', criteria: [C], group: 'ext chats', route: `GET ${BASE}/chats`, fresh: true, prepare: async (w) => {
    await w.fx.extChat()
    return { caller: E1, path: `${BASE}/chats` }
  } },
  { id: 'ex-chat-list-bad-limit', criteria: [C], group: 'ext chats', route: `GET ${BASE}/chats`, prepare: async () => ({ caller: E1, path: `${BASE}/chats?limit=many` }) },
  onChat('ex-chat-read', [C], `GET ${BASE}/chats/:id`, (chatId) => ({ path: `${BASE}/chats/${chatId}` })),
  { id: 'ex-chat-read-404', criteria: [C], group: 'ext chats', route: `GET ${BASE}/chats/:id`, prepare: async () => ({ caller: E1, path: `${BASE}/chats/rtmd-unknown-chat` }) },
  onChat('ex-chat-update', [C], `PATCH ${BASE}/chats/:id`, (chatId) => ({ path: `${BASE}/chats/${chatId}`, ...patch({ title: 'Updated' }) })),
  onChat('ex-chat-update-owner-not-string', [C], `PATCH ${BASE}/chats/:id`, (chatId) => ({ path: `${BASE}/chats/${chatId}`, ...patch({ owner: [] }) })),
  onChat('ex-chat-update-malformed', ['RTMD-C-011.5'], `PATCH ${BASE}/chats/:id`, (chatId) => ({ path: `${BASE}/chats/${chatId}`, ...patch(MALFORMED_BODY) }), { changedBy: FIX, malformed: 'ext' }),
  onChat('ex-chat-delete', [C], `DELETE ${BASE}/chats/:id`, (chatId) => ({ path: `${BASE}/chats/${chatId}`, method: 'DELETE' })),
  onChat('ex-messages-list', [C], `GET ${BASE}/chats/:id/messages`, async (chatId, w) => {
    await w.rtmd.json(E1, `${BASE}/chats/${chatId}/messages`, post({ content: 'Stored note', generate: false }))
    return { path: `${BASE}/chats/${chatId}/messages` }
  }),
  onChat('ex-messages-list-bad-limit', [C], `GET ${BASE}/chats/:id/messages`, (chatId) => ({ path: `${BASE}/chats/${chatId}/messages?limit=x` })),
  onChat('ex-message-create', [C], `POST ${BASE}/chats/:id/messages`, (chatId) => ({ path: `${BASE}/chats/${chatId}/messages`, ...post({ content: 'A stored message', generate: false }) })),
  onChat('ex-message-create-content-not-string', [C], `POST ${BASE}/chats/:id/messages`, (chatId) => ({ path: `${BASE}/chats/${chatId}/messages`, ...post({ content: 999 }) })),
  onChat('ex-message-create-attachments-not-array', [C], `POST ${BASE}/chats/:id/messages`, (chatId) => ({ path: `${BASE}/chats/${chatId}/messages`, ...post({ content: 'x', attachments: 'one' }) })),
  onChat('ex-message-create-owner-not-string', [C], `POST ${BASE}/chats/:id/messages`, (chatId) => ({ path: `${BASE}/chats/${chatId}/messages`, ...post({ content: 'x', owner: 1 }) })),
  onChat('ex-message-create-bad-role', [C], `POST ${BASE}/chats/:id/messages`, (chatId) => ({ path: `${BASE}/chats/${chatId}/messages`, ...post({ content: 'x', role: 'system' }) })),
  onChat('ex-message-create-empty', [C], `POST ${BASE}/chats/:id/messages`, (chatId) => ({ path: `${BASE}/chats/${chatId}/messages`, ...post({ content: ' ' }) })),
  onChat('ex-message-create-malformed', ['RTMD-C-011.5'], `POST ${BASE}/chats/:id/messages`, (chatId) => ({ path: `${BASE}/chats/${chatId}/messages`, ...post(MALFORMED_BODY) }), { changedBy: FIX, malformed: 'ext' }),
  ...(['read', 'update', 'update-content-not-string', 'update-malformed', 'delete'] as const).map((action) =>
    onChat(
      `ex-message-${action}`,
      action === 'update-malformed' ? ['RTMD-C-011.5'] : [C],
      action === 'read' ? `GET ${BASE}/messages/:id` : action === 'delete' ? `DELETE ${BASE}/messages/:id` : `PATCH ${BASE}/messages/:id`,
      async (chatId, w) => {
        const made = await w.rtmd.json<{ id: string }>(E1, `${BASE}/chats/${chatId}/messages`, post({ content: 'Editable', generate: false }))
        const path = `${BASE}/messages/${made.body.id}`
        if (action === 'read') return { path }
        if (action === 'delete') return { path, method: 'DELETE' }
        if (action === 'update') return { path, ...patch({ content: 'Edited' }) }
        if (action === 'update-content-not-string') return { path, ...patch({ content: false }) }
        return { path, ...patch(MALFORMED_BODY) }
      },
      action === 'update-malformed' ? { changedBy: FIX, malformed: 'ext', group: 'ext messages' } : { group: 'ext messages' },
    ),
  ),
  { id: 'ex-audit', criteria: [C], group: 'ext chats', route: `GET ${BASE}/audit`, fresh: true, prepare: async (w) => {
    await w.fx.extChat()
    return { caller: E1, path: `${BASE}/audit` }
  } },
  { id: 'ex-audit-bad-since', criteria: [C], group: 'ext chats', route: `GET ${BASE}/audit`, prepare: async () => ({ caller: E1, path: `${BASE}/audit?since=yesterday` }) },
  { id: 'ex-audit-bad-limit', criteria: [C], group: 'ext chats', route: `GET ${BASE}/audit`, prepare: async () => ({ caller: E1, path: `${BASE}/audit?limit=0` }) },
]

const R = 'RTMD-C-004.4'
const generate = (chatId: string) => `${BASE}/chats/${chatId}/messages/generate`
const runs: ExtCase[] = [
  { id: 'ex-run-list', criteria: [R], group: 'ext runs', route: `GET ${BASE}/runs`, fresh: true, prepare: async (w) => {
    await w.fx.finishedExtRun(await w.fx.extChat('E1', { owner: 'alice' }), 'alice')
    return { caller: E1, path: `${BASE}/runs?owner=alice` }
  } },
  { id: 'ex-run-read', criteria: [R], group: 'ext runs', route: `GET ${BASE}/runs/:id`, prepare: async (w) => {
    const runId = await w.fx.finishedExtRun(await w.fx.extChat('E1', { owner: 'alice' }), 'alice')
    return { caller: E1, path: `${BASE}/runs/${runId}?owner=alice` }
  } },
  { id: 'ex-run-cancel-running', criteria: [R], group: 'ext runs', route: `POST ${BASE}/runs/:id/cancel`, prepare: async (w) => {
    const runId = await w.fx.pausedExtRun(await w.fx.extChat('E1', { owner: 'alice' }), 'alice', 'ext-cancel')
    return { caller: E1, path: `${BASE}/runs/${runId}/cancel?owner=alice`, ...post() }
  }, settle: (w) => w.fx.settleLater() },
  { id: 'ex-run-cancel-ended', criteria: [R], group: 'ext runs', route: `POST ${BASE}/runs/:id/cancel`, prepare: async (w) => {
    const runId = await w.fx.finishedExtRun(await w.fx.extChat('E1', { owner: 'alice' }), 'alice')
    return { caller: E1, path: `${BASE}/runs/${runId}/cancel?owner=alice`, ...post() }
  } },
  ...(['read', 'stream', 'cancel'] as const).map(
    (action): ExtCase => ({
      id: `ex-run-${action}-other-owner`,
      criteria: [R],
      group: 'ext runs',
      route: action === 'cancel' ? `POST ${BASE}/runs/:id/cancel` : action === 'stream' ? `GET ${BASE}/runs/:id/stream` : `GET ${BASE}/runs/:id`,
      prepare: async (w) => {
        const runId = await w.fx.finishedExtRun(await w.fx.extChat('E1', { owner: 'alice' }), 'alice')
        const path = `${BASE}/runs/${runId}${action === 'read' ? '' : `/${action}`}?owner=bob`
        return { caller: E1, path, ...(action === 'cancel' ? post() : {}) }
      },
    }),
  ),
  onChat('ex-generate-202', ['RTMD-C-004.2'], `POST ${BASE}/chats/:id/messages/generate`, (chatId, w) => {
    w.fx.later(() => w.fx.settleExtRuns())
    return { path: generate(chatId), ...post({ content: 'Count to six' }) }
  }, { group: 'ext runs', headers: ['x-ext-user-message-id'], settle: (w) => w.fx.settleLater() }),
  onChat('ex-generate-content-not-string', [C], `POST ${BASE}/chats/:id/messages/generate`, (chatId) => ({ path: generate(chatId), ...post({ content: 1 }) }), { group: 'ext runs' }),
  onChat('ex-generate-attachments-not-array', [C], `POST ${BASE}/chats/:id/messages/generate`, (chatId) => ({ path: generate(chatId), ...post({ content: 'x', attachments: {} }) }), { group: 'ext runs' }),
  onChat('ex-generate-owner-not-string', [C], `POST ${BASE}/chats/:id/messages/generate`, (chatId) => ({ path: generate(chatId), ...post({ content: 'x', owner: false }) }), { group: 'ext runs' }),
  onChat('ex-generate-bad-role', [C], `POST ${BASE}/chats/:id/messages/generate`, (chatId) => ({ path: generate(chatId), ...post({ content: 'x', role: 'assistant' }) }), { group: 'ext runs' }),
  onChat('ex-generate-empty', [C], `POST ${BASE}/chats/:id/messages/generate`, (chatId) => ({ path: generate(chatId), ...post({ content: '' }) }), { group: 'ext runs' }),
  onChat('ex-generate-malformed', ['RTMD-C-011.4', 'RTMD-C-011.5'], `POST ${BASE}/chats/:id/messages/generate`, (chatId) => ({ path: generate(chatId), ...post(MALFORMED_BODY), headers: { 'Idempotency-Key': 'rtmd-malformed' } }), {
    group: 'ext runs',
    changedBy: FIX,
    malformed: 'ext',
  }),
  { id: 'ex-generate-scope-refused', criteria: ['RTMD-C-001.5'], group: 'ext runs', route: `POST ${BASE}/chats/:id/messages/generate`, prepare: async (w) => ({ caller: E3, path: generate(await w.fx.extChat()), ...post({ content: 'No runs scope' }) }) },
]

export const EXT_CASES: ExtCase[] = [...chats, ...runs]
