// The Code routes and the session's shell (GitHub #52 item 4, ADR-491): the picker's list and the custom-path check,
// the shell snapshotted and validated when a session is created (before anything is made), shown on sidebar rows,
// copied by a fork, used by `!command`, and released on archive. A custom path is the host's alone (§3.4, G-2).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hono } from 'hono'
import { ConversationStore, IN_MEMORY_DATA_DIR } from '../chat/db'
import type { ShellOption } from '../contract/code-shells'
import type { Deps } from '../deps'
import { tmpGitRepo } from '../test-support/git-repo'
import type { CodeRunManager } from './code-run-manager'
import { registerCodeRoutes } from './code-routes'
import { shellUnavailableMessage } from './shells/resolve-session'
import { _setWslRunner, registerWslGroup, scopePrefix } from './shells/wsl-reaper'
import type { ResolvedShell, ResolveResult, ShellCatalogPort } from './shells/types'
import { WORKTREES_SUBDIR } from './worktree'

const AUTO: ShellOption = { ref: 'auto', label: 'Automatic (Git Bash / bash)', family: 'auto', os: 'Linux' }
const BASH: ResolvedShell = { ref: 'posix:/bin/bash', label: 'bash (/bin/bash)', family: 'posix', os: 'Linux', program: '/bin/bash' }
const ARCH: ResolvedShell = { ref: 'wsl:Arch', label: 'WSL: Arch', family: 'wsl', os: 'Windows', program: 'C:\\Windows\\System32\\wsl.exe', distro: 'Arch' }
const CUSTOM = 'custom:/opt/shells/bash'
const CUSTOM_SHELL: ResolvedShell = { ref: CUSTOM, label: 'bash (custom)', family: 'posix', os: 'Linux', program: '/opt/shells/bash' }

interface CatalogCalls {
  list: number
  refreshes: number
  resolve: string[]
  validate: string[]
}

/** A catalog that knows `known` and records every call. */
function fakeCatalog(known: ResolvedShell[]): { catalog: ShellCatalogPort; calls: CatalogCalls } {
  const calls: CatalogCalls = { list: 0, refreshes: 0, resolve: [], validate: [] }
  const catalog: ShellCatalogPort = {
    async list(opts) {
      calls.list++
      if (opts?.refresh) calls.refreshes++
      return { shells: [AUTO, ...known.map(({ ref, label, family, os }) => ({ ref, label, family, os }))] }
    },
    async resolve(ref): Promise<ResolveResult> {
      calls.resolve.push(ref)
      if (ref === 'auto') return { ok: true, shell: { ...AUTO, program: '' } }
      if (ref.startsWith('msys2:nope')) return { ok: false, code: 'invalid_input', message: 'Not a shell name.' }
      const shell = known.find((s) => s.ref === ref)
      return shell ? { ok: true, shell } : { ok: false, code: 'shell_unavailable', message: `The shell "${ref}" is not available on this computer.` }
    },
    async validateCustom(path) {
      calls.validate.push(path)
      return { ok: true, option: { ref: `custom:${path}`, label: 'bash (custom)', family: 'posix', os: 'Linux' } }
    },
    cachedLabel: (ref) => known.find((s) => s.ref === ref)?.label,
  }
  return { catalog, calls }
}

interface AppOptions {
  remote?: boolean
  defaultShell?: string
  defaultAgent?: string
  known?: ResolvedShell[]
  withoutCatalog?: boolean
  detectionTimedOut?: boolean
  /** A turn is live in every session, with a model loaded; steers are recorded and delivered into it. */
  liveTurn?: boolean
}

const DETECTION_TIMED_OUT: ResolveResult = { ok: false, code: 'shell_detection_incomplete', message: 'Shell detection timed out; try again.' }

