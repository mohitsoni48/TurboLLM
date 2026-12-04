// ToolRegistry's first dedicated test file (Phase 4 Task 2). Covers the 5 routine tools' wiring
// into the chat tool surface, and — Task 6 — that the tool-call path and the REST path observe
// identical state against a REAL ConversationStore.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ToolRegistry } from './tool-registry'
import { executeToolCallWithApproval } from './execute-with-approval'
import type { RoutineToolsStore, RunRoutineNowFn } from '../routines/routine-tools'
import { CODE_GATE_MESSAGE, ROUTINES_DISABLED_MESSAGE, TEXT_CLASSIFIER_ROUTINE_MODEL_MESSAGE } from '../routines/routine-routes'
import type { Routine } from '../routines/schema'
import type { ToolsConfig, CustomChatAgent, McpServer } from '../config/config'
import { ConversationStore, IN_MEMORY_DATA_DIR } from '../chat/db'
import type { AgentToolsStore } from '../chat/chat-agent-tools'
import type { ModelToolsStore } from '../models/model-tools'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpDir } from '../test-support/tmp'
import { dummyPdf } from '../test-support/dummy-pdf'
import { READ_FOLDER_FILE, READ_FOLDER_FILE_UNAVAILABLE } from '../chat/folder-files/folder-files-tool'
import { stubFetch } from '../test-support/fetch-stub'

const EMPTY_TOOLS_CFG = {} as ToolsConfig

function fakeRoutine(overrides: Partial<Routine> = {}): Routine {
  return {
    id: 'r1', flavor: 'chat', status: 'active', prompt: 'x', scheduleDisplay: 'd',
    scheduleRule: { kind: 'interval', everyMs: 1000 }, nextFireAt: null, modelKey: 'm',
    createdAt: 'now', updatedAt: 'now', ...overrides,
  } as Routine
}

function fakeStore(routine: Routine | null): RoutineToolsStore {
  return {
    createRoutine: () => routine ?? fakeRoutine(),
    getRoutine: () => routine,
    listRoutines: () => (routine ? [routine] : []),
    updateRoutine: () => routine,
    deleteRoutine: () => true,
    listRoutineRuns: () => [],
  } as unknown as RoutineToolsStore
}

test('buildToolDefinitions: omits the 5 routine tools when no RoutineToolsStore was injected', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  const defs = await reg.buildToolDefinitions()
  assert.ok(!defs.some((d) => d.function.name === 'create_routine'))
})

test('buildToolDefinitions: includes all 5 routine tools once a RoutineToolsStore is injected', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(null))
  const defs = await reg.buildToolDefinitions()
  const names = defs.map((d) => d.function.name)
  for (const n of ['create_routine', 'list_routines', 'update_routine', 'delete_routine', 'run_routine_now']) {
    assert.ok(names.includes(n), `expected ${n} in tool definitions`)
  }
})

// Routines is experimental, off by default (daemon.experimental.routines, config.ts) — the 6th
// constructor param is a LIVE getter (cli.ts passes `() => store.snapshot().daemon.experimental.
// routines`) so Settings → Experimental can flip it without a restart. Every other test in this
// file omits the param entirely and must keep behaving exactly as before (default: enabled).
test('buildToolDefinitions: omits only create_routine when the experimental flag getter reports false', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(null), undefined, undefined, undefined, () => false)
  const defs = await reg.buildToolDefinitions()
  const names = defs.map((d) => d.function.name)
  assert.ok(!names.includes('create_routine'), 'create_routine must not be advertised while disabled')
  for (const n of ['list_routines', 'update_routine', 'delete_routine', 'run_routine_now']) {
    assert.ok(names.includes(n), `${n} should stay available — only creation is gated`)
  }
})

test('executeTool: create_routine refuses with a clear error while the experimental flag getter reports false', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(null), undefined, undefined, undefined, () => false)
  const out = await reg.executeTool({
    id: 't1', name: 'create_routine',
    args: { flavor: 'chat', prompt: 'x', scheduleDisplay: 'd', scheduleRule: { kind: 'interval', everyMs: 1000 }, modelKey: 'm', agentId: 'a' },
  })
  assert.equal(out, `Error: ${ROUTINES_DISABLED_MESSAGE}`)
})

test('executeTool: create_routine succeeds when the experimental flag getter reports true', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(null), undefined, undefined, undefined, () => true)
  const out = await reg.executeTool({
    id: 't1', name: 'create_routine',
    args: { flavor: 'chat', prompt: 'x', scheduleDisplay: 'd', scheduleRule: { kind: 'interval', everyMs: 1000 }, modelKey: 'm', agentId: 'a' },
  })
  assert.match(out, /^Created routine/)
})

