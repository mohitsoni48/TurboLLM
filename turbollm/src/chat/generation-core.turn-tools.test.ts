// Turn tools (GitHub #341) through the generation core: a tool that exists for one turn is offered to the model under
// the same agent allow-list as the base tools, refused by the same unlisted guard, and withheld where tools are.
// The fakes follow generation-core.test.ts (no db, no chatTurns on Deps), copied rather than imported.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runGenerationCore, type ApprovalPolicy, type FinalReply, type GenerationPersistence, type GenerationTurn } from './generation-core.js'
import type { Deps } from '../deps.js'
import type { TurnTool } from '../tools/turn-tool.js'

const TURN_TOOL = 'read_notes'

interface RecordingTurnTool extends TurnTool {
  runs: Array<Record<string, unknown>>
}

function recordingTurnTool(): RecordingTurnTool {
  const runs: Array<Record<string, unknown>> = []
  return {
    name: TURN_TOOL,
    runs,
    definition: () => ({ type: 'function', function: { name: TURN_TOOL, description: 'Notes for this turn.' } }),
    run: async (args) => { runs.push(args); return { result: 'the notes' } },
  }
}

function persistence(): GenerationPersistence & { finals: FinalReply[] } {
  const finals: FinalReply[] = []
  return {
    finals,
    saveProgress: () => {},
    restoreUnproduced: () => false,
    finalize: (reply) => { finals.push(reply); return { id: 'reply-1', content: reply.content } },
  }
}

function approvalWith(turnTools: TurnTool[]): ApprovalPolicy {
  return { interactive: false, isCodeAuthorized: false, refuseMcp: true, convOverrides: () => ({ [TURN_TOOL]: 'allow' }), turnTools }
}

function fakeDeps(engineKind = 'llama.cpp'): Deps {
  const snapshot = {
    modelDefaults: { maxTokens: 0 },
    daemon: { autoGenerateTitles: false, experimental: { memory: false }, autoMemoryEnabled: false },
    tools: { toolPolicies: {}, autoAllowAll: false, chatApprovalWaitMinutes: 0 },
  }
  return {
    store: { snapshot: () => snapshot, dir: () => '/data' },
    scanner: { get: () => undefined },
    registry: { active: () => ({ kind: engineKind, id: 'e1', capabilities: {} }) },
    tools: {
      buildToolDefinitions: async () => [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }],
      executeTool: async () => 'registry ran it',
    },
    manager: {
      status: () => ({ state: 'running', model: { key: 'm', name: 'Model', ctx: 4096 } }),
      currentOpts: () => null,
      generationStart: () => {}, generationEnd: () => {}, setLiveGen: () => {}, recordCompletion: () => {},
    },
  } as unknown as Deps
}

function turnFor(allowedTools?: string[]): GenerationTurn {
  return {
    convId: 'conv-1',
    conv: { id: 'conv-1', sampling: {}, preserveThinking: false, ...(allowedTools ? { allowedTools } : {}) },
    engineMessages: [{ role: 'user', content: 'hi' }],
    upstream: { modelField: 'm', modelName: 'Model', ctxMax: 4096, target: 'http://127.0.0.1:1' },
    ac: new AbortController(),
    thinkingBudget: -1,
    reasoningEffort: undefined,
  }
}

const sse = (...chunks: unknown[]): string => `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`
const content = (text: string) => ({ choices: [{ delta: { content: text } }] })
const stop = { choices: [{ delta: {}, finish_reason: 'stop' }] }
const turnToolCall = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-1', function: { name: TURN_TOOL, arguments: '{"page":2}' } }] }, finish_reason: 'tool_calls' }] }

/** Answers request n with `reply(n)`, recording every request body. */
function fakeEngine(reply: (n: number) => string): { bodies: Array<Record<string, unknown>>; restore: () => void } {
  const original = globalThis.fetch
  const bodies: Array<Record<string, unknown>> = []
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return new Response(reply(bodies.length), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as unknown as typeof fetch
  return { bodies, restore: () => { globalThis.fetch = original } }
}

function offeredNames(body: Record<string, unknown>): string[] {
  const tools = (body.tools ?? []) as Array<{ function: { name: string } }>
  return tools.map((t) => t.function.name)
}

async function runTurn(tool: TurnTool, opts: { allowedTools?: string[]; engineKind?: string } = {}) {
  const p = persistence()
  await runGenerationCore(fakeDeps(opts.engineKind), turnFor(opts.allowedTools), { persistence: p, sink: () => {}, approval: approvalWith([tool]) })
  return p
}

test('a turn tool is offered to the model beside the base tools', async () => {
  const engine = fakeEngine(() => sse(content('ok'), stop))
  try {
    await runTurn(recordingTurnTool())
    assert.deepEqual(offeredNames(engine.bodies[0]), ['lookup', TURN_TOOL])
  } finally { engine.restore() }
})

test('a turn tool the model calls runs through the approval executor and its result reaches the reply', async () => {
  const tool = recordingTurnTool()
  const engine = fakeEngine((n) => n === 1 ? sse(turnToolCall) : sse(content('Read them.'), stop))
  try {
    const p = await runTurn(tool)
    assert.deepEqual(tool.runs, [{ page: 2 }])
    assert.equal(p.finals[0].toolCalls[0].result, 'the notes')
  } finally { engine.restore() }
})

test('an agent fixed to no tools is not offered the turn tool', async () => {
  const engine = fakeEngine(() => sse(content('ok'), stop))
  try {
    await runTurn(recordingTurnTool(), { allowedTools: [] })
    assert.deepEqual(offeredNames(engine.bodies[0]), [])
  } finally { engine.restore() }
})

test('an agent whose allow-list names the turn tool is offered it', async () => {
  const engine = fakeEngine(() => sse(content('ok'), stop))
  try {
    await runTurn(recordingTurnTool(), { allowedTools: [TURN_TOOL] })
    assert.deepEqual(offeredNames(engine.bodies[0]), [TURN_TOOL])
  } finally { engine.restore() }
})

test('an agent whose allow-list leaves the turn tool out refuses a call to it without running it', async () => {
  const tool = recordingTurnTool()
  const engine = fakeEngine((n) => n === 1 ? sse(turnToolCall) : sse(content('Could not read them.'), stop))
  try {
    const p = await runTurn(tool, { allowedTools: ['lookup'] })
    assert.deepEqual(offeredNames(engine.bodies[0]), ['lookup'])
    assert.equal(tool.runs.length, 0)
    assert.equal(p.finals[0].toolCalls[0].result, `Error: unknown tool "${TURN_TOOL}"`)
  } finally { engine.restore() }
})

test('an engine path that sends no tools is not offered the turn tool', async () => {
  const engine = fakeEngine(() => sse(content('ok'), stop))
  try {
    await runTurn(recordingTurnTool(), { engineKind: 'vllm' })
    assert.equal('tools' in engine.bodies[0], false)
  } finally { engine.restore() }
})
