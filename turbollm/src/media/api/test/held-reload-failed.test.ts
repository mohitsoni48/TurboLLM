// contract:mgap-reload-failed (checks.md): when the swapped-out model M fails to load again, every held /v1 request ends
// with string:mgen.error.reload_failed naming M, in its protocol's shape: a 503 when no stream was opened (marked
// x-should-retry: false), one in-stream error and the end of the stream when one was (MGAP-C-080.4, MGAP-C-082.1 to
// .5; MGAP-C-110). The engine probe's `reload: fail` makes the next start of M exit with a load error. Both swap modes,
// auto-swap on (SF-67).
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=120000 src/media/api/test/held-reload-failed.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apiStrings, fill } from './test-support/gateway-spec'
import { chatBody, HeldRig, messagesBody, SWAP_MODES } from './test-support/held-rig'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const STRINGS = apiStrings()

for (const mode of SWAP_MODES) {
  test(`contract:mgap-reload-failed ${mode} swap: every held request ends with reload_failed`, { skip: SKIP_WINDOWS }, async (t) => {
    const rig = await HeldRig.boot(t, { criterion: 'MGAP-C-082', gate: mode === 'gate' })
    await rig.loadModel(rig.models.M)
    const swap = await rig.swap(mode)
    const M = rig.models.M.name
    const reloadFailed = fill(STRINGS['mgen.error.reload_failed'], { model: M })
    const oaPlain = rig.v1('/v1/chat/completions', chatBody(M, 'oa-plain'))
    const oaStream = rig.v1('/v1/chat/completions', chatBody(M, 'oa-stream', { stream: true }))
    const anPlain = rig.v1('/v1/messages', messagesBody(M, 'an-plain'))
    const anStream = rig.v1('/v1/messages', messagesBody(M, 'an-stream', { stream: true }))
    const embeddings = rig.v1('/v1/embeddings', { model: M, input: 'embeddings' })
    await rig.checkpoint()
    rig.failLoadsOf(rig.models.M)
    await swap.end()
    await Promise.all([oaPlain, oaStream, anPlain, anStream, embeddings].map((r) => r.done))

    await t.test(`MGAP-C-080.4 when the reload fails after a ${mode} swap, a held non-streaming chat completion answers 503, type model_not_loaded, code reload_failed, naming M`, () => {
      assert.equal(oaPlain.status, 503, `MGAP-C-080.4 (${mode}): ${oaPlain.describe()}`)
      assert.deepEqual(oaPlain.json().error, { message: reloadFailed, type: 'model_not_loaded', code: 'reload_failed' }, `MGAP-C-080.4 (${mode})`)
    })

    await t.test(`MGAP-C-082.1 when the reload fails after a ${mode} swap, a held streaming chat completion receives one data line holding the reload_failed error, and the stream ends without [DONE]`, () => {
      assert.equal(oaStream.status, 200, `MGAP-C-082.1 (${mode}): the stream had opened: ${oaStream.describe()}`)
      const data = oaStream.frames().filter((f) => f.kind === 'data')
      assert.equal(data.length, 1, `MGAP-C-082.1 (${mode}): exactly one data line: ${oaStream.text.slice(-400)}`)
      assert.deepEqual(JSON.parse(data[0].data ?? '{}'), { error: { message: reloadFailed, type: 'model_not_loaded', code: 'reload_failed' } }, `MGAP-C-082.1 (${mode})`)
      assert.ok(!oaStream.text.includes('[DONE]'), 'MGAP-C-082.1: no [DONE]')
      assert.equal(oaStream.ending, 'answered', 'MGAP-C-082.1: the daemon ended the stream')
    })

    await t.test(`MGAP-C-082.2 when the reload fails after a ${mode} swap, a held non-streaming POST /v1/messages answers 503 with the Anthropic api_error envelope`, () => {
      assert.equal(anPlain.status, 503, `MGAP-C-082.2 (${mode}): ${anPlain.describe()}`)
      assert.deepEqual(anPlain.json(), { type: 'error', error: { type: 'api_error', message: reloadFailed } }, `MGAP-C-082.2 (${mode})`)
    })

    await t.test(`MGAP-C-082.3 when the reload fails after a ${mode} swap, a held streaming POST /v1/messages receives one error event with the Anthropic envelope, and the stream ends`, () => {
      assert.equal(anStream.status, 200, `MGAP-C-082.3 (${mode}): the stream had opened: ${anStream.describe()}`)
      const frames = anStream.frames()
      const errors = frames.filter((f) => f.kind === 'error')
      assert.equal(errors.length, 1, `MGAP-C-082.3 (${mode}): one error event: ${frames.map((f) => f.kind).join(',')}`)
      assert.deepEqual(JSON.parse(errors[0].data ?? '{}'), { type: 'error', error: { type: 'api_error', message: reloadFailed } }, `MGAP-C-082.3 (${mode})`)
      assert.equal(frames.at(-1)?.kind, 'error', 'MGAP-C-082.3: nothing follows the error')
      assert.equal(anStream.ending, 'answered', 'MGAP-C-082.3: the daemon ended the stream')
    })

    await t.test(`MGAP-C-082.4 when the reload fails after a ${mode} swap, a held POST /v1/embeddings answers 503 with code reload_failed`, () => {
      assert.equal(embeddings.status, 503, `MGAP-C-082.4 (${mode}): ${embeddings.describe()}`)
      assert.equal((embeddings.json().error as { code?: string } | undefined)?.code, 'reload_failed', `MGAP-C-082.4 (${mode}): ${embeddings.text}`)
    })

    await t.test(`MGAP-C-082.5 every non-streaming reload-failed answer after a ${mode} swap carries x-should-retry: false`, () => {
      for (const [name, request] of [['chat completion', oaPlain], ['messages', anPlain], ['embeddings', embeddings]] as const) {
        assert.ok(request.status === 503 && request.text.includes(reloadFailed), `MGAP-C-082.5 (${mode}): ${name} is a reload-failed answer: ${request.describe()}`)
        assert.equal(request.headers['x-should-retry'], 'false', `MGAP-C-082.5 (${mode}): ${name} answered ${request.describe()}`)
      }
    })

    const markers = ['oa-plain', 'oa-stream', 'an-plain', 'an-stream', 'embeddings']
    assert.deepEqual(rig.engine.requests().filter((r) => r.marker !== null && markers.includes(r.marker)), [], 'no held request reached an engine')
  })
}
