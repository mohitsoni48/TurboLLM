// The model hold rule for every request that needs the chat model, not only a plain text turn (MGEN-C-031.1, .6, .7:
// "a chat turn or any other request"). flow:mgen-chat-held-during-swap and flow:mgen-gate-only-hold drive the daemon's
// own routes: a chat send carrying an image, a voice clip, or asking for a spoken reply, during a queue swap and during
// a gate-only hold (naming the model the gate unloaded, M, and another model, X); and, during a swap, the other paths
// REFACTOR-PROPOSALS.md RP-20 lists: /continue on a voice-recording question, POST .../compact, the agent-run auto
// title, a voice turn's deferred title and memory calls, a Code session turn and the External Chat API's generate.
// Each is held (still open, or accepted and waiting) and completes once the model is back. Today each is refused at
// once with 409 model_not_loaded, or skipped (QA probes probe-c031-image-send, probe-c031-gate-image-send).
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { hashKey } from '../../auth'
import { autoTitleFromConversation } from '../../chat/chat-routes'
import type { Config } from '../../config/config'
import { VOICE_QUIET_MS } from '../../chat/side-work'
import type { ModelEntry } from '../../models/scanner'
import { tmpDir } from '../../test-support/tmp'
import { assertChatHeld, assertHeld, type HeldChatTurn, type Tracked, track } from './test-support/gpu-requests'
import { eventually, GpuRig, type GpuRigOptions } from './test-support/gpu-rig'
import { STAND_IN_REPLY } from './test-support/gpu-stand-in'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
/** A tenth of a second of 16 kHz mono silence as a WAV data URL: a voice clip the chat route accepts. */
const VOICE_CLIP = `data:audio/wav;base64,${silentWav(1_600).toString('base64')}`
const EXT_KEY = 'tllm-mgenholdextkeymgenholdextkeymgenhold01'
/** The External Chat API serves only non-local tenants, whose chats live in a chat-store adapter module. */
const EXT_CHAT_STORE = fileURLToPath(new URL('./test-support/ext-chat-store.ts', import.meta.url))
/** Long enough that eight of them exceed the kept tail of a 12 288-token context, so POST .../compact has a cut. */
const LONG_TURN = 'The quick brown fox jumps over the lazy dog. '.repeat(70)

type HoldKind = 'swap' | 'gate_m' | 'gate_x'

/** One held GPU: the rig, the model a request names, the criterion the hold belongs to, and how it ends. */
interface Held {
  rig: GpuRig
  criterion: string
  /** The model the request names: M during a swap and in gate_m, X in gate_x. */
  names: ModelEntry
  /** Ends the hold (the job drains, or the gate node releases) and waits until a model is loaded again. */
  release(): Promise<void>
}

const HOLD_CRITERION: Record<HoldKind, string> = { swap: 'MGEN-C-031.1', gate_m: 'MGEN-C-031.6', gate_x: 'MGEN-C-031.7' }
const HOLD_NAME: Record<HoldKind, string> = {
  swap: 'during a queue swap',
  gate_m: 'during a gate-only hold, naming the unloaded model',
  gate_x: 'during a gate-only hold, naming another model',
}

/** Boots the rig with every model hearing audio, loads M with options O, and lets `prepare` run while M is up. */
async function bootLoaded(t: TestContext, opts: GpuRigOptions, prepare: (rig: GpuRig) => Promise<void> = async () => {}): Promise<GpuRig> {
  const rig = await GpuRig.boot(t, opts)
  rig.engine.control({ hearsAudio: true })
  await rig.loadModel(rig.models.M)
  await eventually(() => rig.daemon.deps.manager.status().model?.audio === true, `${opts.criterion}: the engine reports M hears audio`)
  await prepare(rig)
  return rig
}