/** A remote caller is an open-LAN peer: app.request() carries no TCP connection, so isLoopback fails closed. */
function makeApp(o: AppOptions = {}) {
  const db = new ConversationStore(IN_MEMORY_DATA_DIR)
  const app = new Hono()
  const config = {
    code: { defaultAgent: o.defaultAgent ?? 'turbollm', defaultShell: o.defaultShell ?? 'auto' },
    daemon: { lanBind: o.remote ?? false },
  }
  const { catalog, calls } = fakeCatalog(o.known ?? [BASH, ARCH, CUSTOM_SHELL])
  if (o.detectionTimedOut) catalog.resolve = async () => DETECTION_TIMED_OUT
  const d = {
    db,
    version: 'test',
    store: { snapshot: () => config, read: () => config },
    shells: o.withoutCatalog ? undefined : catalog,
    manager: { status: () => ({ state: 'running', model: { key: 'm' } }), target: () => ({ url: 'http://engine' }) },
  } as unknown as Deps
  const steers: string[] = []
  const runs = {
    reconcileOnStartup() {},
    isActive: () => o.liveTurn ?? false,
    queued: () => [],
    todos: () => [],
    async steer(_id: string, params: { task: string }) {
      steers.push(params.task)
      return { steered: true, queued: false }
    },
  } as unknown as CodeRunManager
  registerCodeRoutes(app, d, runs)
  return { app, db, calls, steers }
}

const post = (app: Hono, path: string, body: unknown) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const createSession = (app: Hono, extra: Record<string, unknown> = {}) =>
  post(app, '/api/v1/code/sessions', { repoRoot: '/work/repo', task: 'do it', ...extra })

async function errorOf(res: Response): Promise<{ code: string; message: string }> {
  return ((await res.json()) as { error: { code: string; message: string } }).error
}

async function shellOfCreated(db: ConversationStore, res: Response): Promise<string | undefined> {
  assert.equal(res.status, 201, await res.clone().text())
  const { sessionId } = (await res.json()) as { sessionId: string }
  return db.getAgentRun(sessionId)?.shell
}

function codeSession(db: ConversationStore, shell?: string): string {
  const conv = db.createConversation({ kind: 'code', modelKey: 'm' })
  return db.createAgentRun({ convId: conv.id, title: 'T', allowedTools: [], repoRoot: process.cwd(), codeAgent: 'turbollm', shell }).id
}

interface ShellsBody {
  shells: ShellOption[]
  default: string
  defaultAvailable: boolean
  canUseCustom: boolean
}

async function listShells(app: Hono, query = ''): Promise<ShellsBody> {
  const res = await app.request(`/api/v1/code/shells${query}`)
  assert.equal(res.status, 200)
  return (await res.json()) as ShellsBody
}

test('GET /code/shells lists Automatic first, and only the host may use a custom path', async () => {
  const local = await listShells(makeApp().app)
  assert.equal(local.shells[0].ref, 'auto')
  assert.deepEqual(local.shells.map((s) => s.ref), ['auto', 'posix:/bin/bash', 'wsl:Arch', CUSTOM])
  assert.equal(local.default, 'auto')
  assert.equal(local.defaultAvailable, true)
  assert.equal(local.canUseCustom, true)
  assert.equal((await listShells(makeApp({ remote: true }).app)).canUseCustom, false)
})

test('GET /code/shells?refresh=1 asks for a fresh detection, and sends no program path', async () => {
  const { app, calls } = makeApp()
  await listShells(app)
  assert.equal(calls.refreshes, 0)
  const res = await app.request('/api/v1/code/shells?refresh=1')
  assert.equal(calls.refreshes, 1)
  assert.ok(!(await res.text()).includes('"program"'))
})

test('GET /code/shells reports a default that does not resolve as unavailable', async () => {
  assert.equal((await listShells(makeApp({ defaultShell: 'wsl:Gone' }).app)).defaultAvailable, false)
})

test('GET /code/shells reports a custom default as unavailable to a remote caller only (G-2)', async () => {
  assert.equal((await listShells(makeApp({ defaultShell: CUSTOM }).app)).defaultAvailable, true)
  assert.equal((await listShells(makeApp({ defaultShell: CUSTOM, remote: true }).app)).defaultAvailable, false)
})

