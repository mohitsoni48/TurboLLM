// Which model answers a /v1 request. A client reads GET /v1/models, picks an id and sends it back, so an id that is
// listed but reaches another model gives a normal-looking reply from the wrong weights. The listing, the claude- alias
// and the router's name matching are unit-tested apart; here the REAL createApp, gateway and ModelRouter take the ids
// from the real list. Every model has an HTTP engine of its own that signs its replies, so the reply says who answered.
//
// The library is a real one, as llama.cpp b9608 ran it: two quants of one model share their display name, and only the
// key tells them apart.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApp } from './server'
import { defaultConfig, type ConfigStore } from './config/config'
import type { Deps } from './deps'
import type { Manager, StartOpts, Status } from './engines/manager'
import type { Registry } from './engines/registry'
import { ModelRouter } from './gateway/model-router'
import type { ModelEntry, Scanner } from './models/scanner'
import { tmpDir } from './test-support/tmp'

const QWEN = 'qwen2.5-1.5b-instruct|Q8_0|1894532128'
const SMOL_Q4 = 'smollm2 135m 8k lc100k mix1 ep2|Q4_K_M|105454432'
const SMOL_Q8 = 'smollm2 135m 8k lc100k mix1 ep2|Q8_0|144811360'
const KEYS = [QWEN, SMOL_Q4, SMOL_Q8]

const entry = (key: string, name: string): ModelEntry => ({
  key, name, path: `/models/${key.replaceAll('|', '-')}.gguf`, format: 'gguf', sizeBytes: 1, arch: 'llama', quant: key.split('|')[1],
  nativeCtx: 4096, blockCount: 1, headCountKv: 1, headDim: 1, vision: false, embedding: false, incomplete: false, parseError: null,
}) as unknown as ModelEntry
const LIBRARY = [entry(QWEN, 'qwen2.5-1.5b-instruct'), entry(SMOL_Q4, 'Smollm2 135M 8k Lc100K Mix1 Ep2'), entry(SMOL_Q8, 'Smollm2 135M 8k Lc100K Mix1 Ep2')]

/** Fixed, or the router reads this machine's with nvidia-smi and the like. */
const HARDWARE = { os: 'linux/x64', cpu: '', cores: 4, ramMB: 16000, gpus: [] }

type After = { after: (fn: () => unknown) => void }

