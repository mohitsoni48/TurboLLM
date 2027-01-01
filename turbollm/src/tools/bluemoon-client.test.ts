import { test } from 'node:test'
import assert from 'node:assert/strict'
import { delimiter, join } from 'node:path'
import { blueMoonCommand, blueMoonFound, ComputerUseClient, COMPUTER_TOOLS, computerMode, isBlueMoon } from './bluemoon-client'
import { createMcpClient, type IMcpClient } from './mcp-client'
import { ATTENDED_ONLY_MESSAGE, ToolRegistry } from './tool-registry'

/** Blue Moon's own server as the wrapper sees it: each status read takes the next reply. */
function fake(statuses: string[], own = ['bluemoon_run_task']) {
  const calls: Array<[string, Record<string, unknown>]> = []
  const inner: IMcpClient = {
    serverId: 'id-1',
    serverName: 'Blue Moon',
    connect: async () => {},
    disconnect: () => {},
    listTools: async () => own.map((name) => ({ name })),
    callTool: async (name, args) => {
      calls.push([name, args])
      if (name === 'bluemoon_run_task') return 'started task 7'
      if (name === 'bluemoon_task_status') return JSON.stringify({ id: 7, status: statuses.shift() ?? 'running', summary: 'note written' })
      if (name === 'bluemoon_observe') return JSON.stringify({ elements: Array.from({ length: 125 }, (_, i) => `#${i + 1} Button`) })
      return 'stopped'
    },
  }
  return { calls, inner, names: () => calls.map((c) => c[0]) }
}

test('isBlueMoon: the program named bluemoon with the mcp argument, by any path', () => {
  assert.equal(isBlueMoon('bluemoon', ['mcp']), true)
  assert.equal(isBlueMoon('C:\\Apps\\BlueMoon\\bluemoon.exe', ['mcp']), true)
  assert.equal(isBlueMoon('bluemoon', []), false)
  assert.equal(isBlueMoon('npx', ['-y', 'bluemoon', 'mcp']), false)
})

test('blueMoonCommand: a bare name becomes the installed program, a path stays', () => {
  const env = { LOCALAPPDATA: join('home', 'a b', 'Local') }
  const installed = join(env.LOCALAPPDATA, 'Programs', 'BlueMoon', 'bluemoon.exe')
  assert.equal(blueMoonCommand('bluemoon', env, () => true), installed)
  assert.equal(blueMoonCommand('bluemoon', env, () => false), 'bluemoon')
  assert.equal(blueMoonCommand('D:\\x\\bluemoon.exe', env, () => true), 'D:\\x\\bluemoon.exe')
})

test('blueMoonFound: the installed program, a path, or PATH', () => {
  const env = { LOCALAPPDATA: join('home', 'Local'), PATH: ['a', 'b'].join(delimiter) }
  const installed = join(env.LOCALAPPDATA, 'Programs', 'BlueMoon', 'bluemoon.exe')
  assert.equal(blueMoonFound('bluemoon', env, (f) => f === installed), true)
  assert.equal(blueMoonFound('bluemoon', env, (f) => f === join('b', 'bluemoon.exe')), true)
  assert.equal(blueMoonFound('bluemoon', env, () => false), false)
  assert.equal(blueMoonFound(join('x', 'bluemoon.exe'), env, () => false), false)
})

test('createMcpClient: Blue Moon is wrapped, another server is not', () => {
  const blue = createMcpClient({ id: 'a', name: 'Blue Moon', transport: 'stdio', command: 'bluemoon', args: ['mcp'] })
  const other = createMcpClient({ id: 'b', name: 'Other', transport: 'stdio', command: 'other', args: ['mcp'] })
  assert.ok(blue instanceof ComputerUseClient)
  assert.ok(!(other instanceof ComputerUseClient))
})

test('listTools: two tools, and none from a program that is not Blue Moon', async () => {
  assert.deepEqual(await new ComputerUseClient(fake([]).inner).listTools(), COMPUTER_TOOLS)
  assert.deepEqual(await new ComputerUseClient(fake([], ['echo']).inner).listTools(), [])
})

test('do: one call starts the task, waits for it and returns how it ended', async () => {
  const f = fake(['running', 'running', 'done'])
  const out = await new ComputerUseClient(f.inner, 'drive', 1).callTool('do', { task: 'write a note' })
  assert.equal(out, 'done: note written')
  assert.deepEqual(f.calls[0], ['bluemoon_run_task', { text: 'write a note', mode: 'drive' }])
  assert.equal(f.names().filter((n) => n === 'bluemoon_task_status').length, 3)
})

