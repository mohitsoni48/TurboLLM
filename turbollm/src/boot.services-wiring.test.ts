// How bootDaemon (boot.ts) wires its services to each other, on a real test daemon (test-support/test-daemon.ts).
// These were source scans of cli.ts while it built the daemon in top-level code (cli.idle-hold-wiring,
// cli.comfy-wiring, cli.daily-active-wiring): each one now calls the wired thing and watches where the call goes.
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import type { Manager, StartOpts, Status } from './engines/manager'
import { Emitter } from './telemetry/emit'
import { bootTestDaemon } from './test-support/test-daemon'

// The idle unload waits while a chat needs the model (Manager.holdsEngine): the generation count covers a turn's
// requests and approval waits, not the auto-compaction before them or the title and memory calls after. The behaviour
// is engines/manager.idle.test.ts's and chat/chat-routes.detached.test.ts's.
test("the primary Manager is given the chat's engine hold", async () => {
  const d = await bootTestDaemon()
  try {
    const hold = d.deps.manager.holdsEngine!
    assert.equal(hold(), false)
    d.deps.chatTurns.claim('conv-1', new AbortController(), 'reply-1')
    assert.equal(hold(), true, "the manager reads the daemon's own chatTurns")
  } finally {
    await d.stop()
  }
})

/** A model on engine-1, the selected engine, for the guard to reload when the render ends. */
const RELOADED: StartOpts = {
  engine: { id: 'engine-1', name: 'Engine 1', binPath: '/engines/engine-1/llama-server', kind: 'llama-server', version: '1', capabilities: { kvTypes: [], flags: [] }, addedAt: '' },
  model: { key: 'model-a', name: 'model-a', quant: 'Q4', ctx: 4096, vision: false },
  modelPath: '/models/model-a.gguf',
  extraArgs: [],
}

/** The primary as the guard reaches it, with no engine process: a start runs the guard's checks and then runs. */
function primaryStandIn(t: TestContext, manager: Manager): { starts: StartOpts[] } {
  const starts: StartOpts[] = []
  let running: StartOpts | null = null
  t.mock.method(manager, 'status', () => ({ state: running ? 'running' : 'stopped', err: null, port: 0, pid: 0, model: running?.model ?? null, loadElapsedMs: 0 }) as Status)
  t.mock.method(manager, 'start', async (o: StartOpts, hooks?: { beforeStart?: () => Promise<void>; beforeSpawn?: () => void }) => {
    await hooks?.beforeStart?.()
    hooks?.beforeSpawn?.()
    starts.push(o)
    running = o
  })
  return { starts }
}

// The reload when a render ends: under the gateway's swap lock (a gateway request for that model waits instead of
// loading a second copy), only onto an engine still registered, and recorded by the router as the model it brought
// up. The behaviour is gateway/model-router.comfy-reload.test.ts's, against a guard and router wired the same way.
// Watched through what the guard does (GPGS-SF-1), whichever way it was given its collaborators.
test("the ComfyUI guard's reload after a render runs under the router's swap lock, checks the registry, and reports to the router", async (t) => {
  const d = await bootTestDaemon((c) => {
    c.comfyui.enabled = true
    c.comfyui.gatePath = '/comfyui/custom_nodes/turbollm_gate'
    c.engines = [RELOADED.engine]
    c.activeEngineId = 'engine-1'
  })
  try {
    const comfy = d.deps.comfy!
    const router = d.deps.modelRouter!
    const { starts } = primaryStandIn(t, d.deps.manager)
    const locked = t.mock.method(router, 'withSwapLock', async <T>(fn: () => Promise<T>) => fn())
    const looked = t.mock.method(d.deps.registry, 'get', () => RELOADED.engine)
    const reported = t.mock.method(router, 'reloadedAfterRender', () => {})

    await comfy.acquire('queue')
    assert.equal(comfy.reloadOnReleaseInstead('routine-model', RELOADED), true)
    await comfy.release('queue')
    assert.equal(starts.length, 1)
    assert.equal(locked.mock.callCount(), 1, 'the swap lock is the router\'s')
    assert.ok(looked.mock.callCount() > 0, 'the engine is looked up')
    assert.deepEqual([...new Set(looked.mock.calls.map((c) => c.arguments[0]))], ['engine-1'], 'the lookup is the registry\'s')
    assert.deepEqual(reported.mock.calls.map((c) => c.arguments), [['model-a', 'engine-1']])

    // The engine gone from the registry by the next render's end: nothing is started.
    looked.mock.mockImplementation(() => undefined)
    await comfy.acquire('queue')
    assert.equal(comfy.reloadOnReleaseInstead('routine-model', RELOADED), true)
    await comfy.release('queue')
    assert.equal(starts.length, 1, 'no start on an engine the registry no longer has')
  } finally {
    await d.stop()
  }
})