/** One HTTP engine per model, whose reply is the key of the model it runs. */
async function startEngines(t: After): Promise<Map<string, string>> {
  const urls = new Map<string, string>()
  for (const key of KEYS) {
    const server = createServer((req, res) => {
      req.resume().on('end', () => {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', index: 0, message: { role: 'assistant', content: key } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    }))
    urls.set(key, `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  }
  return urls
}

/** The app over the three-model library with nothing loaded. `loads` is every model load, in order. */
async function setUp(t: After, keepN = 1) {
  const urls = await startEngines(t)
  const loads: string[] = []
  /** A Manager whose load only points it at that model's engine: there is no process to spawn. */
  const newManager = (): Manager => {
    let loaded: string | null = null
    return {
      status: (): Status => ({
        state: loaded ? 'running' : 'stopped', err: null, port: 0, pid: 0, loadElapsedMs: 0,
        model: loaded ? { key: loaded, name: loaded, quant: '', ctx: 4096, vision: false } : null,
      }),
      load: async (opts: StartOpts) => {
        loads.push(opts.model.key)
        loaded = opts.model.key
      },
      target: () => (loaded ? urls.get(loaded)! : null),
      currentOpts: () => null,
      restartOpts: () => null,
      sessionStats: () => ({ activeRequests: 0 }),
      touch: () => {},
      generationStart: () => {},
      generationEnd: () => {},
      setLiveGen: () => {},
      recordCompletion: () => {},
    } as unknown as Manager
  }

  const cfg = defaultConfig()
  cfg.gateway.keepN = keepN
  const dir = tmpDir('v1-model-choice-')
  const store = { snapshot: () => cfg, read: () => cfg, update: (fn: (c: typeof cfg) => void) => fn(cfg), dir: () => dir } as unknown as ConfigStore
  const engine = { id: 'e1', name: 'llama.cpp', kind: 'llama-server', capabilities: { flags: [], kvTypes: [] } }
  const registry = { list: () => ({ engines: [engine] }), active: () => engine, customSources: () => [] } as unknown as Registry
  const scanner = { list: () => ({ models: LIBRARY, scanning: false, lastScanAt: '' }), get: (key: string) => LIBRARY.find((m) => m.key === key) } as unknown as Scanner
  const manager = newManager()
  const modelRouter = new ModelRouter(store, registry, manager, scanner, undefined, undefined, newManager, async () => null, () => HARDWARE)
  const app = createApp({
    version: 'test', store, registry, scanner, manager, modelRouter,
    db: new Proxy({}, { get: () => () => [] }),
    telemetry: { firstUse: () => {}, useFeature: () => {}, harnessFirstSeen: () => {} },
  } as unknown as Deps)

  const request = (path: string, body?: unknown) => app.request(path, {
    method: body ? 'POST' : 'GET',
    headers: { Host: '127.0.0.1:6996', 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }, { incoming: { socket: { localPort: 6996, remoteAddress: '127.0.0.1', remotePort: 55555, remoteFamily: 'IPv4' } } } as never)

  return {
    gateway: cfg.gateway,
    loads,
    running: () => [...modelRouter.loadedModelKeys()].filter((key) => KEYS.includes(key)).sort(),
    listedIds: async () => ((await (await request('/v1/models')).json()) as { data: { id: string }[] }).data.map((m) => m.id),
    send: (path: Path, model: string) => request(path, { model, max_tokens: 16, messages: [{ role: 'user', content: 'Say hello.' }] }),
  }
}

type Path = '/v1/chat/completions' | '/v1/messages'
const PATHS: Path[] = ['/v1/chat/completions', '/v1/messages']

/** The key the answering engine signed the reply with. */
async function answeredBy(res: Response): Promise<string | undefined> {
  const body = (await res.json()) as { choices?: { message: { content: string } }[]; content?: { text: string }[] }
  assert.equal(res.status, 200, JSON.stringify(body))
  return body.choices?.[0].message.content ?? body.content?.[0].text
}

const alias = (key: string) => `claude-${key}`
// The aliases are for Claude Code's /model, which talks to /v1/messages; /v1/chat/completions does not take them (#452).
const idsFor = (path: Path, ids: string[]) => ids.filter((id) => path === '/v1/messages' || !id.startsWith('claude-'))
const keyOf = (id: string) => id.replace(/^claude-/, '')

for (const path of PATHS) {
  test(`${path}: every listed id loads the model it names, and that model answers`, async (t) => {
    const { loads, running, listedIds, send } = await setUp(t)
    const listed = await listedIds()
    assert.deepEqual([...listed].sort(), [...KEYS, ...KEYS.map(alias)].sort())

    // Bare ids, then aliases: each request names another model than the one loaded, so none is right by luck.
    const ids = idsFor(path, listed).sort((a, b) => Number(a.startsWith('claude-')) - Number(b.startsWith('claude-')))
    for (const id of ids) {
      assert.equal(await answeredBy(await send(path, id)), keyOf(id), id)
      assert.deepEqual(running(), [keyOf(id)], 'keep-N 1: the model before it is gone')
    }
    assert.deepEqual(loads, ids.map(keyOf), 'one load for each request')
  })

  test(`${path}: with every model kept loaded, requests sent at once are each answered by their own`, async (t) => {
    const { loads, running, listedIds, send } = await setUp(t, 3)
    for (const key of KEYS) await answeredBy(await send(path, key))
    assert.deepEqual(running(), [...KEYS].sort())

    const ids = idsFor(path, await listedIds())
    const answers = await Promise.all([...ids, ...ids].map(async (id) => [id, await answeredBy(await send(path, id))]))

    assert.deepEqual(answers, [...ids, ...ids].map((id) => [id, keyOf(id)]))
    assert.deepEqual(loads, KEYS, 'and none was loaded again')
  })

  test(`${path}: a model the library does not have is answered by the loaded one, and loads nothing`, async (t) => {
    const { loads, send } = await setUp(t)
    await answeredBy(await send(path, SMOL_Q8))

    // The names clients ship with, and a listed key with another size: near enough to match by mistake.
    for (const unknown of ['gpt-4o', 'claude-sonnet-4-5', QWEN.replace('1894532128', '1')]) {
      assert.equal(await answeredBy(await send(path, unknown)), SMOL_Q8, unknown)
    }
    assert.deepEqual(loads, [SMOL_Q8])
  })

  test(`${path}: with nothing loaded, an unknown model is a 503 that names it, and loads nothing`, async (t) => {
    const { loads, send } = await setUp(t)

    const res = await send(path, 'gpt-4o')

    assert.equal(res.status, 503)
    const body = (await res.json()) as { type?: string; error: { type: string; message: string } }
    assert.match(body.error.message, /'gpt-4o'/)
    if (path === '/v1/messages') assert.deepEqual([body.type, body.error.type], ['error', 'api_error'])
    else assert.equal(body.error.type, 'model_not_loaded')
    assert.deepEqual(loads, [])
  })

  test(`${path}: with auto-swap off, the loaded model answers for every listed id, and nothing is loaded`, async (t) => {
    const { gateway, loads, listedIds, send } = await setUp(t)
    await answeredBy(await send(path, SMOL_Q4))
    gateway.autoSwap = false

    const listed = await listedIds()
    assert.deepEqual([...listed].sort(), [...KEYS].sort(), 'no claude- alias: picking one would need a swap')
    for (const id of listed) assert.equal(await answeredBy(await send(path, id)), SMOL_Q4, id)
    assert.deepEqual(loads, [SMOL_Q4])
  })
}
