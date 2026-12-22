// contract:mgap-held-text (checks.md): /v1 text requests that need the swapped-out chat model M are held instead of
// refused and answered normally after M's reload, in both swap modes (MGAP-C-080.1, .3, .5, .6, .8, .9; MGAP-C-110).
// The hold step sits before route() in both gateway handlers (plan section 3, gateway/held-requests.ts holdForModel).
// The linked-machine case (MGAP-C-080.11) is in held-linked.test.ts.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=120000 src/media/api/test/held-text.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PROBE_REPLY } from './test-support/held-engine'
import { chatBody, HeldRig, messagesBody, SWAP_MODES, type Swap, type SwapMode } from './test-support/held-rig'
import type { WireRequest } from './test-support/held-wire-client'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const REFUSAL_TEXT = /ComfyUI is rendering|engine_busy/

/** Boots the rig for `mode`, loads M and swaps it out. */
async function swappedOut(t: Parameters<typeof HeldRig.boot>[0], criterion: string, mode: SwapMode): Promise<{ rig: HeldRig; swap: Swap }> {
  const rig = await HeldRig.boot(t, { criterion, gate: mode === 'gate' })
  await rig.loadModel(rig.models.M)
  const swap = await rig.swap(mode)
  return { rig, swap }
}

/** Fails unless `request` is still open, with no status line, once the daemon has passed the point a refusal is made. */
async function assertHeld(rig: HeldRig, request: WireRequest, what: string): Promise<void> {
  await rig.checkpoint()
  assert.equal(request.status, null, `${what}: held with no status line, but got ${request.describe()}`)
  assert.equal(request.settled, false, `${what}: still open, but ${request.describe()}`)
}

/** Ends the swap and waits for the held request's answer and for M to be loaded again. */
async function endAndAwait(rig: HeldRig, swap: Swap, request: WireRequest): Promise<void> {
  await swap.end()
  await rig.waitLoaded(rig.models.M)
  await request.done
}

/** The start of M after the swap began: its reload. */
function reloadStart(rig: HeldRig, startsBefore: number): number {
  const reload = rig.starts().slice(startsBefore).find((s) => s.model === rig.models.M.name)
  assert.ok(reload, `M was loaded again after the swap: ${JSON.stringify(rig.starts().map((s) => s.model))}`)
  return reload.at
}