/** Holds the GPU the way `kind` does, after `prepare` ran with M loaded. */
async function hold(t: TestContext, kind: HoldKind, prepare?: (rig: GpuRig) => Promise<void>, opts: Partial<GpuRigOptions> = {}): Promise<Held> {
  const criterion = HOLD_CRITERION[kind]
  const rig = await bootLoaded(t, { criterion, gate: kind !== 'swap', ...opts }, prepare)
  if (kind === 'swap') {
    const job = await rig.submit('swap', { holdBeforeStep: 0 })
    await rig.stage(job, 'rendering')
    await rig.waitUnloaded()
    return {
      rig,
      criterion,
      names: rig.models.M,
      async release() {
        rig.backend.release(job)
        await rig.ended(job)
        await rig.waitLoaded(rig.models.M)
      },
    }
  }
  await (await rig.gateAcquire()).text()
  await rig.waitUnloaded()
  return {
    rig,
    criterion,
    names: kind === 'gate_m' ? rig.models.M : rig.models.X,
    async release() {
      await rig.gateRelease()
      await rig.waitRunning()
    },
  }
}

/** The code a turn ended with: its refusal before the stream, or its `error` frame. */
function endCode(turn: HeldChatTurn, settled: Awaited<HeldChatTurn['result']>): string | undefined {
  assert.ok(settled.ok, `the turn failed on the client: ${turn.describe()}`)
  return settled.value.refusal?.code ?? settled.value.error?.code
}

/** Fails unless `request` is still open, or was accepted (2xx), once the daemon answered two later requests: a refusal
 *  is decided before either. */
async function assertHeldOrAccepted(rig: GpuRig, request: Tracked<Response>, message: string): Promise<void> {
  await rig.daemon.client.modelWait()
  await rig.daemon.client.modelWait()
  if (!request.settled) return
  const settled = await request.result
  assert.ok(settled.ok, `${message}: ${request.describe()}`)
  const res = settled.value
  assert.ok(res.status >= 200 && res.status < 300, `${message}: answered ${res.status} ${await res.clone().text()} instead of being held`)
}

/** The answer of a tracked request once it settled. */
async function answer(request: Tracked<Response>): Promise<{ status: number; body: Record<string, unknown> }> {
  const settled = await request.result
  assert.ok(settled.ok, `the request failed on the client: ${request.describe()}`)
  const text = await settled.value.text()
  return { status: settled.value.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> }
}

for (const kind of ['swap', 'gate_m', 'gate_x'] as const) {
  const criterion = HOLD_CRITERION[kind]

  test(`${criterion} a chat send carrying an image ${HOLD_NAME[kind]} is held, not refused, and answered after the release`, { skip: SKIP_WINDOWS }, async (t) => {
    const held = await hold(t, kind)
    const turn = held.rig.chatStream({ content: 'what is this', images: [PNG_1X1], model: held.names.key })
    await assertChatHeld(turn, `${criterion} image send ${HOLD_NAME[kind]}`)
    await held.release()
    const answered = await turn.result

    assert.equal(endCode(turn, answered), undefined, `${criterion}: the held image send ended ${turn.describe()}`)
    assert.ok(answered.ok && answered.value.reply === STAND_IN_REPLY, `${criterion}: a normal reply after the release: ${turn.describe()}`)
  })

  test(`${criterion} a chat send carrying a voice clip ${HOLD_NAME[kind]} is held, not refused, and answered after the release`, { skip: SKIP_WINDOWS }, async (t) => {
    const held = await hold(t, kind)
    const turn = held.rig.chatStream({ content: '', audio: [VOICE_CLIP], model: held.names.key })
    await assertChatHeld(turn, `${criterion} voice clip send ${HOLD_NAME[kind]}`)
    await held.release()
    const answered = await turn.result

    assert.equal(endCode(turn, answered), undefined, `${criterion}: the held voice send ended ${turn.describe()}`)
    assert.ok(answered.ok && answered.value.reply === STAND_IN_REPLY, `${criterion}: a normal reply after the release: ${turn.describe()}`)
  })

  test(`${criterion} a chat send asking for a spoken reply ${HOLD_NAME[kind]} is held, not refused, and ends after the release as it does with the model loaded`, { skip: SKIP_WINDOWS }, async (t) => {
    // The control: the same send with M loaded and nothing held. The stand-in engine has no realtime voice endpoint, so
    // the answer it gets is the model's own (it cannot answer aloud), which the held send must reach after the release.
    let loadedAnswer: string | undefined
    const held = await hold(t, kind, async (rig) => {
      const control = rig.chatStream({ content: 'say hello', replyAudio: true })
      loadedAnswer = endCode(control, await control.result)
    })
    assert.ok(loadedAnswer && loadedAnswer !== 'model_not_loaded', `${criterion}: control with the model loaded ended ${loadedAnswer}`)
    const turn = held.rig.chatStream({ content: 'say hello', replyAudio: true, model: held.names.key })
    await assertChatHeld(turn, `${criterion} spoken reply send ${HOLD_NAME[kind]}`)
    await held.release()
    const answered = await turn.result

    const code = endCode(turn, answered)
    assert.notEqual(code, 'model_not_loaded', `${criterion}: the held spoken send ended ${turn.describe()}`)
    assert.equal(code, loadedAnswer, `${criterion}: after the release the spoken send ends as it does with the model loaded: ${turn.describe()}`)
  })
}