test('do: a refused step is not reported as done', async () => {
  const f = fake([])
  const inner: IMcpClient = {
    ...f.inner,
    callTool: async (n, a) => (n === 'bluemoon_task_status' ? JSON.stringify({ status: 'done', summary: 'needs confirmation (this can send or delete something)' }) : f.inner.callTool(n, a)),
  }
  assert.match(await new ComputerUseClient(inner, 'drive', 1).callTool('do', { task: 'x' }), /^refused: /)
})

test('do: Stop in the chat stops the mouse', async () => {
  const f = fake([])
  const stop = new AbortController()
  const run = new ComputerUseClient(f.inner, 'drive', 1).callTool('do', { task: 'x' }, stop.signal)
  setTimeout(() => stop.abort(), 10)
  assert.equal(await run, 'Stopped by the user.')
  assert.equal(f.names().at(-1), 'bluemoon_stop')
})

test('do: a task past the time limit is stopped', async () => {
  const f = fake([])
  const out = await new ComputerUseClient(f.inner, 'drive', 1, 20).callTool('do', { task: 'x' })
  assert.match(out, /^Stopped: the task ran longer/)
  assert.equal(f.names().at(-1), 'bluemoon_stop')
})

test('do: a state that cannot be read stops the task', async () => {
  const f = fake([])
  const inner: IMcpClient = { ...f.inner, callTool: async (n, a) => (n === 'bluemoon_task_status' ? 'Error: gone' : f.inner.callTool(n, a)) }
  const out = await new ComputerUseClient(inner, 'drive', 1).callTool('do', { task: 'x' })
  assert.match(out, /^Error: /)
  assert.equal(f.names().at(-1), 'bluemoon_stop')
})

test('do: a start that does not answer is stopped too', async () => {
  const f = fake([])
  const inner: IMcpClient = {
    ...f.inner,
    callTool: async (n, a) => {
      if (n === 'bluemoon_run_task') throw new Error('MCP request timeout: tools/call')
      return f.inner.callTool(n, a)
    },
  }
  assert.match(await new ComputerUseClient(inner, 'drive', 1).callTool('do', { task: 'x' }), /timeout/)
  assert.equal(f.names().at(-1), 'bluemoon_stop')
})

test('listTools: the program is asked once, so the list of every turn is the same', async () => {
  let asked = 0
  const f = fake([])
  const inner: IMcpClient = { ...f.inner, listTools: async () => { asked++; return f.inner.listTools() } }
  const client = new ComputerUseClient(inner)
  assert.equal(await client.listTools(), await client.listTools())
  assert.equal(asked, 1)
})

test('do: a task that ended before Stop arrived is reported as it ended', async () => {
  const f = fake(['done'])
  const stop = new AbortController()
  const inner: IMcpClient = {
    ...f.inner,
    callTool: async (n, a) => {
      if (n === 'bluemoon_run_task') stop.abort()
      return f.inner.callTool(n, a)
    },
  }
  assert.equal(await new ComputerUseClient(inner, 'drive', 1).callTool('do', { task: 'x' }, stop.signal), 'done: note written')
})

test('computerMode: only empty or "drive" moves the mouse', () => {
  assert.equal(computerMode(undefined), 'drive')
  assert.equal(computerMode(' Drive '), 'drive')
  for (const v of ['dry-run', 'Dry-Run', 'dryrun', 'off']) assert.equal(computerMode(v), 'dry-run')
})

test('a routine or an External Chat API run is refused the mouse, a chat turn is not', async () => {
  const f = fake(['done'])
  const registry = new ToolRegistry({} as never)
  ;(registry as unknown as { mcpClients: Map<string, IMcpClient> }).mcpClients.set('id-1', new ComputerUseClient(f.inner, 'dry-run', 1))
  const call = { id: '1', name: 'mcp__id_1__do', args: { task: 'x' } }
  assert.equal(await registry.executeTool(call, false, { refuseMcpAgentsAndRoutines: true }), `Error: ${ATTENDED_ONLY_MESSAGE}`)
  assert.equal(f.calls.length, 0)
  assert.equal(await registry.executeTool(call), 'done: note written')
})

test('do: a second task waits its turn, and an empty one is refused', async () => {
  const f = fake(['running', 'done'])
  const client = new ComputerUseClient(f.inner, 'dry-run', 5)
  const first = client.callTool('do', { task: 'one' })
  assert.match(await client.callTool('do', { task: 'two' }), /doing another task/)
  assert.equal(await first, 'done: note written')
  assert.equal(await client.callTool('do', { task: '  ' }), 'Error: task is required.')
  assert.equal(f.calls[0][1].mode, 'dry-run')
})

test('look: the controls as lines, cut at the limit', async () => {
  const out = await new ComputerUseClient(fake([]).inner).callTool('look', {})
  const lines = out.split('\n')
  assert.equal(lines.length, 121)
  assert.equal(lines[0], '#1 Button')
  assert.equal(lines.at(-1), '(5 more controls not listed)')
})
