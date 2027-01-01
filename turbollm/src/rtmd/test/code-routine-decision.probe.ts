// The inner half of flow:rtmd-code-routine-decision (RTMD-C-005.9), run by code-routine-decision.test.ts in a child
// process with module mocks on: it replaces the exported code-routine authorisation decision in the module production
// calls it from, before anything loads the chat routes, then drives a send and a continue that each author a Code
// routine through the scripted engine's tool call. Not a test file of its own (no .test.ts), so the suite runs it only
// through its parent.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const DECISION_MODULE = new URL('../../chat/send-turn/code-routine-decision.ts', import.meta.url)
const ROUTINE = { flavor: 'code', prompt: 'Run the tests', scheduleDisplay: 'Runs hourly', scheduleRule: { kind: 'interval', everyMs: 3_600_000 }, workspacePath: '/tmp/rtmd-repo', codingAgent: 'pi' }
const REFUSED = 'Error: A valid API key is required to schedule a Code routine from a non-host device.'

test('RTMD-C-005.9 flow:rtmd-code-routine-decision: send and continue consult the replaced decision in its own module', async (t) => {
  assert.ok(existsSync(fileURLToPath(DECISION_MODULE)), 'the code-routine decision has no module of its own (chat/send-turn/code-routine-decision.ts)')
  const decision = { allow: false }
  t.mock.module(DECISION_MODULE.href, { namedExports: { chatCodeAuthorization: () => decision.allow } })
  const { HOST, MODEL_KEY, RtmdDaemon } = await import('./test-support/rtmd-daemon')
  const { Fixtures } = await import('./test-support/fixtures')
  const { SseReader } = await import('./test-support/sse')
  const rtmd = await RtmdDaemon.boot(t, { configure: (c) => { c.daemon.experimental.routines = true } })
  t.mock.method(rtmd.deps.scanner, 'list', () => ({ models: [{ key: MODEL_KEY, name: 'RTMD Model', quant: 'Q4_K_M', sizeLabel: '1 GB' }], scanning: false, lastScanAt: '' }))
  const fx = new Fixtures(rtmd)

  /** One turn (send or continue) whose engine calls create_routine; the call is approved; its tool result. */
  const authorTurn = async (convId: string, path: 'messages' | 'continue'): Promise<string> => {
    rtmd.engine.next('turn', { steps: [{ toolCall: { name: 'create_routine', args: { ...ROUTINE, modelKey: MODEL_KEY } } }] })
    rtmd.engine.next('turn', { steps: [{ text: 'Done.' }] })
    const reader = new SseReader(await rtmd.call(HOST, `/api/v1/conversations/${convId}/${path}`, { method: 'POST', body: path === 'messages' ? { content: 'Schedule the tests hourly' } : {} }))
    let callId: string | undefined
    while (callId === undefined) {
      const frame = await reader.next()
      assert.ok(frame, `${path}: the turn ended without asking for approval`)
      if ('event' in frame && frame.event === 'tool_call' && (frame.data as { status: string }).status === 'awaiting_approval') callId = (frame.data as { id: string }).id
    }
    const approved = await rtmd.call(HOST, `/api/v1/conversations/${convId}/tool-calls/${callId}/approve`, { method: 'POST', body: { toolName: 'create_routine', decision: 'allow' } })
    assert.equal(approved.status, 200)
    const frames = await reader.rest()
    const done = [...reader.frames, ...frames].reverse().find((frame) => 'event' in frame && frame.event === 'tool_call' && (frame.data as { status: string }).status === 'done')
    assert.ok(done, `${path}: the routine call was never answered`)
    return ((done as { data: { result: string } }).data).result
  }

  const refusedConv = await fx.conversation()
  assert.equal(await authorTurn(refusedConv, 'messages'), REFUSED, 'send consulted another decision')
  assert.equal(await authorTurn(refusedConv, 'continue'), REFUSED, 'continue consulted another decision')
  const routines = async () => (await rtmd.json<unknown[]>(HOST, '/api/v1/routines')).body.length
  assert.equal(await routines(), 0)

  decision.allow = true
  const allowedConv = await fx.conversation()
  assert.notEqual(await authorTurn(allowedConv, 'messages'), REFUSED)
  assert.notEqual(await authorTurn(allowedConv, 'continue'), REFUSED)
  assert.equal(await routines(), 2, 'with the decision allowing, both turns author the routine')
})