test('GET /code/shells with no catalog offers Automatic alone', async () => {
  const body = await listShells(makeApp({ withoutCatalog: true }).app)
  assert.deepEqual(body.shells.map((s) => s.ref), ['auto'])
  assert.equal(body.defaultAvailable, true)
})

test('POST /code/shells/validate checks a trimmed path for the host and refuses a remote caller', async () => {
  const { app, calls } = makeApp()
  const res = await post(app, '/api/v1/code/shells/validate', { path: '  /opt/shells/bash  ' })
  assert.equal(res.status, 200)
  assert.equal(((await res.json()) as { ok: boolean }).ok, true)
  assert.deepEqual(calls.validate, ['/opt/shells/bash'])

  const remote = makeApp({ remote: true })
  const refused = await post(remote.app, '/api/v1/code/shells/validate', { path: '/opt/shells/bash' })
  assert.equal(refused.status, 403)
  assert.equal((await errorOf(refused)).code, 'host_only')
  assert.equal(remote.calls.validate.length, 0)
})

test('POST /code/shells/validate refuses a path that is not text', async () => {
  const res = await post(makeApp().app, '/api/v1/code/shells/validate', { path: 5 })
  assert.equal(res.status, 400)
  assert.equal((await errorOf(res)).code, 'invalid_input')
})

test('a new session stores the shell it was started with', async () => {
  const { app, db } = makeApp()
  assert.equal(await shellOfCreated(db, await createSession(app, { shell: 'wsl:Arch' })), 'wsl:Arch')
})

test('a new session started without a shell stores the configured default', async () => {
  const { app, db } = makeApp({ defaultShell: 'posix:/bin/bash' })
  assert.equal(await shellOfCreated(db, await createSession(app)), 'posix:/bin/bash')
})

test('a shell that is not text is refused', async () => {
  const res = await createSession(makeApp().app, { shell: 5 })
  assert.equal(res.status, 400)
  assert.deepEqual(await errorOf(res), { code: 'invalid_input', message: 'shell must be a string.' })
})

test('a shell name that does not parse is refused as invalid input', async () => {
  const res = await createSession(makeApp().app, { shell: 'msys2:nope' })
  assert.equal(res.status, 400)
  assert.equal((await errorOf(res)).code, 'invalid_input')
})

test('an unavailable shell is refused before any worktree or conversation is made', async () => {
  const { app, db } = makeApp()
  const repoRoot = tmpGitRepo('tllm-code-shell-')
  const conversationsBefore = db.listConversations().length
  const res = await createSession(app, { repoRoot, useWorktree: true, shell: 'wsl:Gone' })
  assert.equal(res.status, 400)
  assert.deepEqual(await errorOf(res), { code: 'shell_unavailable', message: 'The shell "wsl:Gone" is not available on this computer.' })
  assert.equal(db.listConversations().length, conversationsBefore)
  assert.equal(db.listAgentRuns().length, 0)
  assert.ok(!existsSync(join(repoRoot, WORKTREES_SUBDIR)), 'no worktree made')
})

test('a remote caller cannot start a session in a custom shell', async () => {
  const { app, db } = makeApp({ remote: true })
  const res = await createSession(app, { shell: CUSTOM })
  assert.equal(res.status, 403)
  assert.deepEqual(await errorOf(res), { code: 'host_only', message: 'Custom shell paths can only be chosen on the computer running TurboLLM.' })
  assert.equal(db.listAgentRuns().length, 0)
})