test('MGEN-C-031.1 a /continue of a voice-recording question during a swap is held, not refused, and answered after the reload', { skip: SKIP_WINDOWS }, async (t) => {
  let conversationId = ''
  let replyId = ''
  const held = await hold(t, 'swap', async (rig) => {
    conversationId = rig.daemon.deps.db.createConversation({ title: 'voice question' }).id
    const first = rig.chatStream({ content: '', audio: [VOICE_CLIP] }, { conversationId })
    const done = await first.result
    assert.ok(done.ok && done.value.reply === STAND_IN_REPLY, `MGEN-C-031.1: the voice question was not answered first: ${first.describe()}`)
    replyId = String((done.value.events.find((e) => e.event === 'done')?.data.message as { id?: string } | undefined)?.id ?? '')
    assert.ok(replyId, 'MGEN-C-031.1: the first reply has an ID')
  })
  const turn = held.rig.chatStream({ regenerate: true, messageId: replyId }, { conversationId, route: 'continue' })
  await assertChatHeld(turn, 'MGEN-C-031.1 /continue on a voice recording during the swap')
  await held.release()
  const answered = await turn.result

  assert.equal(endCode(turn, answered), undefined, `MGEN-C-031.1: the held /continue ended ${turn.describe()}`)
  assert.ok(answered.ok && answered.value.reply === STAND_IN_REPLY, `MGEN-C-031.1: ${turn.describe()}`)
})

test('MGEN-C-031.1 a POST .../compact during a swap is held, not refused, and compacts the chat after the reload', { skip: SKIP_WINDOWS }, async (t) => {
  const held = await hold(t, 'swap')
  const db = held.rig.daemon.deps.db
  const conversationId = db.createConversation({ title: 'long chat' }).id
  for (let i = 0; i < 8; i++) db.addMessage(conversationId, i % 2 === 0 ? 'user' : 'assistant', `${i} ${LONG_TURN}`)
  const compact = held.rig.request(`/api/v1/conversations/${conversationId}/compact`, { body: {} })
  await assertHeldOrAccepted(held.rig, compact, 'MGEN-C-031.1 compact during the swap')
  await held.release()
  const answered = await answer(compact)

  assert.equal(answered.status, 200, `MGEN-C-031.1: compact after the reload answered ${answered.status} ${JSON.stringify(answered.body)}`)
  const conversation = db.getConversation(conversationId) as { compactionSummary?: string | null } | null
  assert.ok(conversation?.compactionSummary, 'MGEN-C-031.1: the chat holds the summary written after the reload')
})

test('MGEN-C-031.1 an agent run auto title asked during a swap is held, not skipped, and written after the reload', { skip: SKIP_WINDOWS }, async (t) => {
  const held = await hold(t, 'swap')
  const deps = held.rig.daemon.deps
  deps.store.update((c) => {
    c.daemon.autoGenerateTitles = true
  })
  const conversationId = deps.db.createConversation({}).id
  deps.db.addMessage(conversationId, 'user', 'list the files in this folder')
  deps.db.addMessage(conversationId, 'assistant', 'There are three files.')
  assert.equal(deps.db.getConversation(conversationId)?.title, 'New chat')
  const title = track(autoTitleFromConversation(deps, conversationId))
  await assertHeld(title, held.rig.settleStarts(), 'MGEN-C-031.1 agent run auto title during the swap')
  await held.release()
  await title.result

  assert.equal(deps.db.getConversation(conversationId)?.title, STAND_IN_REPLY, 'MGEN-C-031.1: the title comes from the model after the reload')
})