test('executeTool: routes create_routine/list_routines/update_routine/delete_routine to the routine store', async () => {
  const routine = fakeRoutine()
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(routine))
  const listed = await reg.executeTool({ id: 't1', name: 'list_routines', args: {} })
  assert.match(listed, new RegExp(routine.id))
})

test('executeTool: run_routine_now uses the injected runRoutineNow callback', async () => {
  const routine = fakeRoutine()
  let called = false
  const runNow: RunRoutineNowFn = async () => { called = true; return { ok: true } }
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(routine), runNow)
  const out = await reg.executeTool({ id: 't1', name: 'run_routine_now', args: { routineId: routine.id } })
  assert.ok(called)
  assert.match(out, /running now/)
})

test('executeTool: run_routine_now without an injected callback reports a clear error rather than throwing', async () => {
  const routine = fakeRoutine()
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(routine))
  const out = await reg.executeTool({ id: 't1', name: 'run_routine_now', args: { routineId: routine.id } })
  assert.match(out, /^Error:/)
})

// Kill switch: matches create_routine's own experimental-flag gate, but for a routine that was
// already armed before the flag was turned off — the "stop ALL routines from running" case
// create-time gating alone does nothing for.
test('executeTool: run_routine_now refuses with a clear error while the experimental flag getter reports false', async () => {
  const routine = fakeRoutine()
  let called = false
  const runNow: RunRoutineNowFn = async () => { called = true; return { ok: true } }
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(routine), runNow, undefined, undefined, () => false)
  const out = await reg.executeTool({ id: 't1', name: 'run_routine_now', args: { routineId: routine.id } })
  assert.equal(out, `Error: ${ROUTINES_DISABLED_MESSAGE}`)
  assert.ok(!called, 'the injected runRoutineNow callback must never be reached while disabled')
})

test('executeTool: an unknown tool name is still reported the same way as before this phase', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  const out = await reg.executeTool({ id: 't1', name: 'nonexistent', args: {} })
  assert.equal(out, 'Error: unknown tool "nonexistent"')
})

// ── code-flavor authorization threading (C1) ─────────────────────────────────
// The whole point of executeTool's `isCodeAuthorized` parameter: it must reach
// execCreateRoutine/execUpdateRoutine/execRunRoutineNow, and must fail CLOSED when the caller
// omits it. A regression here silently reopens the gap routine-routes.ts's codeGateBlocks
// closes on REST.

test('executeTool: create_routine with flavor "code" is REFUSED when the caller omits isCodeAuthorized', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(null))
  const out = await reg.executeTool({
    id: 't1', name: 'create_routine',
    args: {
      flavor: 'code', prompt: 'p', scheduleDisplay: 'd', scheduleRule: { kind: 'interval', everyMs: 60_000 },
      modelKey: 'm', workspacePath: 'C:\\ws', codingAgent: 'pi',
    },
  })
  assert.equal(out, `Error: ${CODE_GATE_MESSAGE}`, 'omitting the trust decision must fail closed')
})

test('executeTool: create_routine with flavor "code" is REFUSED when isCodeAuthorized is explicitly false', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(null))
  const out = await reg.executeTool({
    id: 't1', name: 'create_routine',
    args: {
      flavor: 'code', prompt: 'p', scheduleDisplay: 'd', scheduleRule: { kind: 'interval', everyMs: 60_000 },
      modelKey: 'm', workspacePath: 'C:\\ws', codingAgent: 'pi',
    },
  }, false)
  assert.equal(out, `Error: ${CODE_GATE_MESSAGE}`)
})

test('executeTool: create_routine with flavor "code" is ALLOWED when the caller passes isCodeAuthorized true', async () => {
  const db = new ConversationStore(IN_MEMORY_DATA_DIR)
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, db)
  const out = await reg.executeTool({
    id: 't1', name: 'create_routine',
    args: {
      flavor: 'code', prompt: 'p', scheduleDisplay: 'd', scheduleRule: { kind: 'interval', everyMs: 60_000 },
      modelKey: 'm', workspacePath: 'C:\\ws', codingAgent: 'pi',
    },
  }, true)
  assert.match(out, /pending_confirmation/)
  assert.equal(db.listRoutines().length, 1)
})