test('a remote start without a shell while the default is a custom path is refused, naming the usable shells (G-2)', async () => {
  const { app, db } = makeApp({ remote: true, defaultShell: CUSTOM })
  const res = await createSession(app)
  assert.equal(res.status, 403)
  const error = await errorOf(res)
  assert.equal(error.code, 'host_only')
  assert.match(error.message, /default shell is a custom path/)
  for (const ref of ['auto', 'posix:/bin/bash', 'wsl:Arch']) assert.ok(error.message.includes(ref), ref)
  assert.equal(db.listConversations().length, 0)

  assert.equal(await shellOfCreated(db, await createSession(app, { shell: 'auto' })), 'auto')
})

test('the host starting without a shell gets the custom default stored (G-2)', async () => {
  const { app, db } = makeApp({ defaultShell: CUSTOM })
  assert.equal(await shellOfCreated(db, await createSession(app)), CUSTOM)
})

test("a session run by another agent stores no shell", async () => {
  const { app, db } = makeApp({ defaultAgent: 'claude', defaultShell: 'wsl:Arch' })
  assert.equal(await shellOfCreated(db, await createSession(app, { shell: 'wsl:Arch' })), undefined)
})

test('sidebar rows carry the shell and its label without running a detection', async () => {
  const { app, db, calls } = makeApp()
  codeSession(db, 'wsl:Arch')
  codeSession(db)
  const res = await app.request('/api/v1/code/sessions')
  const { sessions } = (await res.json()) as { sessions: Array<{ shell: string; shellLabel: string }> }
  const byShell = Object.fromEntries(sessions.map((s) => [s.shell, s.shellLabel]))
  assert.deepEqual(byShell, { 'wsl:Arch': 'WSL: Arch', auto: 'Automatic' })
  assert.equal(calls.list, 0)
  assert.equal(calls.resolve.length, 0)
})

test('one session also carries its shell and label', async () => {
  const { app, db } = makeApp()
  const conv = db.createConversation({ kind: 'code', modelKey: 'm' })
  const id = db.createAgentRun({ convId: conv.id, title: 'T', allowedTools: [], codeAgent: 'turbollm', shell: 'wsl:Arch' }).id
  const res = await app.request(`/api/v1/code/sessions/${id}`)
  const { session } = (await res.json()) as { session: { shell: string; shellLabel: string } }
  assert.equal(session.shell, 'wsl:Arch')
  assert.equal(session.shellLabel, 'WSL: Arch')
})

test("a fork keeps the original session's shell", async () => {
  const { app, db } = makeApp()
  const id = codeSession(db, 'wsl:Arch')
  const conv = db.getAgentRun(id)?.convId ?? ''
  const message = db.addMessage(conv, 'user', 'hello')
  const res = await post(app, `/api/v1/code/sessions/${id}/fork`, { messageId: message.id })
  assert.equal(res.status, 201, await res.clone().text())
  const { sessionId } = (await res.json()) as { sessionId: string }
  assert.equal(db.getAgentRun(sessionId)?.shell, 'wsl:Arch')
})

/** Forks session `id` from a new message, with `extra` in the body. */
function forkSession(app: Hono, db: ConversationStore, id: string, extra: Record<string, unknown> = {}) {
  const conv = db.getAgentRun(id)?.convId ?? ''
  const message = db.addMessage(conv, 'user', 'hello')
  return post(app, `/api/v1/code/sessions/${id}/fork`, { messageId: message.id, ...extra })
}

test('a fork started with another shell stores that shell and leaves the original unchanged', async () => {
  const { app, db } = makeApp()
  const id = codeSession(db, 'wsl:Arch')
  assert.equal(await shellOfCreated(db, await forkSession(app, db, id, { shell: 'posix:/bin/bash' })), 'posix:/bin/bash')
  assert.equal(db.getAgentRun(id)?.shell, 'wsl:Arch')
})

test('a fork without a shell whose original shell has gone is refused, naming the shell, and nothing is made', async () => {
  const { app, db } = makeApp({ known: [] })
  const id = codeSession(db, 'wsl:Arch')
  const res = await forkSession(app, db, id)
  assert.equal(res.status, 400)
  assert.deepEqual(await errorOf(res), { code: 'shell_unavailable', message: shellUnavailableMessage('wsl:Arch') })
  assert.equal(db.listAgentRuns().length, 1)
  assert.equal(db.listConversations().length, 1)
})

