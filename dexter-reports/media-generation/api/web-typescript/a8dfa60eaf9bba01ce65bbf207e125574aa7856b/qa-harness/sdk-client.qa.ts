// QA harness for the `sdk client` observations the candidate's tests leave out (their headers say the project does not
// declare `openai`; openai 6.26.0 is installed in turbollm/node_modules and is used here unchanged):
// - contract:mgap-error-statuses: the OpenAI client raises its rate-limit error on the 429 (MGAP-C-060.1) and its
//   server error on the 503 (MGAP-C-060.2).
// - contract:mgap-held-streams: `sdk_stream` (chat.completions.create, stream: true) yields no chunk and raises nothing
//   for the held keep-alives, then yields the engine's reply after the reload (MGAP-C-081.2), in both swap modes.
// The SDK always sends a bearer key; the custom fetch drops it so the call is the method's loopback caller with no key.
// Run: cd turbollm && TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-reporter=tap <this file>
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import OpenAI from '/Users/manish/Documents/TurboLLM/turbollm/node_modules/openai/index.js'
import { blockNonLoopbackConnects } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/autostart-network'
import { bootMediaDaemon, textToImage } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/media-daemon'
import { TestBackend } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/test-backend'
import { MGEN_VALUES } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/vectors'
import { PROBE_REPLY } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/api/test/test-support/held-engine'
import { chatBody, HeldRig, SWAP_MODES } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/api/test/test-support/held-rig'

function sdk(origin: string): OpenAI {
  const noKey: typeof fetch = (url, init) => {
    const headers = new Headers(init?.headers)
    headers.delete('authorization')
    return fetch(url, { ...init, headers })
  }
  return new OpenAI({ baseURL: `${origin}/v1`, apiKey: 'unused', maxRetries: 0, timeout: 600_000, fetch: noKey })
}

async function raised(call: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await call()
    return { returned: value }
  } catch (error) {
    return error
  }
}

test('QA MGAP-C-060.1 sdk client: with the queue full, the OpenAI client raises RateLimitError (429, queue_full)', async (t) => {
  const backend = new TestBackend()
  backend.sharesGpuWithChat = false
  const daemon = await bootMediaDaemon({ backends: { test: backend }, backend: 'test', sharesGpu: false })
  t.after(() => daemon.stop())
  backend.next({ holdBeforeStep: 0 })
  for (let i = 0; i < MGEN_VALUES.queueMaxJobs; i++) {
    const answer = await daemon.client.submit(textToImage(`fill ${i}`))
    assert.equal(answer.failure, null, `filling job ${i}`)
  }
  const error = await raised(() => sdk(daemon.origin).images.generate({ prompt: 'one more' }))
  console.info(`[qa] 060.1 raised ${(error as Error)?.constructor?.name} status=${(error as { status?: number }).status} code=${(error as { code?: string }).code}`)
  assert.ok(error instanceof OpenAI.RateLimitError, `expected RateLimitError, got ${(error as Error)?.constructor?.name}`)
  assert.equal(error.status, 429)
  assert.equal(error.code, 'queue_full')
})

test('QA MGAP-C-060.2 sdk client: with ComfyUI on an unreachable machine, the OpenAI client raises its server error (503, backend_unreachable)', async (t) => {
  const network = blockNonLoopbackConnects()
  t.after(() => network.restore())
  const daemon = await bootMediaDaemon({ backend: 'comfyui', comfyui: { url: 'http://192.0.2.1:8188' } })
  t.after(() => daemon.stop())
  const error = await raised(() => sdk(daemon.origin).images.generate({ prompt: 'a red fox' }))
  console.info(`[qa] 060.2 raised ${(error as Error)?.constructor?.name} status=${(error as { status?: number }).status} code=${(error as { code?: string }).code}`)
  assert.ok(error instanceof OpenAI.InternalServerError, `expected InternalServerError, got ${(error as Error)?.constructor?.name}`)
  assert.equal(error.status, 503)
  assert.equal(error.code, 'backend_unreachable')
})

for (const mode of SWAP_MODES) {
  test(`QA MGAP-C-081.2 sdk client (${mode} swap): a held stream yields no chunk and raises nothing for the keep-alives, then the reply`, { timeout: 180_000 }, async (t) => {
    const rig = await HeldRig.boot(t, { criterion: 'MGAP-C-081', gate: mode === 'gate' })
    await rig.loadModel(rig.models.M)
    const swap = await rig.swap(mode)
    const chunks: { at: number; content: string }[] = []
    let failure: unknown = null
    const consumed = (async () => {
      const body = chatBody(rig.models.M.name, 'sdk-stream', { stream: true }) as OpenAI.ChatCompletionCreateParamsStreaming
      const stream = await sdk(rig.daemon.origin).chat.completions.create({ ...body, stream: true })
      for await (const chunk of stream) chunks.push({ at: performance.now(), content: chunk.choices[0]?.delta?.content ?? '' })
    })().catch((error) => {
      failure = error
    })
    await delay(25_000)
    const chunksWhileHeld = chunks.length
    const failureWhileHeld = failure
    const swapEndedAt = performance.now()
    await swap.end()
    await rig.waitLoaded(rig.models.M)
    await consumed
    const text = chunks.map((c) => c.content).join('')
    console.info(`[qa] 081.2 ${mode}: chunks while held=${chunksWhileHeld}, failure while held=${String(failureWhileHeld)}, chunks after=${chunks.length}, failure=${String(failure)}, text=${JSON.stringify(text)}`)
    assert.equal(chunksWhileHeld, 0, 'no chunk yielded for the keep-alives')
    assert.equal(failureWhileHeld, null, 'nothing raised while held')
    assert.equal(failure, null, 'nothing raised at all')
    assert.ok(chunks.every((c) => c.at >= swapEndedAt), 'every chunk came after the swap ended')
    assert.equal(text, PROBE_REPLY, 'the engine reply after the reload')
  })
}
