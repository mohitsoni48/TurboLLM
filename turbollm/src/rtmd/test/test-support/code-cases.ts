// The Code corpus (RTMD-C-003, RTMD-C-011): the Code route groups' successes and refusals on a session over a scratch
// git repository, its turns run by the scripted Code runner, and a malformed-body case per route that reads JSON.
import type { CaseDefinition, CaseRequest, CaseWorld } from './corpus'
import { HOST, LAN_K, OPEN_LAN, REMOTE } from './rtmd-daemon'

export const MALFORMED_BODY = '{"content":'
export const UNKNOWN_SESSION = 'rtmd-unknown-session'
const FIX = ['RTMD-C-011']
const session = (id: string, rest = '') => `/api/v1/code/sessions/${id}${rest}`
const post = (body?: unknown) => ({ method: 'POST', ...(body === undefined ? {} : { body }) })
const patch = (body: unknown) => ({ method: 'PATCH', body })

type CodeCase = CaseDefinition<CaseWorld>

function onSession(id: string, criteria: string[], group: string, route: string, request: (sessionId: string, w: CaseWorld) => Omit<CaseRequest, 'caller'> & { caller?: CaseRequest['caller'] }, extra: Partial<CodeCase> = {}): CodeCase {
  return {
    id,
    criteria,
    group,
    route,
    ...extra,
    prepare: async (w) => {
      const { sessionId } = await w.fx.codeSession()
      return { caller: HOST, ...request(sessionId, w) }
    },
  }
}

/** A case made while a turn of the session is paused: the session is busy for the request. */
function whileRunning(id: string, criteria: string[], group: string, route: string, request: (sessionId: string) => Omit<CaseRequest, 'caller'>): CodeCase {
  return {
    id,
    criteria,
    group,
    route,
    prepare: async (w) => {
      const { sessionId } = await w.fx.codeSession()
      w.fx.later(await w.fx.pausedCodeTurn(sessionId, w.code, `busy-${id}`))
      return { caller: HOST, ...request(sessionId) }
    },
    settle: (w) => w.fx.settleLater(),
  }
}

const malformed = (id: string, criteria: string[], group: string, route: string, request: (sessionId: string) => Omit<CaseRequest, 'caller'>): CodeCase =>
  onSession(id, criteria, group, route, (sessionId) => request(sessionId), { changedBy: FIX, malformed: 'code' })