test('executeTool: update_routine on a stored CODE routine is refused unless isCodeAuthorized', async () => {
  const stored = fakeRoutine({ flavor: 'code', workspacePath: 'C:\\ws', codingAgent: 'pi' })
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(stored))
  const blocked = await reg.executeTool({ id: 't1', name: 'update_routine', args: { routineId: stored.id, prompt: 'new' } })
  assert.equal(blocked, `Error: ${CODE_GATE_MESSAGE}`)
  const allowed = await reg.executeTool({ id: 't2', name: 'update_routine', args: { routineId: stored.id, prompt: 'new' } }, true)
  assert.match(allowed, /^PREVIEW/, 'an authorized caller gets the normal two-phase preview')
})

// run_routine_now is the sharpest of the three gated tools: it reaches real unattended
// bash/edit/write on the host IMMEDIATELY, with no pending_confirmation step in between, on any
// routine a human ever confirmed (paused included). REST refuses it with 401 for an unauthorized
// caller (routine-routes.ts's /run-now handler); the tool surface must refuse it identically, or a
// keyless LAN caller can list_routines to find a code routine's id and fire it through chat.

test('executeTool: run_routine_now on a CODE routine is REFUSED when the caller omits isCodeAuthorized', async () => {
  const stored = fakeRoutine({ flavor: 'code', status: 'active', workspacePath: 'C:\\ws', codingAgent: 'pi' })
  const runNow: RunRoutineNowFn = async () => { assert.fail('the scheduler must never be reached by an unauthorized caller') }
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(stored), runNow)
  const out = await reg.executeTool({ id: 't1', name: 'run_routine_now', args: { routineId: stored.id } })
  assert.equal(out, `Error: ${CODE_GATE_MESSAGE}`, 'omitting the trust decision must fail closed')
})

test('executeTool: run_routine_now on a CODE routine is REFUSED when isCodeAuthorized is explicitly false', async () => {
  const stored = fakeRoutine({ flavor: 'code', status: 'active', workspacePath: 'C:\\ws', codingAgent: 'pi' })
  const runNow: RunRoutineNowFn = async () => { assert.fail('the scheduler must never be reached by an unauthorized caller') }
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(stored), runNow)
  const out = await reg.executeTool({ id: 't1', name: 'run_routine_now', args: { routineId: stored.id } }, false)
  assert.equal(out, `Error: ${CODE_GATE_MESSAGE}`)
})

test('executeTool: run_routine_now on a PAUSED CODE routine is refused too — the reviewer\'s exact traced target', async () => {
  const stored = fakeRoutine({ flavor: 'code', status: 'paused', workspacePath: 'C:\\ws', codingAgent: 'pi' })
  const runNow: RunRoutineNowFn = async () => { assert.fail('a paused code routine must not be firable by an unauthorized caller either') }
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(stored), runNow)
  assert.equal(await reg.executeTool({ id: 't1', name: 'run_routine_now', args: { routineId: stored.id } }), `Error: ${CODE_GATE_MESSAGE}`)
})

test('executeTool: run_routine_now on a CODE routine is ALLOWED (real scheduler call) when isCodeAuthorized is true', async () => {
  const stored = fakeRoutine({ flavor: 'code', status: 'active', workspacePath: 'C:\\ws', codingAgent: 'pi' })
  let calledWith: string | null = null
  const runNow: RunRoutineNowFn = async (id) => { calledWith = id; return { ok: true } }
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(stored), runNow)
  const out = await reg.executeTool({ id: 't1', name: 'run_routine_now', args: { routineId: stored.id } }, true)
  assert.equal(calledWith, stored.id, 'an authorized caller reaches the real injected scheduler')
  assert.match(out, /running now/)
})

test('executeTool: run_routine_now on a CHAT-flavor routine is unaffected by isCodeAuthorized', async () => {
  const stored = fakeRoutine({ flavor: 'chat', status: 'active' })
  for (const gate of [undefined, false, true] as const) {
    let called = false
    const runNow: RunRoutineNowFn = async () => { called = true; return { ok: true } }
    const reg = new ToolRegistry(EMPTY_TOOLS_CFG, fakeStore(stored), runNow)
    const out = await reg.executeTool({ id: 't1', name: 'run_routine_now', args: { routineId: stored.id } }, gate)
    assert.equal(called, true, `chat flavor must run with isCodeAuthorized=${String(gate)}`)
    assert.match(out, /running now/)
  }
})

