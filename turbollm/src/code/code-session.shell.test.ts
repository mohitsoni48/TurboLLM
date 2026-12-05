// Each Code turn runs its bash tools in the session's shell and tells the model which one (GitHub #52 item 4,
// ADR-491). A session whose shell has gone fails its turn before any model call, as shell_unavailable.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBashTool } from '@earendil-works/pi-coding-agent'
import { ConversationStore, IN_MEMORY_DATA_DIR } from '../chat/db'
import type { Deps } from '../deps'
import { tmpDir } from '../test-support/tmp'
import { CodeRunManager, type CodeSessionRunner } from './code-run-manager'
import { buildSessionBashTool, runCodeSession } from './code-session'
import { FILE_TOOLS_SENTENCE } from './shells/describe'
import { AUTO_LAUNCH, toLaunchSpec } from './shells/launch'
import { ShellDetectionIncompleteError, ShellUnavailableError } from './shells/resolve-session'
import type { ResolvedShell, ShellCatalogPort } from './shells/types'

const WSL_ARCH: ResolvedShell = {
  ref: 'wsl:Arch', label: 'WSL: Arch', family: 'wsl', os: 'Windows', program: 'C:\\Windows\\System32\\wsl.exe', distro: 'Arch',
}
const MSYS_CLANG64: ResolvedShell = {
  ref: 'msys2:clang64', label: 'MSYS2 CLANG64', family: 'msys', os: 'Windows', program: 'C:\\msys64\\usr\\bin\\bash.exe',
  msysEnv: 'clang64',
}
const PWSH: ResolvedShell = {
  ref: 'pwsh', label: 'PowerShell 7', family: 'powershell', os: 'Windows', program: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
  powershellMajor: 7,
}

const commandDescription = (tool: { parameters: unknown }) =>
  (tool.parameters as { properties: { command: { description: string } } }).properties.command.description

test("an Automatic session's bash tool is pi's own, word for word", () => {
  const root = tmpDir('tllm-code-shell-auto-')
  const tool = buildSessionBashTool(root, AUTO_LAUNCH, 's1', 's1')
  const pi = createBashTool(root, {})
  assert.equal(tool.name, 'bash')
  assert.equal(tool.description, pi.description)
  assert.ok(!tool.description.includes(FILE_TOOLS_SENTENCE))
  assert.equal(commandDescription(tool), commandDescription(pi))
})

test("a WSL session's bash tool names WSL and the repository's Linux path", () => {
  const tool = buildSessionBashTool('D:\\repo', toLaunchSpec(WSL_ARCH), 's1', 's1')
  assert.equal(tool.name, 'bash')
  assert.match(tool.description, /WSL \(Arch\)/)
  assert.ok(tool.description.includes('/mnt/d/repo'))
})

test('WSL and MSYS2 sessions are told the file tools take repository-relative paths (G-4)', () => {
  for (const shell of [WSL_ARCH, MSYS_CLANG64]) {
    const tool = buildSessionBashTool('D:\\repo', toLaunchSpec(shell), 's1', 's1')
    assert.ok(tool.description.includes(FILE_TOOLS_SENTENCE), shell.ref)
    assert.ok(tool.description.includes('relative to the repository root'), shell.ref)
  }
})

test("a PowerShell session's command parameter says PowerShell (G-7)", () => {
  const tool = buildSessionBashTool('D:\\repo', toLaunchSpec(PWSH), 's1', 's1')
  assert.equal(tool.name, 'bash')
  assert.equal(commandDescription(tool), 'PowerShell command to execute')
  assert.equal(commandDescription(buildSessionBashTool('D:\\repo', AUTO_LAUNCH, 's1', 's1')), 'Bash command to execute')
})

/** A store holding one Code session stored with `shell`, and a catalog that has no shells at all. */
function sessionWithGoneShell(shell: string) {
  const db = new ConversationStore(IN_MEMORY_DATA_DIR)
  const conv = db.createConversation({ kind: 'code' })
  const run = db.createAgentRun({ convId: conv.id, title: 't', allowedTools: [], repoRoot: tmpDir('tllm-code-shell-gone-'), shell })
  const shells: ShellCatalogPort = {
    list: async () => ({ shells: [] }),
    resolve: async (ref) => ({ ok: false, code: 'shell_unavailable', message: `The shell "${ref}" is not available on this computer.` }),
    validateCustom: async () => ({ ok: false, code: 'not_found', message: 'no' }),
    cachedLabel: () => undefined,
  }
  return { db, conv, run, shells }
}