for (const mode of SWAP_MODES) {
  test(`MGAP-C-080.1 a non-streaming chat completion held during a ${mode} swap answers 200 after the reload, never 503, engine_busy or "ComfyUI is rendering"`, { skip: SKIP_WINDOWS }, async (t) => {
    const { rig, swap } = await swappedOut(t, 'MGAP-C-080.1', mode)
    const startsBefore = rig.starts().length
    const chat = rig.v1('/v1/chat/completions', chatBody(rig.models.M.name, 'chat-080.1'))
    await assertHeld(rig, chat, `MGAP-C-080.1 (${mode})`)
    await endAndAwait(rig, swap, chat)

    assert.equal(chat.status, 200, `MGAP-C-080.1 (${mode}): ${chat.describe()}`)
    assert.doesNotMatch(chat.text, REFUSAL_TEXT, `MGAP-C-080.1 (${mode}): no refusal byte`)
    const reply = chat.json() as { model?: string; choices?: { message?: { content?: string } }[] }
    assert.equal(reply.choices?.[0]?.message?.content, PROBE_REPLY, `MGAP-C-080.1 (${mode}): the engine's normal reply`)
    const reached = rig.engine.requestsMarked('chat-080.1')
    assert.equal(reached.length, 1, `MGAP-C-080.1 (${mode}): the engine received the request exactly once`)
    assert.equal(reached[0].model, rig.models.M.name, `MGAP-C-080.1 (${mode}): answered by M`)
    assert.ok(reached[0].at >= reloadStart(rig, startsBefore), `MGAP-C-080.1 (${mode}): routed only after M's reload started`)
  })

  test(`MGAP-C-080.3 a held chat completion whose client disconnects during a ${mode} swap is dropped, and the swap and M's reload run as without it`, { skip: SKIP_WINDOWS }, async (t) => {
    const { rig, swap } = await swappedOut(t, 'MGAP-C-080.3', mode)
    const startsBefore = rig.starts().length
    const dropped = rig.v1('/v1/chat/completions', chatBody(rig.models.M.name, 'dropped-080.3'))
    await assertHeld(rig, dropped, `MGAP-C-080.3 (${mode})`)
    dropped.abort()
    await dropped.done
    await swap.end()
    await rig.waitLoaded(rig.models.M)
    // A later request is answered by M: everything the dropped request could have set off has run by then.
    const later = rig.v1('/v1/chat/completions', chatBody(rig.models.M.name, 'later-080.3'))
    await later.done

    assert.equal(dropped.ending, 'client_aborted', `MGAP-C-080.3 (${mode}): the connection closed from the client side: ${dropped.describe()}`)
    assert.equal(rig.engine.requestsMarked('dropped-080.3').length, 0, `MGAP-C-080.3 (${mode}): the engine never received the dropped request`)
    assert.deepEqual(rig.starts().slice(startsBefore).map((s) => s.model), [rig.models.M.name], `MGAP-C-080.3 (${mode}): only M's reload ran after the swap`)
    assert.equal(later.status, 200, `MGAP-C-080.3 (${mode}): the later request is answered by M: ${later.describe()}`)
    if (swap.jobId) {
      const status = await rig.daemon.client.status(swap.jobId)
      assert.equal(status.body.state, 'done', `MGAP-C-080.3 (${mode}): the swap's job ended done`)
    }
  })

  test(`MGAP-C-080.5 a non-streaming POST /v1/messages held during a ${mode} swap answers 200 with the Anthropic message after the reload, never a 503`, { skip: SKIP_WINDOWS }, async (t) => {
    const { rig, swap } = await swappedOut(t, 'MGAP-C-080.5', mode)
    const startsBefore = rig.starts().length
    const messages = rig.v1('/v1/messages', messagesBody(rig.models.M.name, 'messages-080.5'))
    await assertHeld(rig, messages, `MGAP-C-080.5 (${mode})`)
    await endAndAwait(rig, swap, messages)

    assert.equal(messages.status, 200, `MGAP-C-080.5 (${mode}): ${messages.describe()}`)
    const body = messages.json() as { type?: string; content?: { type?: string; text?: string }[] }
    assert.equal(body.type, 'message', `MGAP-C-080.5 (${mode}): an Anthropic message`)
    assert.equal(body.content?.[0]?.text, PROBE_REPLY, `MGAP-C-080.5 (${mode}): the reply's text`)
    const reached = rig.engine.requestsMarked('messages-080.5')
    assert.equal(reached.length, 1, `MGAP-C-080.5 (${mode}): the engine received it once`)
    assert.ok(reached[0].at >= reloadStart(rig, startsBefore), `MGAP-C-080.5 (${mode}): routed after M's reload started`)
  })

  test(`MGAP-C-080.6 a POST /v1/embeddings held during a ${mode} swap answers 200 with the embeddings after the reload`, { skip: SKIP_WINDOWS }, async (t) => {
    const { rig, swap } = await swappedOut(t, 'MGAP-C-080.6', mode)
    const startsBefore = rig.starts().length
    const embeddings = rig.v1('/v1/embeddings', { model: rig.models.M.name, input: 'embed-080.6' })
    await assertHeld(rig, embeddings, `MGAP-C-080.6 (${mode})`)
    await endAndAwait(rig, swap, embeddings)

    assert.equal(embeddings.status, 200, `MGAP-C-080.6 (${mode}): ${embeddings.describe()}`)
    const body = embeddings.json() as { data?: { embedding?: number[] }[] }
    assert.deepEqual(body.data?.[0]?.embedding, [0.25, 0.5], `MGAP-C-080.6 (${mode}): the engine's embeddings`)
    const reached = rig.engine.requestsMarked('embed-080.6')
    assert.equal(reached.length, 1, `MGAP-C-080.6 (${mode}): the engine received it once`)
    assert.ok(reached[0].at >= reloadStart(rig, startsBefore), `MGAP-C-080.6 (${mode}): routed after M's reload started`)
  })

  test(`MGAP-C-080.8 a remote credential without models:load asking for M during a ${mode} swap is held and answered 200 after the reload, not refused`, { skip: SKIP_WINDOWS }, async (t) => {
    const { rig, swap } = await swappedOut(t, 'MGAP-C-080.8', mode)
    const caller = rig.remoteCaller(['models:use'])
    let answer: Response | null = null
    const request = caller
      .response('POST', '/v1/chat/completions', {
        body: JSON.stringify(chatBody(rig.models.M.name, 'no-load-080.8')),
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(90_000),
      })
      .then((res) => {
        answer = res
        return res
      })
    await rig.checkpoint()
    assert.equal(answer, null, `MGAP-C-080.8 (${mode}): held, but answered ${await (answer as Response | null)?.clone().text()}`)
    await swap.end()
    await rig.waitLoaded(rig.models.M)
    const res = await request
    const text = await res.text()

    assert.equal(res.status, 200, `MGAP-C-080.8 (${mode}): answered ${res.status} ${text}`)
    assert.doesNotMatch(text, /may not load models|ComfyUI is rendering/, `MGAP-C-080.8 (${mode}): no load refusal`)
    assert.equal(rig.engine.requestsMarked('no-load-080.8').length, 1, `MGAP-C-080.8 (${mode}): answered by the engine`)
  })

  test(`MGAP-C-080.9 a chat completion arriving while M's reload runs after a ${mode} swap is answered 200 once M is loaded, with no error`, { skip: SKIP_WINDOWS }, async (t) => {
    const { rig, swap } = await swappedOut(t, 'MGAP-C-080.9', mode)
    const startsBefore = rig.starts().length
    rig.holdLoads()
    await swap.end()
    await rig.waitStarts(startsBefore + 1)
    if (mode === 'queue') assert.equal(await rig.queuePhase(), 'reloading', 'MGAP-C-080.9: the queue phase reads reloading')
    else assert.equal(rig.daemon.deps.manager.status().state, 'starting', 'MGAP-C-080.9: the gate reload of M has started')
    const inReload = rig.v1('/v1/chat/completions', chatBody(rig.models.M.name, 'in-reload-080.9'))
    await assertHeld(rig, inReload, `MGAP-C-080.9 (${mode})`)
    rig.releaseLoads()
    await rig.waitLoaded(rig.models.M)
    await inReload.done

    assert.equal(inReload.status, 200, `MGAP-C-080.9 (${mode}): ${inReload.describe()}`)
    assert.equal(rig.engine.requestsMarked('in-reload-080.9').length, 1, `MGAP-C-080.9 (${mode}): answered by the engine once`)
    assert.deepEqual(rig.starts().slice(startsBefore).map((s) => s.model), [rig.models.M.name], `MGAP-C-080.9 (${mode}): M was loaded once, by its reload`)
  })
}