/** The quiet-window timers of held voice side work (side-work.ts), captured instead of run, so a test decides when the
 *  voice run has gone quiet. Every other timer runs as usual. */
function captureVoiceQuiet(t: TestContext): { fire(): void } {
  const realSetTimeout = globalThis.setTimeout
  const captured: (() => void)[] = []
  t.mock.method(globalThis, 'setTimeout', ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (ms !== VOICE_QUIET_MS) return realSetTimeout(fn, ms, ...args)
    captured.push(() => fn(...args))
    return realSetTimeout(() => {}, 2_147_483_647)
  }) as typeof setTimeout)
  return {
    fire() {
      assert.ok(captured.length > 0, 'no voice side work was held after the voice turn')
      captured.at(-1)?.()
    },
  }
}

/** A voice turn answered while M is loaded, whose side work is held until the test fires the quiet window during a
 *  swap. */
async function voiceTurnThenSwap(t: TestContext, settings: (c: Config) => void) {
  const quiet = captureVoiceQuiet(t)
  let conversationId = ''
  const held = await hold(t, 'swap', async (rig) => {
    rig.daemon.deps.store.update(settings)
    conversationId = rig.daemon.deps.db.createConversation({}).id
    const turn = rig.chatStream({ content: 'I work as a nurse in Lisbon and I drink green tea every morning.', voice: true }, { conversationId })
    const done = await turn.result
    assert.ok(done.ok && done.value.reply === STAND_IN_REPLY, `the voice turn was not answered: ${turn.describe()}`)
  })
  quiet.fire()
  await held.rig.settleStarts()
  return { held, conversationId }
}

test('MGEN-C-031.1 a voice turn title held until the voice run went quiet, due during a swap, is held and written after the reload', { skip: SKIP_WINDOWS }, async (t) => {
  const { held, conversationId } = await voiceTurnThenSwap(t, (c) => {
    c.daemon.autoGenerateTitles = true
  })
  const db = held.rig.daemon.deps.db
  assert.equal(db.getConversation(conversationId)?.title, 'New chat', 'MGEN-C-031.1: titled while the model was out')
  await held.release()

  await eventually(() => db.getConversation(conversationId)?.title === STAND_IN_REPLY, 'MGEN-C-031.1: the voice turn title written after the reload', 15_000)
})

test('MGEN-C-031.1 a voice turn memory call held until the voice run went quiet, due during a swap, is held and run after the reload', { skip: SKIP_WINDOWS }, async (t) => {
  const { held } = await voiceTurnThenSwap(t, (c) => {
    c.daemon.autoGenerateTitles = false
    c.daemon.experimental.memory = true
    c.daemon.autoMemoryEnabled = true
  })
  const db = held.rig.daemon.deps.db
  assert.deepEqual(db.recentMemoryFactTexts(50), [], 'MGEN-C-031.1: a fact was stored while the model was out')
  await held.release()

  await eventually(() => db.recentMemoryFactTexts(50).includes(STAND_IN_REPLY), 'MGEN-C-031.1: the memory call ran on the model after the reload', 15_000)
})

/** Assistant replies of a conversation that read as the stand-in's reply. */
function standInReplies(rig: GpuRig, conversationId: string): number {
  const messages = rig.daemon.deps.db.getConversation(conversationId, true)?.messages ?? []
  return messages.filter((m) => m.role === 'assistant' && String(m.content).includes(STAND_IN_REPLY)).length
}