// daily_active is idempotent per day, but its only call used to be at boot: a daemon left running across midnight
// was counted on its boot day only. It rides a daemonTick, which the restart keeper stops.
test('daily_active is re-checked on a recurring timer, not only at boot', async (t) => {
  const daily = t.mock.method(Emitter.prototype, 'dailyActive')
  t.mock.timers.enable({ apis: ['setInterval'] })
  const d = await bootTestDaemon()
  try {
    assert.equal(daily.mock.callCount(), 1, 'once at boot')
    t.mock.timers.tick(5 * 60_000)
    assert.equal(daily.mock.callCount(), 2, 'and again on the 5-minute tick')
  } finally {
    t.mock.timers.reset()
    await d.stop()
  }
})

// A voice message's words come from a background queue over the daemon's own speech-to-text and chat store
// (ADR-485 D1); the queue's behaviour is chat/voice-transcripts.test.ts's.
test('a daemon with speech-to-text has the voice transcript queue', async () => {
  const { VoiceTranscripts } = await import('./chat/voice-transcripts')
  const d = await bootTestDaemon()
  try {
    assert.ok(d.deps.voice)
    assert.ok(d.deps.transcripts instanceof VoiceTranscripts)
  } finally {
    await d.stop()
  }
})

// The chat store the daemon builds announces its writes on the invalidation bus GET /api/v1/events streams
// (review 4.14), so a reply finished by a detached turn or a routine reaches an open page without its poll.
// The per-method keys are events/chat-store-announcer.test.ts's.
test("the daemon's chat store announces its writes on the invalidation bus", async (t) => {
  const { COALESCE_WINDOW_MS, eventBus } = await import('./events/bus')
  const d = await bootTestDaemon()
  try {
    const heard = new Set<string>()
    t.after(eventBus.subscribe((keys) => { for (const k of keys) heard.add(k) }))
    const conv = d.deps.db.createConversation({ title: 'wired' })
    await new Promise((r) => setTimeout(r, COALESCE_WINDOW_MS + 50))
    assert.ok(heard.has(`conversation:${conv.id}`), `heard ${[...heard].join(', ')}`)
  } finally {
    await d.stop()
  }
})

/** A start that fails just after the start listeners ran (no binary), before a port would be allocated. */
async function startWithoutBinary(manager: import('./engines/manager').Manager): Promise<void> {
  const { join } = await import('node:path')
  const { tmpDir } = await import('./test-support/tmp')
  await assert.rejects(manager.start({
    engine: { id: 'test', name: 'Fake Engine', binPath: '', kind: 'llama-server', version: '', capabilities: { kvTypes: [], flags: [] }, addedAt: '' },
    model: { key: 'm', name: 'Fake Model', quant: 'Q4', ctx: 4096, vision: false },
    modelPath: join(tmpDir('tllm-wiring-start-'), 'not-there.gguf'),
    extraArgs: [],
  }), /no_active_engine/)
}

/** VoiceService's engine-start reading, as its launch and warm-up ask it (private, called here as they call it). */
const voiceSeesEngineStarting = (voice: object) => (voice as { engineStarting(): boolean }).engineStarting()

// OR-2, OR-8, OR-9 (ADR-501): whisper gives the GPU back before an engine starts, and while a start is in flight it
// treats free VRAM as none. The behaviour is voice/voice-service.test.ts's and engines/manager.start-listener.test.ts's.
test("an engine start on the daemon has whisper give the GPU back first, while the daemon's voice service sees the start", async (t) => {
  const d = await bootTestDaemon()
  try {
    const voice = d.deps.voice!
    const seen: boolean[] = []
    const released = t.mock.method(voice, 'releaseGpu', async () => { seen.push(voiceSeesEngineStarting(voice)) })
    assert.equal(voiceSeesEngineStarting(voice), false)
    await startWithoutBinary(d.deps.manager)
    assert.equal(released.mock.callCount(), 1)
    assert.deepEqual(seen, [true], 'engineStarting is Manager.anyStarting')
  } finally {
    await d.stop()
  }
})

test("a stopped daemon's whisper is no longer asked to give the GPU back", async (t) => {
  const d = await bootTestDaemon()
  const released = t.mock.method(d.deps.voice!, 'releaseGpu', async () => {})
  await d.stop()
  const { Manager } = await import('./engines/manager')
  await Manager.runStartListeners()
  assert.equal(released.mock.callCount(), 0)
})

// OR-24: a change of the speech-to-text settings (the GPU switch, a model, the language) is what queues the GPU
// warm-up; the voice service hears the store's writes. Which changes warm what is voice/voice-service.test.ts's.
test("the daemon's voice service hears a settings write", async (t) => {
  const d = await bootTestDaemon()
  try {
    const noted = t.mock.method(d.deps.voice as unknown as { noteModelsInUse(): void }, 'noteModelsInUse', () => {})
    d.deps.store.update((c) => { c.speechToText.language = 'de' })
    assert.equal(noted.mock.callCount(), 1)
  } finally {
    await d.stop()
  }
})