test('executeTool: isCodeAuthorized never affects a CHAT-flavor routine', async () => {
  const db = new ConversationStore(IN_MEMORY_DATA_DIR)
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, db)
  const out = await reg.executeTool({
    id: 't1', name: 'create_routine',
    args: {
      flavor: 'chat', prompt: 'p', scheduleDisplay: 'd', scheduleRule: { kind: 'daily', hour: 9, minute: 0 },
      modelKey: 'm', agentId: 'a',
    },
  })
  assert.match(out, /pending_confirmation/, 'an unauthorized caller can still author a chat routine')
})

// ── Task 6: cross-surface consistency ────────────────────────────────────────

test('executeTool: create_routine against a REAL ConversationStore lands pending_confirmation, ' +
  'visible the same way regardless of which surface (chat or Code) made the call', async () => {
  const db = new ConversationStore(IN_MEMORY_DATA_DIR)
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, db)
  const out = await reg.executeTool({
    id: 't1',
    name: 'create_routine',
    args: {
      flavor: 'chat', prompt: 'Summarize my inbox', scheduleDisplay: 'Runs daily at 9:00 AM',
      scheduleRule: { kind: 'daily', hour: 9, minute: 0 }, modelKey: 'm', agentId: 'a',
    },
  })
  assert.match(out, /pending_confirmation/)
  const routines = db.listRoutines()
  assert.equal(routines.length, 1)
  assert.equal(routines[0].status, 'pending_confirmation')
  // Whatever a real GET /api/v1/routines would return (routine-routes.ts calls the same
  // d.db.listRoutines()) — proving the tool-call path and the REST path see identical state.
})

// ── agent tools (list_agents/create_agent) ───────────────────────────────────
// Closes the gap where a chat-flavor create_routine needed an agentId the model had no way to
// discover or create on its own (see chat-agent-tools.ts's module header).

function fakeAgentStore(initial: CustomChatAgent[] = []): AgentToolsStore {
  let customAgents = initial
  return {
    snapshot: () => ({ customAgents }),
    update: (fn) => {
      const cfg = { customAgents: [...customAgents] }
      fn(cfg)
      customAgents = cfg.customAgents
    },
  }
}

test('buildToolDefinitions: omits list_agents/create_agent when no AgentToolsStore was injected', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  const defs = await reg.buildToolDefinitions()
  assert.ok(!defs.some((d) => d.function.name === 'list_agents'))
  assert.ok(!defs.some((d) => d.function.name === 'create_agent'))
})

test('buildToolDefinitions: includes list_agents/create_agent once an AgentToolsStore is injected', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, undefined, undefined, fakeAgentStore())
  const defs = await reg.buildToolDefinitions()
  const names = defs.map((d) => d.function.name)
  assert.ok(names.includes('list_agents'))
  assert.ok(names.includes('create_agent'))
})

test('executeTool: list_agents/create_agent route to the injected agent store, unaffected by isCodeAuthorized', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, undefined, undefined, fakeAgentStore())
  const empty = await reg.executeTool({ id: 't1', name: 'list_agents', args: {} })
  assert.match(empty, /No custom agents/)

  const created = await reg.executeTool({ id: 't2', name: 'create_agent', args: { name: 'Job Search Assistant' } })
  assert.match(created, /^Created agent/)

  const listed = await reg.executeTool({ id: 't3', name: 'list_agents', args: {} })
  assert.match(listed, /Job Search Assistant/)
})

test('executeTool: create_routine can consume the agentId create_agent just returned, in one flow', async () => {
  const db = new ConversationStore(IN_MEMORY_DATA_DIR)
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, db, undefined, fakeAgentStore())

  const created = await reg.executeTool({ id: 't1', name: 'create_agent', args: { name: 'Job Search Assistant', tools: ['web_search'] } })
  const agentId = created.match(/^Created agent (\S+)/)?.[1]
  assert.ok(agentId, `expected an id in: ${created}`)

  const routineOut = await reg.executeTool({
    id: 't2', name: 'create_routine',
    args: {
      flavor: 'chat', prompt: 'Find Android jobs', scheduleDisplay: 'Runs every hour',
      scheduleRule: { kind: 'interval', everyMs: 3_600_000 }, modelKey: 'm', agentId,
    },
  })
  assert.match(routineOut, /pending_confirmation/)
})

// ── model tool (list_models) ──────────────────────────────────────────────────
// Closes the gap where create_routine's modelKey needed a real compound id the model had no way
// to discover — observed live, a caller with no list_models guessed "gpt-4" instead.

function fakeModelStore(models: Array<{ key: string; name: string; quant: string; sizeLabel: string }> = []): ModelToolsStore {
  return { list: () => ({ models }) }
}