const S = 'RTMD-C-003.1'
const sessions: CodeCase[] = [
  { id: 'cd-create', criteria: [S], group: 'sessions', route: 'POST /api/v1/code/sessions', prepare: async (w) => ({ caller: HOST, path: '/api/v1/code/sessions', ...post({ repoRoot: w.fx.repository(), task: 'Fix the bug' }) }) },
  { id: 'cd-create-no-repo', criteria: [S], group: 'sessions', route: 'POST /api/v1/code/sessions', prepare: async () => ({ caller: HOST, path: '/api/v1/code/sessions', ...post({ task: 'Fix the bug' }) }) },
  { id: 'cd-create-no-task', criteria: [S], group: 'sessions', route: 'POST /api/v1/code/sessions', prepare: async (w) => ({ caller: HOST, path: '/api/v1/code/sessions', ...post({ repoRoot: w.fx.repository() }) }) },
  { id: 'cd-create-bad-mode', criteria: [S], group: 'sessions', route: 'POST /api/v1/code/sessions', prepare: async (w) => ({ caller: HOST, path: '/api/v1/code/sessions', ...post({ repoRoot: w.fx.repository(), task: 'x', mode: 'turbo' }) }) },
  { id: 'cd-create-not-string', criteria: [S], group: 'sessions', route: 'POST /api/v1/code/sessions', prepare: async () => ({ caller: HOST, path: '/api/v1/code/sessions', ...post({ repoRoot: 4, task: 'x' }) }) },
  { id: 'cd-create-malformed', criteria: ['RTMD-C-011.3', 'RTMD-C-011.5'], group: 'sessions', route: 'POST /api/v1/code/sessions', changedBy: FIX, malformed: 'code', prepare: async () => ({ caller: HOST, path: '/api/v1/code/sessions', ...post(MALFORMED_BODY) }) },
  { id: 'cd-list', criteria: [S], group: 'sessions', route: 'GET /api/v1/code/sessions', fresh: true, prepare: async (w) => {
    await w.fx.codeSession('Listed task')
    return { caller: HOST, path: '/api/v1/code/sessions' }
  } },
  onSession('cd-read', [S], 'sessions', 'GET /api/v1/code/sessions/:id', (id) => ({ path: session(id) })),
  { id: 'cd-read-404', criteria: [S], group: 'sessions', route: 'GET /api/v1/code/sessions/:id', prepare: async () => ({ caller: HOST, path: session(UNKNOWN_SESSION) }) },
  onSession('cd-mode', [S], 'sessions', 'PATCH /api/v1/code/sessions/:id/mode', (id) => ({ path: session(id, '/mode'), ...patch({ mode: 'plan' }) })),
  onSession('cd-mode-bad', [S], 'sessions', 'PATCH /api/v1/code/sessions/:id/mode', (id) => ({ path: session(id, '/mode'), ...patch({ mode: 'turbo' }) })),
  malformed('cd-mode-malformed', ['RTMD-C-011.5'], 'sessions', 'PATCH /api/v1/code/sessions/:id/mode', (id) => ({ path: session(id, '/mode'), ...patch(MALFORMED_BODY) })),
  onSession('cd-thinking-budget', [S], 'sessions', 'PATCH /api/v1/code/sessions/:id/thinking-budget', (id) => ({ path: session(id, '/thinking-budget'), ...patch({ tokens: 2048 }) })),
  onSession('cd-thinking-budget-bad', [S], 'sessions', 'PATCH /api/v1/code/sessions/:id/thinking-budget', (id) => ({ path: session(id, '/thinking-budget'), ...patch({ tokens: 'many' }) })),
  malformed('cd-thinking-budget-malformed', ['RTMD-C-011.5'], 'sessions', 'PATCH /api/v1/code/sessions/:id/thinking-budget', (id) => ({ path: session(id, '/thinking-budget'), ...patch(MALFORMED_BODY) })),
  onSession('cd-reasoning-effort', [S], 'sessions', 'PATCH /api/v1/code/sessions/:id/reasoning-effort', (id) => ({ path: session(id, '/reasoning-effort'), ...patch({ effort: 'high' }) })),
  onSession('cd-reasoning-effort-bad', [S], 'sessions', 'PATCH /api/v1/code/sessions/:id/reasoning-effort', (id) => ({ path: session(id, '/reasoning-effort'), ...patch({ effort: 'enormous' }) })),
  malformed('cd-reasoning-effort-malformed', ['RTMD-C-011.5'], 'sessions', 'PATCH /api/v1/code/sessions/:id/reasoning-effort', (id) => ({ path: session(id, '/reasoning-effort'), ...patch(MALFORMED_BODY) })),
  onSession('cd-last-usage', [S], 'sessions', 'GET /api/v1/code/sessions/:id/last-usage', (id) => ({ path: session(id, '/last-usage') })),
  onSession('cd-title', [S], 'sessions', 'PATCH /api/v1/code/sessions/:id/title', (id) => ({ path: session(id, '/title'), ...patch({ title: 'Renamed session' }) })),
  onSession('cd-title-empty', [S], 'sessions', 'PATCH /api/v1/code/sessions/:id/title', (id) => ({ path: session(id, '/title'), ...patch({ title: '' }) })),
  malformed('cd-title-malformed', ['RTMD-C-011.5', 'RTMD-C-011.13'], 'sessions', 'PATCH /api/v1/code/sessions/:id/title', (id) => ({ path: session(id, '/title'), ...patch(MALFORMED_BODY) })),
  { id: 'cd-title-malformed-unknown-session', criteria: ['RTMD-C-011.13'], group: 'sessions', route: 'PATCH /api/v1/code/sessions/:id/title', prepare: async () => ({ caller: HOST, path: session(UNKNOWN_SESSION, '/title'), ...patch(MALFORMED_BODY) }) },
  onSession('cd-archive', [S], 'sessions', 'POST /api/v1/code/sessions/:id/archive', (id) => ({ path: session(id, '/archive'), ...post({ archived: true }) })),
  whileRunning('cd-archive-run-active', [S], 'sessions', 'POST /api/v1/code/sessions/:id/archive', (id) => ({ path: session(id, '/archive'), ...post({ archived: true }) })),
  malformed('cd-archive-malformed', ['RTMD-C-011.5'], 'sessions', 'POST /api/v1/code/sessions/:id/archive', (id) => ({ path: session(id, '/archive'), ...post(MALFORMED_BODY) })),
  onSession('cd-delete', [S], 'sessions', 'DELETE /api/v1/code/sessions/:id', (id) => ({ path: session(id), method: 'DELETE' })),
  whileRunning('cd-delete-run-active', [S], 'sessions', 'DELETE /api/v1/code/sessions/:id', (id) => ({ path: session(id), method: 'DELETE' })),
  { id: 'cd-delete-404', criteria: [S], group: 'sessions', route: 'DELETE /api/v1/code/sessions/:id', prepare: async () => ({ caller: HOST, path: session(UNKNOWN_SESSION), method: 'DELETE' }) },
  // The file name carries the session's creation day: the day is fixed from the session to the answer.
  { id: 'cd-export-markdown', criteria: [S], group: 'sessions', route: 'GET /api/v1/code/sessions/:id/export', headers: ['content-disposition'], prepare: async (w) => {
    w.fx.fixedDayUntilSettled()
    const { sessionId } = await w.fx.codeSessionWithTurn(w.code)
    return { caller: HOST, path: session(sessionId, '/export?format=markdown') }
  }, settle: (w) => w.fx.settleLater() },
  onSession('cd-export-html', [S], 'sessions', 'GET /api/v1/code/sessions/:id/export', (id) => ({ path: session(id, '/export?format=html') })),
]