test('MGEN-C-031.1 a Code session turn sent during a swap is accepted, not refused, and answered after the reload', { skip: SKIP_WINDOWS }, async (t) => {
  let sessionId = ''
  let conversationId = ''
  const held = await hold(t, 'swap', async (rig) => {
    const db = rig.daemon.deps.db
    conversationId = db.createConversation({ kind: 'code', modelKey: rig.models.M.key }).id
    sessionId = db.createAgentRun({ convId: conversationId, title: 'held session', allowedTools: [], repoRoot: tmpDir('tllm-mgen-hold-code-') }).id
    // The control: a turn with M loaded is answered, so the harness can tell a held turn from a broken one.
    const control = await answer(rig.request(`/api/v1/code/sessions/${sessionId}/messages`, { body: { content: 'say hello' } }))
    assert.equal(control.status, 202, `MGEN-C-031.1: control turn answered ${control.status} ${JSON.stringify(control.body)}`)
    await eventually(() => standInReplies(rig, conversationId) === 1, 'MGEN-C-031.1: the control Code turn is answered')
  })
  const turn = held.rig.request(`/api/v1/code/sessions/${sessionId}/messages`, { body: { content: 'say hello again' } })
  await assertHeldOrAccepted(held.rig, turn, 'MGEN-C-031.1 Code session turn during the swap')
  await held.release()
  const answered = await answer(turn)

  assert.equal(answered.status, 202, `MGEN-C-031.1: the Code turn answered ${answered.status} ${JSON.stringify(answered.body)}`)
  await eventually(() => standInReplies(held.rig, conversationId) === 2, 'MGEN-C-031.1: the held Code turn is answered after the reload', 15_000)
})

test('MGEN-C-031.1 an External Chat API generate during a swap is held, not refused, and its run completes after the reload', { skip: SKIP_WINDOWS }, async (t) => {
  const auth = { authorization: `Bearer ${EXT_KEY}` }
  const extApi = (c: Config) => {
    c.api = { ...c.api, ext: { ...c.api?.ext, enabled: true } }
    c.apiKeys.push({
      id: 'ext', name: 'ext', hash: hashKey(EXT_KEY), prefix: EXT_KEY.slice(0, 12), createdAt: '', lastUsedAt: null,
      tenant: 'mgen-hold', scopes: ['chats:read', 'chats:write', 'runs:write'],
    })
    c.chatStore = { kind: 'module', specifier: EXT_CHAT_STORE, options: { dir: tmpDir('tllm-mgen-hold-ext-') } }
  }
  const newChat = async (rig: GpuRig): Promise<string> => {
    const created = await answer(rig.request('/api/ext/v1/chats', { body: { owner: 'u1' }, headers: auth }))
    assert.ok(created.status >= 200 && created.status < 300 && typeof created.body.id === 'string', `chat create answered ${created.status} ${JSON.stringify(created.body)}`)
    return created.body.id as string
  }
  const generate = (rig: GpuRig, chatId: string) => rig.request(`/api/ext/v1/chats/${chatId}/messages/generate`, { body: { content: 'hello', owner: 'u1' }, headers: auth })
  const runEnds = async (rig: GpuRig, runId: string): Promise<string> => {
    const deadline = performance.now() + 15_000
    for (;;) {
      const status = String((await answer(rig.request(`/api/ext/v1/runs/${runId}?owner=u1`, { method: 'GET', headers: auth }))).body.status ?? '')
      if ((status !== 'queued' && status !== 'streaming') || performance.now() > deadline) return status
      await rig.daemon.client.modelWait()
    }
  }

  const held = await hold(t, 'swap', async (rig) => {
    const control = await answer(generate(rig, await newChat(rig)))
    assert.equal(control.status, 202, `MGEN-C-031.1: control generate answered ${control.status} ${JSON.stringify(control.body)}`)
    assert.equal(await runEnds(rig, String(control.body.id)), 'complete', 'MGEN-C-031.1: the control run completes with M loaded')
  }, { configure: extApi })
  const run = generate(held.rig, await newChat(held.rig))
  await assertHeldOrAccepted(held.rig, run, 'MGEN-C-031.1 External Chat API generate during the swap')
  await held.release()
  const answered = await answer(run)

  assert.equal(answered.status, 202, `MGEN-C-031.1: generate answered ${answered.status} ${JSON.stringify(answered.body)}`)
  assert.equal(await runEnds(held.rig, String(answered.body.id)), 'complete', 'MGEN-C-031.1: the held run completes after the reload')
})

/** `samples` of 16-bit mono 16 kHz silence as a WAV file. */
function silentWav(samples: number): Buffer {
  const data = samples * 2
  const wav = Buffer.alloc(44 + data)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + data, 4)
  wav.write('WAVE', 8)
  wav.write('fmt ', 12)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16_000, 24)
  wav.writeUInt32LE(32_000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(data, 40)
  return wav
}