test('buildToolDefinitions: omits list_models when no ModelToolsStore was injected', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  const defs = await reg.buildToolDefinitions()
  assert.ok(!defs.some((d) => d.function.name === 'list_models'))
})

test('buildToolDefinitions: includes list_models once a ModelToolsStore is injected', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, undefined, undefined, undefined, fakeModelStore())
  const defs = await reg.buildToolDefinitions()
  assert.ok(defs.some((d) => d.function.name === 'list_models'))
})

test('executeTool: list_models routes to the injected model store and returns the real compound key', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, undefined, undefined, undefined, fakeModelStore([
    { key: 'gemma 4 26b a4b qat|Q4_0|14439362752', name: 'Gemma 4 26B A4B QAT', quant: 'Q4_0', sizeLabel: '26B-A4B' },
  ]))
  const out = await reg.executeTool({ id: 't1', name: 'list_models', args: {} })
  assert.match(out, /gemma 4 26b a4b qat\|Q4_0\|14439362752/)
})

// The registry is what wires the predicate in, so a chat/Code tool call gets the same
// refusal the REST route gives.
function modelsStoreWithClassifiers(): ModelToolsStore {
  return {
    list: () => ({ models: [
      { key: 'm', name: 'm', quant: 'Q4_K_M', sizeLabel: '8B' },
      { key: 'jev-fake-v2', name: 'jev fake v2', quant: 'mlx-fp16', sizeLabel: '4B', jev: { labels: ['contradiction', 'entailment', 'neutral'], architecture: 'Qwen3_5ForSequenceClassification', verified: true } },
      { key: 'laya|laya|1455', name: 'laya', quant: 'laya', sizeLabel: '1.4 GB', laya: { checkpoints: ['english'] } },
    ] }),
  }
}

test('executeTool(create_routine): a Laya modelKey is refused like a Jev one — both are text classification', async () => {
  let created = 0
  const routines = { ...fakeStore(null), createRoutine: () => { created++; return fakeRoutine() } } as unknown as RoutineToolsStore
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, routines, undefined, undefined, modelsStoreWithClassifiers())

  const out = await reg.executeTool({ id: 't1', name: 'create_routine', args: {
    flavor: 'chat', prompt: 'x', scheduleDisplay: 'd', scheduleRule: { kind: 'interval', everyMs: 60_000 },
    modelKey: 'laya|laya|1455', agentId: 'a',
  } })

  assert.equal(out, `Error: ${TEXT_CLASSIFIER_ROUTINE_MODEL_MESSAGE('laya|laya|1455')}`)
  assert.equal(created, 0)
})

test('executeTool(create_routine): a Jev modelKey is refused and createRoutine is never called', async () => {
  let created = 0
  const routines = { ...fakeStore(null), createRoutine: () => { created++; return fakeRoutine() } } as unknown as RoutineToolsStore
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, routines, undefined, undefined, modelsStoreWithClassifiers())

  const out = await reg.executeTool({ id: 't1', name: 'create_routine', args: {
    flavor: 'chat', prompt: 'x', scheduleDisplay: 'd', scheduleRule: { kind: 'interval', everyMs: 60_000 },
    modelKey: 'jev-fake-v2', agentId: 'a',
  } })

  assert.equal(out, `Error: ${TEXT_CLASSIFIER_ROUTINE_MODEL_MESSAGE('jev-fake-v2')}`)
  assert.equal(created, 0)
})

test('executeTool(update_routine): a Jev modelKey is refused and updateRoutine is never called', async () => {
  let updated = 0
  const routine = fakeRoutine()
  const routines = { ...fakeStore(routine), updateRoutine: () => { updated++; return routine } } as unknown as RoutineToolsStore
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, routines, undefined, undefined, modelsStoreWithClassifiers())

  const out = await reg.executeTool({ id: 't1', name: 'update_routine', args: { routineId: routine.id, modelKey: 'jev-fake-v2', confirm: true } })

  assert.equal(out, `Error: ${TEXT_CLASSIFIER_ROUTINE_MODEL_MESSAGE('jev-fake-v2')}`)
  assert.equal(updated, 0)
})

test('executeTool(create_routine): a chat modelKey still creates the routine', async () => {
  let created = 0
  const routines = { ...fakeStore(null), createRoutine: () => { created++; return fakeRoutine() } } as unknown as RoutineToolsStore
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG, routines, undefined, undefined, modelsStoreWithClassifiers())

  const out = await reg.executeTool({ id: 't1', name: 'create_routine', args: {
    flavor: 'chat', prompt: 'x', scheduleDisplay: 'd', scheduleRule: { kind: 'interval', everyMs: 60_000 },
    modelKey: 'm', agentId: 'a',
  } })

  assert.match(out, /pending_confirmation/)
  assert.equal(created, 1)
})