const H = 'RTMD-C-003.2'
const history: CodeCase[] = [
  onSession('cd-compact-model-not-string', [H], 'session history', 'POST /api/v1/code/sessions/:id/compact', (id) => ({ path: session(id, '/compact'), ...post({ model: 3 }) })),
  onSession('cd-compact-nothing', [H], 'session history', 'POST /api/v1/code/sessions/:id/compact', (id) => ({ path: session(id, '/compact'), ...post({}) })),
  onSession('cd-compact-remote-down', [H], 'session history', 'POST /api/v1/code/sessions/:id/compact', (id, w) => {
    w.rtmd.linkDown('down-host/model')
    return { path: session(id, '/compact'), ...post({ model: 'down-host/model' }) }
  }),
  whileRunning('cd-compact-run-active', [H], 'session history', 'POST /api/v1/code/sessions/:id/compact', (id) => ({ path: session(id, '/compact'), ...post({}) })),
  { id: 'cd-compact-cleared', criteria: [H], group: 'session history', route: 'POST /api/v1/code/sessions/:id/compact', prepare: async (w) => {
    const { sessionId } = await w.fx.codeSessionWithTurn(w.code)
    await w.rtmd.json(HOST, session(sessionId, '/clear'), post())
    return { caller: HOST, path: session(sessionId, '/compact'), ...post({}) }
  } },
  malformed('cd-compact-malformed', ['RTMD-C-011.5'], 'session history', 'POST /api/v1/code/sessions/:id/compact', (id) => ({ path: session(id, '/compact'), ...post(MALFORMED_BODY) })),
  { id: 'cd-clear', criteria: [H], group: 'session history', route: 'POST /api/v1/code/sessions/:id/clear', prepare: async (w) => ({ caller: HOST, path: session((await w.fx.codeSessionWithTurn(w.code)).sessionId, '/clear'), ...post() }) },
  { id: 'cd-clear-twice', criteria: [H], group: 'session history', route: 'POST /api/v1/code/sessions/:id/clear', prepare: async (w) => {
    const { sessionId } = await w.fx.codeSessionWithTurn(w.code)
    await w.rtmd.json(HOST, session(sessionId, '/clear'), post())
    return { caller: HOST, path: session(sessionId, '/clear'), ...post() }
  } },
  { id: 'cd-clear-reverted', criteria: [H], group: 'session history', route: 'POST /api/v1/code/sessions/:id/clear', prepare: async (w) => {
    const { sessionId, convId } = await w.fx.codeSessionWithTurn(w.code)
    await w.fx.codeTurn(sessionId, w.code, { content: 'A second task' })
    const second = w.rtmd.db.getMessages(convId).filter((m) => m.role === 'user')[1]
    await w.rtmd.json(HOST, session(sessionId, '/revert'), post({ messageId: second.id }))
    return { caller: HOST, path: session(sessionId, '/clear'), ...post() }
  } },
  { id: 'cd-resume', criteria: [H], group: 'session history', route: 'POST /api/v1/code/sessions/:id/resume', prepare: async (w) => {
    const { sessionId } = await w.fx.codeSessionWithTurn(w.code)
    await w.rtmd.json(HOST, session(sessionId, '/clear'), post())
    return { caller: HOST, path: session(sessionId, '/resume'), ...post() }
  } },
  onSession('cd-resume-not-cleared', [H], 'session history', 'POST /api/v1/code/sessions/:id/resume', (id) => ({ path: session(id, '/resume'), ...post() })),
  { id: 'cd-fork', criteria: [H], group: 'session history', route: 'POST /api/v1/code/sessions/:id/fork', prepare: async (w) => {
    const { sessionId, convId } = await w.fx.codeSessionWithTurn(w.code)
    const reply = w.rtmd.db.getMessages(convId).at(-1)
    return { caller: HOST, path: session(sessionId, '/fork'), ...post({ messageId: reply?.id }) }
  } },
  onSession('cd-fork-no-message', [H], 'session history', 'POST /api/v1/code/sessions/:id/fork', (id) => ({ path: session(id, '/fork'), ...post({}) })),
  onSession('cd-fork-foreign-message', [H], 'session history', 'POST /api/v1/code/sessions/:id/fork', (id) => ({ path: session(id, '/fork'), ...post({ messageId: 'rtmd-unknown-message' }) })),
  malformed('cd-fork-malformed', ['RTMD-C-011.5'], 'session history', 'POST /api/v1/code/sessions/:id/fork', (id) => ({ path: session(id, '/fork'), ...post(MALFORMED_BODY) })),
  { id: 'cd-revert', criteria: [H], group: 'session history', route: 'POST /api/v1/code/sessions/:id/revert', prepare: async (w) => {
    const { sessionId, convId } = await w.fx.codeSessionWithTurn(w.code)
    await w.fx.codeTurn(sessionId, w.code, { content: 'A second task' })
    const second = w.rtmd.db.getMessages(convId).filter((m) => m.role === 'user')[1]
    return { caller: HOST, path: session(sessionId, '/revert'), ...post({ messageId: second.id }) }
  } },
  { id: 'cd-revert-cleared', criteria: [H], group: 'session history', route: 'POST /api/v1/code/sessions/:id/revert', prepare: async (w) => {
    const { sessionId, convId } = await w.fx.codeSessionWithTurn(w.code)
    const [question] = w.rtmd.db.getMessages(convId)
    await w.rtmd.json(HOST, session(sessionId, '/clear'), post())
    return { caller: HOST, path: session(sessionId, '/revert'), ...post({ messageId: question.id }) }
  } },
  { id: 'cd-revert-first-message', criteria: [H], group: 'session history', route: 'POST /api/v1/code/sessions/:id/revert', prepare: async (w) => {
    const { sessionId, convId } = await w.fx.codeSessionWithTurn(w.code)
    const [question] = w.rtmd.db.getMessages(convId)
    return { caller: HOST, path: session(sessionId, '/revert'), ...post({ messageId: question.id }) }
  } },
  onSession('cd-revert-no-message', [H], 'session history', 'POST /api/v1/code/sessions/:id/revert', (id) => ({ path: session(id, '/revert'), ...post({}) })),
  malformed('cd-revert-malformed', ['RTMD-C-011.5'], 'session history', 'POST /api/v1/code/sessions/:id/revert', (id) => ({ path: session(id, '/revert'), ...post(MALFORMED_BODY) })),
]