test("a remote caller may fork a custom-shell session without choosing: inheriting is not choosing", async () => {
  const { app, db } = makeApp({ remote: true })
  const id = codeSession(db, CUSTOM)
  assert.equal(await shellOfCreated(db, await forkSession(app, db, id)), CUSTOM)
})

test('a remote caller cannot fork into a custom shell', async () => {
  const { app, db } = makeApp({ remote: true })
  const id = codeSession(db, 'wsl:Arch')
  const res = await forkSession(app, db, id, { shell: CUSTOM })
  assert.equal(res.status, 403)
  assert.deepEqual(await errorOf(res), { code: 'host_only', message: 'Custom shell paths can only be chosen on the computer running TurboLLM.' })
  assert.equal(db.listAgentRuns().length, 1)
})

test('a fork shell that does not parse, or is not text, is refused as invalid input', async () => {
  const { app, db } = makeApp()
  const id = codeSession(db, 'wsl:Arch')
  for (const shell of ['msys2:bogus', 5]) {
    const res = await forkSession(app, db, id, { shell })
    assert.equal(res.status, 400, String(shell))
    assert.equal((await errorOf(res)).code, 'invalid_input')
  }
  assert.equal(db.listAgentRuns().length, 1)
})

test('a worktree session forked into an unavailable shell leaves no new worktree or branch', async () => {
  const { app, db } = makeApp()
  const repoRoot = tmpGitRepo('tllm-code-fork-shell-')
  const created = await createSession(app, { repoRoot, useWorktree: true, worktreeBranch: 'feature', shell: 'wsl:Arch' })
  assert.equal(created.status, 201, await created.clone().text())
  const { sessionId } = (await created.json()) as { sessionId: string }
  const worktreesBefore = readdirSync(join(repoRoot, WORKTREES_SUBDIR))
  const res = await forkSession(app, db, sessionId, { shell: 'wsl:Gone' })
  assert.equal(res.status, 400)
  assert.equal((await errorOf(res)).code, 'shell_unavailable')
  assert.deepEqual(readdirSync(join(repoRoot, WORKTREES_SUBDIR)), worktreesBefore)
  assert.ok(!execFileSync('git', ['branch', '--list', 'feature-fork*'], { cwd: repoRoot, encoding: 'utf8', windowsHide: true }).trim(), 'no fork branch')
})

test('`!command` in a session whose shell has gone is refused with shell_unavailable', async () => {
  const { app, db } = makeApp({ known: [] })
  const id = codeSession(db, 'wsl:Arch')
  const res = await post(app, `/api/v1/code/sessions/${id}/exec`, { command: 'echo hi' })
  assert.equal(res.status, 409)
  const error = await errorOf(res)
  assert.equal(error.code, 'shell_unavailable')
  assert.match(error.message, /is no longer available/)
})

test('a turn in a session whose shell has gone is refused with shell_unavailable before anything is stored (QA F-1)', async () => {
  const { app, db } = makeApp({ known: [] })
  const id = codeSession(db, 'wsl:Arch')
  const convId = db.getAgentRun(id)!.convId
  const res = await post(app, `/api/v1/code/sessions/${id}/messages`, { content: 'next step' })
  assert.equal(res.status, 409)
  assert.deepEqual(await errorOf(res), { code: 'shell_unavailable', message: shellUnavailableMessage('wsl:Arch') })
  assert.equal(db.getConversation(convId, true)?.messages?.length ?? 0, 0, 'no user message stored')
})

test('a steer into a live turn is delivered even though the shell has gone: the live turn keeps its launch spec (review 2 m3)', async () => {
  const { app, db, steers } = makeApp({ known: [], liveTurn: true })
  const id = codeSession(db, 'wsl:Arch')
  const res = await post(app, `/api/v1/code/sessions/${id}/messages`, { content: 'also do this', kind: 'steer' })
  assert.equal(res.status, 202, await res.clone().text())
  assert.equal(((await res.json()) as { steered: boolean }).steered, true)
  assert.deepEqual(steers, ['also do this'])
})