// ── MCP server lifecycle ──────────────────────────────────────────────────────
// A tiny stdio MCP server, configured through env so no argument quoting is involved:
//   FAKE_MCP_LOG   file it appends its pid to on start (counts spawns, finds the process)
//   FAKE_MCP_TOOL  the one tool name tools/list reports
//   FAKE_MCP_MODE  'error-init' rejects initialize; 'stderr' writes 1 MB to stderr per request
//   FAKE_MCP_CALLS file it appends each tools/call's tool name to (what really ran)
const FAKE_MCP_SERVER = `
const fs = require('fs')
if (process.env.FAKE_MCP_LOG) fs.appendFileSync(process.env.FAKE_MCP_LOG, process.pid + '\\n')
const mode = process.env.FAKE_MCP_MODE
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  const lines = buf.split('\\n'); buf = lines.pop()
  for (const l of lines) {
    if (!l.trim()) continue
    const m = JSON.parse(l)
    if (m.id == null) continue
    if (mode === 'error-init' && m.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'boom' } }) + '\\n')
      continue
    }
    // fs.writeSync, not process.stderr.write: a blocking write, like a Python server's logging,
    // so an unread pipe really stalls the server instead of buffering in its own memory.
    if (mode === 'stderr') for (let i = 0; i < 1024; i++) fs.writeSync(2, 'x'.repeat(1023) + '\\n')
    if (m.method === 'tools/call' && process.env.FAKE_MCP_CALLS) fs.appendFileSync(process.env.FAKE_MCP_CALLS, m.params.name + '\\n')
    const result = m.method === 'tools/list' ? { tools: [{ name: process.env.FAKE_MCP_TOOL || 't' }] }
      : m.method === 'tools/call' ? { content: [{ type: 'text', text: 'ran ' + m.params.name }] }
      : {}
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
  }
})
// A real MCP server exits when its stdin closes. Without this the stub outlived its client: on Windows, where the
// client spawns through cmd.exe and killing cmd.exe does not reach it, it kept the whole test process alive.
process.stdin.on('end', () => process.exit(0))
setInterval(() => {}, 1000)
`

function fakeMcpServer(env: Record<string, string>): { server: McpServer; spawnedPids: () => number[]; calls: () => string[] } {
  const dir = tmpDir('tool-registry-mcp-')
  const script = join(dir, 'fake-mcp.cjs')
  writeFileSync(script, FAKE_MCP_SERVER)
  const log = join(dir, 'spawns.log')
  const callLog = join(dir, 'calls.log')
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : [])
  return {
    server: { id: 'srv-1', name: 'S', transport: 'stdio', enabled: true, command: process.execPath, args: [script], env: { FAKE_MCP_LOG: log, FAKE_MCP_CALLS: callLog, ...env } },
    spawnedPids: () => lines(log).map(Number),
    calls: () => lines(callLog),
  }
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

async function mcpToolNames(reg: ToolRegistry): Promise<string[]> {
  return (await reg.buildToolDefinitions()).map((d) => d.function.name).filter((n) => n.startsWith('mcp__'))
}

test('syncMcpServers: editing an enabled server rebuilds its client from the new config', async () => {
  const { server, spawnedPids } = fakeMcpServer({ FAKE_MCP_TOOL: 'old_tool' })
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  try {
    await reg.syncMcpServers([server])
    assert.deepEqual(await mcpToolNames(reg), ['mcp__srv_1__old_tool'])
    await reg.syncMcpServers([{ ...server, env: { ...server.env, FAKE_MCP_TOOL: 'new_tool' } }])
    assert.deepEqual(await mcpToolNames(reg), ['mcp__srv_1__new_tool'])
    // An unchanged config keeps the running client.
    await reg.syncMcpServers([{ ...server, env: { ...server.env, FAKE_MCP_TOOL: 'new_tool' } }])
    assert.equal(spawnedPids().length, 2)
  } finally { reg.disconnectAll() }
})

test('syncMcpServers: concurrent syncs spawn a server once', async () => {
  const { server, spawnedPids } = fakeMcpServer({})
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  try {
    await Promise.all([reg.syncMcpServers([server]), reg.syncMcpServers([server])])
    assert.equal(spawnedPids().length, 1)
  } finally { reg.disconnectAll() }
})

