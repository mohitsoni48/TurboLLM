// contract:rtmd-send-steps-alone (RTMD-C-014.7): each send-turn step is called with plain inputs and fake boundaries,
// with no HTTP server and no request object. The spec names the steps but not their signatures; this test pins the
// plan's module and function names (docs/dexter/route-modules-web-typescript-plan.md section 2.3) and the port object
// below. Each step gets one `ports` object holding the daemon's dependencies (the config store the run step reads),
// its conversation store and turns, plus the faked upstream resolver, hold and forced-generation port. The default
// upstream is a local one on the scripted engine. On the base commit chat/send-turn/ does not exist, so every step
// fails to load.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Fixtures } from './test-support/fixtures'
import { RtmdDaemon } from './test-support/rtmd-daemon'

const STEPS = '../../chat/send-turn/'
type Result = Record<string, unknown>
type Step = (...args: unknown[]) => Result | Promise<Result>

async function step(module: string, name: string): Promise<Step> {
  const loaded = (await import(`${STEPS}${module}`)) as Record<string, unknown>
  assert.equal(typeof loaded[name], 'function', `${module} exports ${name}`)
  return loaded[name] as Step
}

/** The fake boundaries: an upstream resolver answering `upstream`, a hold that is `held` or not. */
function portsFor(rtmd: RtmdDaemon, answer: { upstream?: unknown; refusal?: { status: number; message: string }; held?: boolean }) {
  const upstream = { target: rtmd.engine.url, modelField: 'rtmd-model', modelName: 'RTMD Model', ctxMax: 32768 }
  return {
    deps: rtmd.deps,
    store: rtmd.db,
    turns: rtmd.deps.chatTurns,
    upstream: { resolve: async () => answer.refusal ?? answer.upstream ?? upstream },
    hold: { holdFor: () => (answer.held ? { wait: Promise.resolve(), model: 'rtmd-model' } : null) },
    forced: { fromSend: () => null },
  }
}

test('RTMD-C-014.7 contract:rtmd-send-steps-alone: validate returns the needs for a body that passes and the refusal for one that fails', async () => {
  const validateSend = await step('validate-send.ts', 'validateSend')
  const forced = { fromSend: () => null }
  const passes = await validateSend({ content: 'Count to six' }, { forced })
  assert.ok('needs' in passes, JSON.stringify(passes))
  const fails = await validateSend({ content: 4 }, { forced })
  assert.ok('refusal' in fails, JSON.stringify(fails))
})

test('RTMD-C-014.7 contract:rtmd-send-steps-alone: resolve upstream returns the upstream, the hold to wait out, or the refusal', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const resolveTurnUpstream = await step('resolve-upstream.ts', 'resolveTurnUpstream')
  assert.ok('upstream' in (await resolveTurnUpstream(portsFor(rtmd, {}), 'rtmd-model')))
  assert.ok('hold' in (await resolveTurnUpstream(portsFor(rtmd, { held: true }), 'rtmd-model')))
  assert.ok('refusal' in (await resolveTurnUpstream(portsFor(rtmd, { refusal: { status: 503, message: 'The model is not loaded.' } }), 'rtmd-model')))
})

test('RTMD-C-014.7 contract:rtmd-send-steps-alone: persist stores the question and placeholder and claims a free chat; a busy chat gets the refusal and no row', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const validateSend = await step('validate-send.ts', 'validateSend')
  const persistSend = await step('persist-send.ts', 'persistSend')
  const convId = await fx.conversation()
  const { needs } = (await validateSend({ content: 'Count to six' }, { forced: { fromSend: () => null } })) as { needs: unknown }
  const ports = portsFor(rtmd, {})
  const first = await persistSend(ports, convId, needs)
  assert.ok(!('refusal' in first), JSON.stringify(first))
  assert.deepEqual(rtmd.db.getMessages(convId).map((m) => [m.role, m.content]), [['user', 'Count to six'], ['assistant', '']])
  const busy = await persistSend(ports, convId, needs)
  assert.ok('refusal' in busy, 'the chat was not claimed')
  assert.equal(rtmd.db.getMessages(convId).length, 2, 'a busy chat stored rows')
  ;(first as { ac?: AbortController }).ac?.abort()
})

test('RTMD-C-014.7 contract:rtmd-send-steps-alone: run streams the scripted frames to a captured sink, for send and for continue', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const validateSend = await step('validate-send.ts', 'validateSend')
  const persistSend = await step('persist-send.ts', 'persistSend')
  const resolveTurnUpstream = await step('resolve-upstream.ts', 'resolveTurnUpstream')
  const runTurn = await import(`${STEPS}run-turn.ts`) as Record<string, (...args: unknown[]) => unknown>
  for (const kind of ['textTurnBody', 'continueTurnBody'] as const) {
    assert.equal(typeof runTurn[kind], 'function', `run-turn.ts exports ${kind}`)
    const convId = await fx.conversation()
    const ports = portsFor(rtmd, {})
    const { needs } = (await validateSend({ content: 'Count to six' }, { forced: ports.forced })) as { needs: unknown }
    const persisted = await persistSend(ports, convId, needs)
    const resolved = await resolveTurnUpstream(ports, 'rtmd-model')
    const frames: { event: string; data: unknown }[] = []
    const sink = { write: (event: string, data: unknown) => frames.push({ event, data }) }
    rtmd.engine.next('turn', { steps: [{ text: 'One' }, { text: ' two.' }] })
    const body = runTurn[kind]({ ports, convId, needs, ...persisted, ...resolved }) as (sink: unknown) => Promise<unknown>
    await body(sink)
    assert.deepEqual(frames.filter((f) => f.event === 'delta').length, 2, `${kind}: ${JSON.stringify(frames)}`)
    assert.ok(frames.some((f) => f.event === 'done'), `${kind} ends with done`)
  }
})