const G = 'RTMD-C-003.3'
const git: CodeCase[] = [
  onSession('cd-git-status', [G], 'git and commands', 'GET /api/v1/code/sessions/:id/git/status', (id) => ({ path: session(id, '/git/status') })),
  onSession('cd-git-commit-nothing', [G], 'git and commands', 'POST /api/v1/code/sessions/:id/git/commit', (id) => ({ path: session(id, '/git/commit'), ...post({ message: 'Nothing here' }) })),
  onSession('cd-git-commit-no-message', [G], 'git and commands', 'POST /api/v1/code/sessions/:id/git/commit', (id) => ({ path: session(id, '/git/commit'), ...post({}) })),
  onSession('cd-git-commit-message-not-string', [G], 'git and commands', 'POST /api/v1/code/sessions/:id/git/commit', (id) => ({ path: session(id, '/git/commit'), ...post({ message: 1 }) })),
  onSession('cd-git-commit-bad-files', [G], 'git and commands', 'POST /api/v1/code/sessions/:id/git/commit', (id) => ({ path: session(id, '/git/commit'), ...post({ message: 'x', files: 'README.md' }) })),
  onSession('cd-git-commit-outside', [G], 'git and commands', 'POST /api/v1/code/sessions/:id/git/commit', (id) => ({ path: session(id, '/git/commit'), ...post({ message: 'x', files: ['../outside.txt'] }) })),
  whileRunning('cd-git-commit-run-active', [G], 'git and commands', 'POST /api/v1/code/sessions/:id/git/commit', (id) => ({ path: session(id, '/git/commit'), ...post({ message: 'x' }) })),
  malformed('cd-git-commit-malformed', ['RTMD-C-011.5'], 'git and commands', 'POST /api/v1/code/sessions/:id/git/commit', (id) => ({ path: session(id, '/git/commit'), ...post(MALFORMED_BODY) })),
  onSession('cd-git-push-no-remote', [G], 'git and commands', 'POST /api/v1/code/sessions/:id/git/push', (id) => ({ path: session(id, '/git/push'), ...post() })),
  onSession('cd-git-compare-url', [G], 'git and commands', 'GET /api/v1/code/sessions/:id/git/compare-url', (id) => ({ path: session(id, '/git/compare-url') })),
  onSession('cd-exec', [G], 'git and commands', 'POST /api/v1/code/sessions/:id/exec', (id) => ({ path: session(id, '/exec'), ...post({ command: 'echo rtmd' }) })),
  onSession('cd-exec-empty', [G], 'git and commands', 'POST /api/v1/code/sessions/:id/exec', (id) => ({ path: session(id, '/exec'), ...post({ command: ' ' }) })),
  malformed('cd-exec-malformed', ['RTMD-C-011.5'], 'git and commands', 'POST /api/v1/code/sessions/:id/exec', (id) => ({ path: session(id, '/exec'), ...post(MALFORMED_BODY) })),
]