// A real MCP server id is a UUID (POST /api/v1/mcp/servers). buildToolDefinitions names its tools
// with the id's '-' as '_', and that is the name Tool Permissions lists and stores a Deny under;
// resolveToolPolicy looks the policy up by the exact name the model sent. executeTool also took
// the id with its real hyphens, or any mix of '-' and '_', for the same server, so such a
// spelling ran a tool set to Deny (and under Auto-allow all, with no prompt).
const UUID_SERVER_ID = '3f2a1b2c-1111-2222-3333-444455556666'
const CANONICAL_MCP_NAME = 'mcp__3f2a1b2c_1111_2222_3333_444455556666__delete_file'
const OTHER_MCP_SPELLINGS = [
  'mcp__3f2a1b2c-1111-2222-3333-444455556666__delete_file',
  'mcp__3f2a1b2c_1111-2222_3333-444455556666__delete_file',
]

test('executeTool runs an MCP tool only under the name buildToolDefinitions gives it', async () => {
  const { server, calls } = fakeMcpServer({ FAKE_MCP_TOOL: 'delete_file' })
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  try {
    await reg.syncMcpServers([{ ...server, id: UUID_SERVER_ID }])
    assert.deepEqual(await mcpToolNames(reg), [CANONICAL_MCP_NAME])
    assert.equal(await reg.executeTool({ id: 't1', name: CANONICAL_MCP_NAME, args: {} }), 'ran delete_file')
    for (const name of OTHER_MCP_SPELLINGS) {
      assert.match(await reg.executeTool({ id: 't2', name, args: {} }), /^Error: MCP server ".*" not connected\.$/, name)
    }
    assert.deepEqual(calls(), ['delete_file'], 'only the canonical call reaches the server')
  } finally { reg.disconnectAll() }
})

test('a Deny on an MCP tool holds for every spelling of its server id', async () => {
  const { server, calls } = fakeMcpServer({ FAKE_MCP_TOOL: 'delete_file' })
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  const run = (name: string, shape: { interactive: boolean; autoAllowAll: boolean; agentAllowedTools?: string[] }) =>
    executeToolCallWithApproval({
      tools: reg, sink: () => {}, convId: 'c1', id: 't1', name, args: {},
      globalPolicies: { [CANONICAL_MCP_NAME]: 'deny' }, convOverrides: {},
      signal: new AbortController().signal, isCodeAuthorized: true, ...shape,
    })
  // The owner's own chat under Auto-allow all, and a routine run whose allow-list (or the
  // owner's approval of its stalled call, chat-runner.ts) names that spelling.
  const owner = { interactive: true, autoAllowAll: true }
  try {
    await reg.syncMcpServers([{ ...server, id: UUID_SERVER_ID }])
    assert.match((await run(CANONICAL_MCP_NAME, owner)).result, /^Blocked: this tool is set to Deny/)
    for (const name of OTHER_MCP_SPELLINGS) {
      assert.match((await run(name, owner)).result, /not connected/, name)
      assert.match((await run(name, { interactive: false, autoAllowAll: false, agentAllowedTools: [name] })).result, /not connected/, name)
    }
    assert.deepEqual(calls(), [], 'the denied tool never ran')
  } finally { reg.disconnectAll() }
})

// On Windows the client spawns through `cmd.exe /c`: ending only cmd.exe left the server under it running
// (and holding its pipes, so this test file never exited).
test('a stdio MCP server whose initialize fails is not left running', async () => {
  const { server, spawnedPids } = fakeMcpServer({ FAKE_MCP_MODE: 'error-init' })
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  try {
    await reg.syncMcpServers([server])
    assert.deepEqual(await mcpToolNames(reg), [])
    const [pid] = spawnedPids()
    assert.ok(pid)
    for (let i = 0; i < 50 && isAlive(pid); i++) await new Promise((r) => setTimeout(r, 50))
    assert.equal(isAlive(pid), false, 'the failed server process must be killed')
  } finally {
    for (const pid of spawnedPids()) if (isAlive(pid)) process.kill(pid)
    reg.disconnectAll()
  }
})

test('disconnectAll ends the stdio MCP server process itself, not only the cmd.exe or shell in front of it', async () => {
  const { server, spawnedPids } = fakeMcpServer({})
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  try {
    await reg.syncMcpServers([server])
    const [pid] = spawnedPids()
    assert.ok(pid && isAlive(pid), 'the server is running')
    reg.disconnectAll()
    for (let i = 0; i < 100 && isAlive(pid); i++) await new Promise((r) => setTimeout(r, 50))
    assert.equal(isAlive(pid), false, 'the server process must end with its client')
  } finally {
    for (const pid of spawnedPids()) if (isAlive(pid)) process.kill(pid)
  }
})