test('a follow-up queued behind a live turn is still refused when the shell has gone', async () => {
  const { app, db } = makeApp({ known: [], liveTurn: true })
  const id = codeSession(db, 'wsl:Arch')
  const res = await post(app, `/api/v1/code/sessions/${id}/messages`, { content: 'then this' })
  assert.equal(res.status, 409)
  assert.equal((await errorOf(res)).code, 'shell_unavailable')
})

test('a steer with no live turn starts a new turn, so it is refused when the shell has gone', async () => {
  const { app, db, steers } = makeApp({ known: [] })
  const id = codeSession(db, 'wsl:Arch')
  const res = await post(app, `/api/v1/code/sessions/${id}/messages`, { content: 'go', kind: 'steer' })
  assert.equal(res.status, 409)
  assert.equal((await errorOf(res)).code, 'shell_unavailable')
  assert.deepEqual(steers, [])
})

test('a turn while shell detection has timed out is refused as retryable (503), never as a gone shell, and nothing is stored', async () => {
  const { app, db } = makeApp({ detectionTimedOut: true })
  const id = codeSession(db, 'wsl:Arch')
  const convId = db.getAgentRun(id)!.convId
  const res = await post(app, `/api/v1/code/sessions/${id}/messages`, { content: 'next step' })
  assert.equal(res.status, 503)
  assert.deepEqual(await errorOf(res), { code: 'shell_detection_incomplete', message: 'Shell detection timed out; try again.' })
  assert.equal(db.getConversation(convId, true)?.messages?.length ?? 0, 0, 'no user message stored')
})

test('`!command` while shell detection has timed out is refused as retryable (503)', async () => {
  const { app, db } = makeApp({ detectionTimedOut: true })
  const id = codeSession(db, 'wsl:Arch')
  const res = await post(app, `/api/v1/code/sessions/${id}/exec`, { command: 'echo hi' })
  assert.equal(res.status, 503)
  assert.equal((await errorOf(res)).code, 'shell_detection_incomplete')
})

test('a fork inheriting its shell while shell detection has timed out is refused as retryable (503)', async () => {
  const { app, db } = makeApp({ detectionTimedOut: true })
  const id = codeSession(db, 'wsl:Arch')
  const res = await forkSession(app, db, id)
  assert.equal(res.status, 503)
  assert.deepEqual(await errorOf(res), { code: 'shell_detection_incomplete', message: 'Shell detection timed out; try again.' })
  assert.equal(db.listAgentRuns().length, 1)
})

test('a new session in a shell while shell detection has timed out is refused as retryable (503)', async () => {
  const { app, db } = makeApp({ detectionTimedOut: true })
  const res = await createSession(app, { shell: 'wsl:Arch' })
  assert.equal(res.status, 503)
  assert.equal((await errorOf(res)).code, 'shell_detection_incomplete')
  assert.equal(db.listAgentRuns().length, 0)
})

test("archiving a session releases what its WSL commands left running", async (t) => {
  const released: string[][] = []
  _setWslRunner(async (args) => {
    released.push(args)
  })
  t.after(() => _setWslRunner(null))
  const { app, db } = makeApp()
  const id = codeSession(db, 'wsl:Arch')
  registerWslGroup(`code-session:${id}`, 'Arch')
  const res = await post(app, `/api/v1/code/sessions/${id}/archive`, {})
  assert.equal(res.status, 200)
  for (let waited = 0; released.length === 0 && waited < 2000; waited += 20) await new Promise((r) => setTimeout(r, 20))
  assert.equal(released.length, 1)
  assert.ok((released[0].at(-1) ?? '').includes(scopePrefix(`code-session:${id}`)))
})