const E = 'RTMD-C-003.4'
const environment: CodeCase[] = [
  { id: 'cd-shells', criteria: [E], group: 'environment', route: 'GET /api/v1/code/shells', prepare: async () => ({ caller: HOST, path: '/api/v1/code/shells' }) },
  { id: 'cd-shell-validate-lan', criteria: [E], group: 'environment', route: 'POST /api/v1/code/shells/validate', prepare: async () => ({ caller: LAN_K, path: '/api/v1/code/shells/validate', ...post({ path: '/bin/sh' }) }) },
  { id: 'cd-shell-validate-not-string', criteria: [E], group: 'environment', route: 'POST /api/v1/code/shells/validate', prepare: async () => ({ caller: HOST, path: '/api/v1/code/shells/validate', ...post({ path: 7 }) }) },
  { id: 'cd-shell-validate-malformed', criteria: ['RTMD-C-011.5'], group: 'environment', route: 'POST /api/v1/code/shells/validate', changedBy: FIX, malformed: 'code', prepare: async () => ({ caller: HOST, path: '/api/v1/code/shells/validate', ...post(MALFORMED_BODY) }) },
  { id: 'cd-agents', criteria: [E], group: 'environment', route: 'GET /api/v1/code/agents', prepare: async () => ({ caller: HOST, path: '/api/v1/code/agents' }) },
  { id: 'cd-agent-install-not-json', criteria: [E], group: 'environment', route: 'POST /api/v1/code/agents/:id/install', prepare: async () => ({ caller: HOST, path: '/api/v1/code/agents/claude-code/install', method: 'POST', body: 'PK\u0003\u0004', headers: { 'content-type': 'application/zip' } }) },
  // The stats read the clock and the local zone (the heatmap's 180 days end today): both are fixed from the turn to the
  // answer, so the case answers alike on any day and in any place.
  { id: 'cd-stats', criteria: [E], group: 'environment', route: 'GET /api/v1/code/stats', fresh: true, prepare: async (w) => {
    w.fx.fixedDayUntilSettled()
    await w.fx.codeSessionWithTurn(w.code)
    return { caller: HOST, path: '/api/v1/code/stats' }
  }, settle: (w) => w.fx.settleLater() },
]