test('a stdio MCP server that logs heavily to stderr keeps answering', { timeout: 20_000 }, async () => {
  const { server } = fakeMcpServer({ FAKE_MCP_MODE: 'stderr' })
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  try {
    await reg.syncMcpServers([server])
    // Each request writes 1 MB to stderr — far past what an unread pipe holds.
    for (let i = 0; i < 3; i++) assert.deepEqual(await mcpToolNames(reg), ['mcp__srv_1__t'])
  } finally { reg.disconnectAll() }
})

test('an HTTP MCP server that expires the session (404) gets a new session and the request is retried', async () => {
  let session = 's1'
  let initializes = 0
  const http = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const msg = JSON.parse(body)
      if (msg.method === 'initialize') {
        initializes++
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': session })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }))
        return
      }
      if (msg.id == null) { res.writeHead(202); res.end(); return }
      if (req.headers['mcp-session-id'] !== session) { res.writeHead(404); res.end(); return }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'remote' }] } }))
    })
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  try {
    await reg.syncMcpServers([{ id: 'srv-1', name: 'S', transport: 'sse', enabled: true, url }])
    assert.deepEqual(await mcpToolNames(reg), ['mcp__srv_1__remote'])
    session = 's2' // the server restarted: s1 is gone
    assert.deepEqual(await mcpToolNames(reg), ['mcp__srv_1__remote'])
    assert.equal(initializes, 2)
  } finally {
    reg.disconnectAll()
    http.closeAllConnections?.()
    await new Promise((r) => http.close(r))
  }
})

test('executeTool: fetch_url observes tools.pdfReading from config, and updateConfig flips it', async () => {
  // The disabled note proves the PDF was never parsed; the flip proves the tool path reads the
  // config updateConfig installed, not the constructor's.
  const stub = stubFetch(() => new Response(new Uint8Array(dummyPdf), { headers: { 'content-type': 'application/pdf' } }))
  try {
    const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
    const off = await reg.executeTool({ id: 'p1', name: 'fetch_url', args: { url: 'http://files.invalid/dummy.pdf' } })
    assert.match(off, /PDF reading is disabled/)
    reg.updateConfig({ pdfReading: true } as ToolsConfig)
    const on = await reg.executeTool({ id: 'p2', name: 'fetch_url', args: { url: 'http://files.invalid/dummy.pdf' } })
    assert.match(on, /Dummy PDF file/)
  } finally { stub.restore() }
})

test('run_python is offered only when asked for, and executeTool never runs it (GitHub #52)', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  const names = async (opts?: Parameters<ToolRegistry['buildToolDefinitions']>[0]) => (await reg.buildToolDefinitions(opts)).map((t) => t.function.name)
  assert.equal((await names()).includes('run_python'), false)
  assert.equal((await names({ forGeneration: true })).includes('run_python'), false)
  assert.equal((await names({ forGeneration: true, sandbox: true })).includes('run_python'), true)
  // A Code session, a routine or anything else reaching the registry directly is refused: only the approval executor
  // runs it, with a live chat turn's sandbox.
  assert.match(await reg.executeTool({ id: 'x', name: 'run_python', args: { code: 'print(1)' } }, true), /only available in a chat on this computer/)
})

test('read_folder_file is in the catalog only, and executeTool refuses it outside a chat turn (GitHub #341)', async () => {
  const reg = new ToolRegistry(EMPTY_TOOLS_CFG)
  const names = async (opts?: Parameters<ToolRegistry['buildToolDefinitions']>[0]) => (await reg.buildToolDefinitions(opts)).map((t) => t.function.name)
  assert.equal((await names()).includes(READ_FOLDER_FILE), true)
  assert.equal((await names({ forGeneration: true })).includes(READ_FOLDER_FILE), false)
  assert.equal(await reg.executeTool({ id: 'x', name: READ_FOLDER_FILE, args: { name: 'brief.md' } }, true), READ_FOLDER_FILE_UNAVAILABLE)
})

test('refusalBeforePolicy refuses read_folder_file, which runs only as a turn tool, and no other tool', () => {
  assert.equal(ToolRegistry.refusalBeforePolicy(READ_FOLDER_FILE), READ_FOLDER_FILE_UNAVAILABLE)
  assert.equal(ToolRegistry.refusalBeforePolicy('fetch_url'), undefined)
})