test('a turn in a session whose shell has gone fails as ShellUnavailableError before any model or engine call', async () => {
  const { db, conv, run, shells } = sessionWithGoneShell('wsl:Gone')
  const touched: string[] = []
  const recording = (name: string) => new Proxy({}, { get: (_t, key) => { touched.push(`${name}.${String(key)}`); return () => undefined } })
  const d = { db, shells, store: recording('store'), manager: recording('manager'), modelRouter: recording('modelRouter') } as unknown as Deps
  await assert.rejects(
    runCodeSession({
      d, convId: conv.id, sessionId: run.id, repoRoot: run.repoRoot ?? '', mode: 'auto', thinkingBudget: -1, reasoningEffort: undefined,
      task: 'build it', excludeFromHistory: [], signal: new AbortController().signal, sink: () => {},
    }),
    (e: unknown) => e instanceof ShellUnavailableError && /\(wsl:Gone\) is no longer available/.test(e.message),
  )
  assert.deepEqual(touched, [], 'nothing about the model, the engine or the config was looked at')
})

function runManagerWith(runner: CodeSessionRunner) {
  const db = new ConversationStore(IN_MEMORY_DATA_DIR)
  const conv = db.createConversation({ kind: 'code' })
  const run = db.createAgentRun({ convId: conv.id, title: 't', allowedTools: [], repoRoot: '/repo' })
  const userMsg = db.addMessage(conv.id, 'user', 'go')
  const d = {
    db,
    manager: { status: () => ({ state: 'running', model: { key: 'm' } }) },
    store: { snapshot: () => ({ daemon: { autoGenerateTitles: false } }), read: () => ({ daemon: { autoGenerateTitles: false } }) },
  } as unknown as Deps
  const mgr = new CodeRunManager(d, { runner })
  mgr.enqueue(run.id, { convId: conv.id, repoRoot: '/repo', task: 'go', userMsgId: userMsg.id })
  return { mgr, sessionId: run.id }
}

async function errorFrameOf(runner: CodeSessionRunner): Promise<unknown> {
  const { mgr, sessionId } = runManagerWith(runner)
  for await (const ev of mgr.subscribe(sessionId, 0)) if (ev.event === 'error') return ev.data
  return undefined
}

test('the run manager reports an unavailable shell as shell_unavailable, other failures as run_error', async () => {
  const gone = (async () => { throw new ShellUnavailableError('The shell is gone.') }) as CodeSessionRunner
  assert.deepEqual(await errorFrameOf(gone), { code: 'shell_unavailable', message: 'The shell is gone.' })
  const broken = (async () => { throw new Error('boom') }) as CodeSessionRunner
  assert.deepEqual(await errorFrameOf(broken), { code: 'run_error', message: 'boom' })
})

test('the run manager reports a timed-out shell detection by its retryable code, not as a gone shell', async () => {
  const timedOut = (async () => { throw new ShellDetectionIncompleteError('Shell detection timed out; try again.') }) as CodeSessionRunner
  assert.deepEqual(await errorFrameOf(timedOut), { code: 'shell_detection_incomplete', message: 'Shell detection timed out; try again.' })
})

test('a queued turn whose shell detection timed out fails as ShellDetectionIncompleteError', async () => {
  const { db, conv, run, shells } = sessionWithGoneShell('wsl:Arch')
  shells.resolve = async () => ({ ok: false, code: 'shell_detection_incomplete', message: 'Shell detection timed out; try again.' })
  const d = { db, shells } as unknown as Deps
  await assert.rejects(
    runCodeSession({
      d, convId: conv.id, sessionId: run.id, repoRoot: run.repoRoot ?? '', mode: 'auto', thinkingBudget: -1, reasoningEffort: undefined,
      task: 'build it', excludeFromHistory: [], signal: new AbortController().signal, sink: () => {},
    }),
    (e: unknown) => e instanceof ShellDetectionIncompleteError,
  )
})