const T = 'RTMD-C-003.5'
const turns: CodeCase[] = [
  { id: 'cd-turn-idle', criteria: [T], group: 'turns', route: 'POST /api/v1/code/sessions/:id/messages', prepare: async (w) => {
    const { sessionId } = await w.fx.codeSession()
    w.fx.later(async () => {
      await w.rtmd.call(HOST, session(sessionId, '/stream')).then((res) => res.text())
    })
    return { caller: HOST, path: session(sessionId, '/messages'), ...post({}) }
  }, settle: (w) => w.fx.settleLater() },
  ...(['followUp', 'steer'] as const).map(
    (kind): CodeCase => ({
      id: `cd-turn-while-running-${kind}`,
      criteria: [T],
      group: 'turns',
      route: 'POST /api/v1/code/sessions/:id/messages',
      prepare: async (w) => {
        const { sessionId } = await w.fx.codeSession()
        w.fx.later(await w.fx.pausedCodeTurn(sessionId, w.code, `turn-${kind}`))
        return { caller: HOST, path: session(sessionId, '/messages'), ...post({ content: 'And another thing', kind }) }
      },
      settle: (w) => w.fx.settleLater(),
    }),
  ),
  { id: 'cd-turn-no-task', criteria: [T], group: 'turns', route: 'POST /api/v1/code/sessions/:id/messages', prepare: async (w) => {
    const { sessionId, convId } = await w.fx.codeSession()
    for (const message of w.rtmd.db.getMessages(convId)) w.rtmd.db.deleteMessage(message.id)
    return { caller: HOST, path: session(sessionId, '/messages'), ...post({}) }
  } },
  { id: 'cd-turn-404', criteria: [T], group: 'turns', route: 'POST /api/v1/code/sessions/:id/messages', prepare: async () => ({ caller: HOST, path: session(UNKNOWN_SESSION, '/messages'), ...post({}) }) },
  malformed('cd-turn-malformed', ['RTMD-C-011.5'], 'turns', 'POST /api/v1/code/sessions/:id/messages', (id) => ({ path: session(id, '/messages'), ...post(MALFORMED_BODY) })),
  onSession('cd-stop-idle', [T], 'turns', 'POST /api/v1/code/sessions/:id/stop', (id) => ({ path: session(id, '/stop'), ...post() })),
  onSession('cd-send-now-unknown', [T], 'turns', 'POST /api/v1/code/sessions/:id/queue/:userMsgId/send-now', (id) => ({ path: session(id, '/queue/rtmd-unknown-message/send-now'), ...post() })),
]

/** The Code key check (RTMD-C-001.7): one route of each group as each caller. A route whose answer names a day
 *  (`readsTheDay`) runs on the fixed day, as cd-stats does. */
export const PRESENCE_ROUTES: { group: string; path: (sessionId: string) => string; readsTheDay?: boolean }[] = [
  { group: 'sessions', path: () => '/api/v1/code/sessions' },
  { group: 'session history', path: (id) => session(id, '/resume') },
  { group: 'git and commands', path: (id) => session(id, '/git/status') },
  { group: 'environment', path: () => '/api/v1/code/stats', readsTheDay: true },
  { group: 'turns', path: (id) => session(id, '/stream') },
]
const presence: CodeCase[] = PRESENCE_ROUTES.flatMap(({ group, path, readsTheDay }) =>
  ([['host', HOST], ['open-lan', OPEN_LAN], ['keyed', LAN_K], ['remote', REMOTE]] as const).map(
    ([who, caller]): CodeCase => ({
      id: `cd-presence-${group.replaceAll(' ', '-')}-${who}`,
      criteria: ['RTMD-C-001.7'],
      group,
      route: `GET ${path(':id')}`,
      fresh: who === 'host' || who === 'keyed',
      prepare: async (w) => {
        if (readsTheDay) w.fx.fixedDayUntilSettled()
        const { sessionId } = await w.fx.codeSession()
        const target = path(sessionId)
        return { caller, path: target, ...(target.endsWith('/resume') ? post() : {}) }
      },
      settle: (w) => w.fx.settleLater(),
    }),
  ),
)

export const CODE_CASES: CodeCase[] = [...sessions, ...history, ...git, ...environment, ...turns, ...presence]
