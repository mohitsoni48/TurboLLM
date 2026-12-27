// `GET /api/v1/models` tells the UI whether the active engine can load each model and, when it
// can't, why (ADR-434 (g): a Jev model shows "Needs vLLM (Linux or WSL2)" instead of vanishing).
// The reason comes from the one shared `modelIncompatibility()` rule.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import { registerApi } from './routes'
import { hashKey } from '../auth'
import { buildQuietGuard } from '../engines/test/test-support/comfy-guard-builder'
import type { Deps } from '../deps'
import type { ModelEntry } from '../models/scanner'
import type { JevInfo } from '../models/jev'
import { tmpDir } from '../test-support/tmp'
import { chatRegistries } from '../test-support/chat-registries'

const OPENJEV: JevInfo = {
  labels: ['contradiction', 'entailment', 'neutral'],
  nliTemplate: 'Premise: {premise}\nHypothesis: {hypothesis}',
  architecture: 'Qwen3_5ForSequenceClassification',
  verified: true,
}

const JEV_KEY = 'qwen3.5 4b nli v2|mlx-fp16|9012345678'
const GGUF_KEY = 'gemma 4 e4b|Q6_K|6217256480'

function entry(overrides: Partial<ModelEntry>): ModelEntry {
  return {
    key: GGUF_KEY, name: 'Gemma 4 E4B', path: '/models/gemma.gguf', dir: '/models',
    format: 'gguf', sizeBytes: 1, sizeLabel: '1 GB', arch: 'gemma4', quant: 'Q6_K', nativeCtx: 4096,
    blockCount: 1, headCountKv: 1, headDim: 1, moe: false, expertCount: 0, nextnLayers: 0,
    vision: false, audio: false, mmprojPath: null, mmprojSizeBytes: 0, perLayerEmbdBytes: 0, hasChatTemplate: true,
    reasoningEffort: false, embedding: false, incomplete: false, parseError: null,
    ...overrides,
  } as unknown as ModelEntry
}

const JEV_MODEL = entry({
  key: JEV_KEY, name: 'qwen3.5 4b nli v2', path: '/models/openjev/qwen3.5-4b-nli-v2', format: 'mlx', jev: OPENJEV,
})
const GGUF_MODEL = entry({})
const LITERT_MODEL = entry({ key: 'gemma-litert', format: 'litertlm', path: 'D:\\models\\gemma.litertlm' } as Partial<ModelEntry>)

type ModelRow = { key: string; compatibleWithActiveEngine: boolean; incompatibleReason: string | null; jev?: JevInfo; vision?: boolean }

function appWithActiveEngine(engineKind: string | null, models: ModelEntry[], registry: Record<string, unknown> = {}) {
  const cfg: Record<string, unknown> = {
    daemon: { lanBind: false, requireApiKey: false, port: 6996, machineId: 'm', machineName: 'test' },
    apiKeys: [],
    links: [],
    telemetry: { level: 'off', machineId: 'm' },
    modelProfiles: {},
    benchResults: {},
    modelDirs: [],
  }
  const d = {
    version: 'test',
    store: { snapshot: () => cfg, read: () => cfg, update: (fn: (c: never) => void) => fn(cfg as never), dir: () => '/tmp/unused' },
    scanner: { list: () => ({ models, scanning: false, lastScanAt: '' }) },
    manager: { status: () => ({ state: 'stopped', err: null, port: 0, pid: 0, model: null }) },
    modelRouter: { loadedModelKeys: () => new Set<string>() },
    db: { lastGenTpsByModel: () => new Map<string, number>() },
    registry: {
      active: () => (engineKind ? { id: 'eng-1', name: engineKind, kind: engineKind, binPath: 'engine' } : undefined),
      ...registry,
    },
    downloads: { provenance: () => [] },
  } as unknown as Deps
  const app = new Hono()
  registerApi(app, d)
  return app
}

async function listModels(engineKind: string | null, models: ModelEntry[]): Promise<ModelRow[]> {
  const res = await appWithActiveEngine(engineKind, models).request('/api/v1/models')
  assert.equal(res.status, 200)
  return ((await res.json()) as { models: ModelRow[] }).models
}

function compatOf(row: ModelRow) {
  return { compatibleWithActiveEngine: row.compatibleWithActiveEngine, incompatibleReason: row.incompatibleReason }
}

test('a Jev model under llama.cpp is listed as needing vLLM, with its jev descriptor', async () => {
  const [row] = await listModels('llama-server', [JEV_MODEL])

  assert.deepEqual(compatOf(row), { compatibleWithActiveEngine: false, incompatibleReason: 'Needs vLLM (Linux or WSL2)' })
  assert.deepEqual(row.jev, OPENJEV)
})

test('a Jev model under vLLM is compatible, with no reason', async () => {
  const [row] = await listModels('vllm', [JEV_MODEL])

  assert.deepEqual(compatOf(row), { compatibleWithActiveEngine: true, incompatibleReason: null })
})

test('a GGUF model under vLLM needs llama.cpp', async () => {
  const [row] = await listModels('vllm', [GGUF_MODEL])

  assert.deepEqual(compatOf(row), { compatibleWithActiveEngine: false, incompatibleReason: 'needs llama.cpp' })
})

// A .litertlm model under another engine was listed as loadable (the overlay asked the engine it would have been sent
// to, the LiteRT-LM one), so the Models screen and every picker showed it while KoboldCpp or llama.cpp was selected.
test('a .litertlm model under KoboldCpp needs LiteRT-LM, though a LiteRT-LM engine is installed', async () => {
  const app = appWithActiveEngine('koboldcpp', [LITERT_MODEL], {
    litertLmEngine: () => ({ id: 'litert-1', name: 'LiteRT-LM', kind: 'litert-lm', binPath: 'engine' }),
    layaEngine: () => undefined,
  })
  const res = await app.request('/api/v1/models')
  const [row] = ((await res.json()) as { models: ModelRow[] }).models

  assert.deepEqual(compatOf(row), { compatibleWithActiveEngine: false, incompatibleReason: 'needs LiteRT-LM' })
})

test('with no active engine every model is compatible, with no reason', async () => {
  const rows = await listModels(null, [JEV_MODEL, GGUF_MODEL])

  assert.deepEqual(rows.map(compatOf), [
    { compatibleWithActiveEngine: true, incompatibleReason: null },
    { compatibleWithActiveEngine: true, incompatibleReason: null },
  ])
})

const VISION_MODEL = entry({ key: 'gemma-vision', vision: true, mmprojPath: '/models/mmproj.gguf' } as Partial<ModelEntry>)

test('while the SDK engine is active a vision model is listed without vision, and the scanned entry keeps it (G-2)', async () => {
  const [row] = await listModels('turbollm-sdk', [VISION_MODEL])

  assert.equal(row.vision, false)
  assert.equal(VISION_MODEL.vision, true)
})

test('under llama.cpp a vision model is listed with vision', async () => {
  const [row] = await listModels('llama-server', [VISION_MODEL])

  assert.equal(row.vision, true)
})

test('GET /models takes the config snapshot and registry lookups once per request, not once per model', async () => {
  // Each snapshot (and each registry lookup, which takes one) is a structuredClone of the whole
  // config; per row, a large library spent hundreds of ms of event loop on every poll.
  const count = async (n: number) => {
    const calls = { snapshot: 0, active: 0, laya: 0 }
    const cfg = { modelProfiles: {}, benchResults: {}, modelDirs: [] }
    const models = Array.from({ length: n }, (_, i) =>
      entry({ key: `m${i}|Q4_K_M|1`, ...(i % 3 === 1 ? { laya: true } : i % 3 === 2 ? { format: 'litertlm' } : {}) } as Partial<ModelEntry>))
    const d = {
      version: 'test',
      store: { snapshot: () => (calls.snapshot++, cfg), read: () => (calls.snapshot++, cfg), dir: () => '/tmp/unused' },
      scanner: { list: () => ({ models, scanning: false, lastScanAt: '' }) },
      manager: { status: () => ({ state: 'stopped', err: null, port: 0, pid: 0, model: null }) },
      modelRouter: { loadedModelKeys: () => new Set<string>() },
      db: { lastGenTpsByModel: () => new Map<string, number>() },
      registry: {
        active: () => (calls.active++, { id: 'eng-1', name: 'llama', kind: 'llama-server', binPath: 'engine' }),
        layaEngine: () => (calls.laya++, undefined),
      },
      downloads: { provenance: () => [] },
    } as unknown as Deps
    const app = new Hono()
    registerApi(app, d)
    const res = await app.request('/api/v1/models')
    assert.equal(res.status, 200)
    assert.equal(((await res.json()) as { models: unknown[] }).models.length, n)
    return calls
  }
  const one = await count(3)
  const many = await count(30)
  assert.deepEqual(many, one)
  assert.ok(one.snapshot <= 1 && one.active <= 1 && one.laya <= 1, JSON.stringify(one))
})

// `GET /api/v1/status` carries a local-only `jev` field so Workspace can
// follow a loaded Jev model. The double mirrors status-fail-reason.test.ts's status double.
function appWithPrimary(primaryKey: string | null) {
  const cfg: Record<string, unknown> = {
    daemon: { lanBind: false, requireApiKey: false, port: 6996, machineId: 'm', machineName: 'test' },
    apiKeys: [],
    links: [],
    telemetry: { level: 'off', machineId: 'm' },
  }
  const library = new Map([JEV_MODEL, GGUF_MODEL].map((m) => [m.key, m]))
  const d = {
    version: 'test',
    store: { snapshot: () => cfg, read: () => cfg, update: (fn: (c: never) => void) => fn(cfg as never), dir: () => '/tmp/unused' },
    manager: {
      status: () => ({ state: primaryKey ? 'running' : 'stopped', err: null, port: 0, pid: 0, model: null }),
      launchCommand: () => undefined,
      currentOpts: () => null,
      parallelSlots: () => 1,
      sessionStats: () => null,
      liveGeneration: () => null,
    },
    modelRouter: {
      aliveSlots: () => (primaryKey ? [{ modelKey: primaryKey, state: 'running', primary: true, lastUsedMs: 1 }] : []),
      poolModelCount: () => 0,
    },
    scanner: { get: (key: string) => library.get(key) },
    registry: { active: () => ({ id: 'eng-1', name: 'vLLM', kind: 'vllm', binPath: 'engine' }) },
    bench: { status: () => ({ state: 'idle' }) },
    downloads: { activeCount: () => 0 },
    provision: { get: () => undefined },
    build: { get: () => undefined },
  } as unknown as Deps
  const app = new Hono()
  registerApi(app, d)
  return app
}

async function statusField(primaryKey: string | null, field: string): Promise<unknown> {
  const res = await appWithPrimary(primaryKey).request('/api/v1/status')
  assert.equal(res.status, 200)
  const body = (await res.json()) as Record<string, unknown>
  assert.ok(field in body, `status must always carry the ${field} field`)
  return body[field]
}

async function statusJev(primaryKey: string | null): Promise<unknown> {
  return statusField(primaryKey, 'jev')
}

test('GET /api/v1/status reports jev:null when no Jev model is alive', async () => {
  assert.equal(await statusJev(null), null)
  assert.equal(await statusJev(GGUF_KEY), null)
})

test('GET /api/v1/status reports the loaded Jev model', async () => {
  assert.deepEqual(await statusJev(JEV_KEY), {
    key: JEV_KEY, name: 'qwen3.5 4b nli v2', labels: OPENJEV.labels, state: 'running', slot: 'primary',
  })
})

// ADR-444: `textClassification` is the one field the UI reads for "which text classification model is alive",
// beside the per-runtime `jev` and `laya` fields, which stay.
test('GET /api/v1/status reports textClassification:null when no text classification model is alive', async () => {
  assert.equal(await statusField(null, 'textClassification'), null)
  assert.equal(await statusField(GGUF_KEY, 'textClassification'), null)
})

test('GET /api/v1/status reports a loaded Jev model as the vLLM text classifier', async () => {
  assert.deepEqual(await statusField(JEV_KEY, 'textClassification'), {
    key: JEV_KEY, name: 'qwen3.5 4b nli v2', runtime: 'vllm', state: 'running', slot: 'primary', labels: OPENJEV.labels,
  })
})

// `GET /api/v1/activity` (ADR-434 (i)(3)) is registered by registerApi itself, synchronously, so it
// can never fall behind the SPA fallback (ADR-421).
test('registerApi registers GET /api/v1/activity', async () => {
  const d = {
    store: { snapshot: () => ({ apiKeys: [] }), read: () => ({ apiKeys: [] }) },
    manager: { status: () => ({ state: 'stopped' }), sessionStats: () => ({ activeRequests: 0 }) },
    db: { getConversation: () => null, getAgentRun: () => null, getRoutine: () => null },
    downloads: { list: () => [] },
    modelRouter: { aliveSlots: () => [], poolModelCount: () => 0 },
    scanner: { get: () => undefined },
    ...chatRegistries(),
  } as unknown as Deps
  const app = new Hono()
  registerApi(app, d)

  const res = await app.request('/api/v1/activity')

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {
    items: [], waiting: [], engineGenerating: false, downloads: [],
    status: { engine: { state: 'stopped' }, model: null, poolModels: 0, jev: null, laya: null, serving: { lan: false, remote: false, linkPeers: 0 } },
  })
})

// ADR-444: Discover's "Text classification" category is `?category=text-classification` on the same search route.
function appWithHfSearch(hf: Record<string, unknown>, registry: Record<string, unknown> = {}) {
  const d = {
    store: { snapshot: () => ({}), read: () => ({}) },
    hf,
    registry: { active: () => ({ kind: 'llama-server' }), ...registry },
    scanner: { list: () => ({ models: [], scanning: false, lastScanAt: '' }) },
  } as unknown as Deps
  const app = new Hono()
  registerApi(app, d)
  return app
}

test('GET /api/v1/hf/search?category=text-classification searches the category, whatever engine is active', async () => {
  const calls: unknown[][] = []
  const row = { repo: 'convaiinnovations/laya', downloads: 0, likes: 3503, updatedAt: '', gated: false, tags: [], textClassification: { runtime: 'laya' } }
  const hf = {
    searchTextClassification: async (...args: unknown[]) => (calls.push(args), [row]),
    searchModels: async () => { throw new Error('the category must not fall back to the engine-adapted search') },
    browseModels: async () => { throw new Error('the category must not fall back to browse') },
  }

  const res = await appWithHfSearch(hf).request('/api/v1/hf/search?q=laya&sort=downloads&category=text-classification')

  assert.equal(res.status, 200)
  assert.deepEqual(calls, [['laya', 'downloads']])
  const body = (await res.json()) as { results: { repo: string; localCount: number; textClassification: unknown }[] }
  assert.deepEqual(body.results.map((r) => [r.repo, r.localCount, r.textClassification]), [
    ['convaiinnovations/laya', 0, { runtime: 'laya' }],
  ])
})

test('GET /api/v1/hf/search browses the category when no query is typed', async () => {
  const calls: unknown[][] = []
  const hf = { searchTextClassification: async (...args: unknown[]) => (calls.push(args), []) }

  const res = await appWithHfSearch(hf).request('/api/v1/hf/search?category=text-classification')

  assert.equal(res.status, 200)
  assert.deepEqual(calls, [['', 'best-match']])
})

// Discover searched the LiteRT-LM repos beside the active engine's whenever a LiteRT-LM engine was installed, since a
// .litertlm model loaded there whatever engine was active. It loads only while LiteRT-LM is selected now, so a bundle
// found under llama.cpp would be one the selected engine cannot load.
test('GET /api/v1/hf/search searches only what the active engine runs, a LiteRT-LM engine installed or not', async () => {
  const calls: unknown[][] = []
  const hf = { searchModels: async (...args: unknown[]) => (calls.push(args), []) }
  const app = appWithHfSearch(hf, { litertLmEngine: () => ({ id: 'litert-1', kind: 'litert-lm' }) })

  const res = await app.request('/api/v1/hf/search?q=gemma')

  assert.equal(res.status, 200)
  assert.deepEqual(calls, [['gemma', { kind: 'llama-server' }, 'best-match']])
})

test('GET /api/v1/hf/search ignores an unknown category and searches as before', async () => {
  const calls: unknown[][] = []
  const hf = { searchModels: async (...args: unknown[]) => (calls.push(args), []) }

  const res = await appWithHfSearch(hf).request('/api/v1/hf/search?q=qwen&category=sentiment')

  assert.equal(res.status, 200)
  assert.deepEqual(calls, [['qwen', { kind: 'llama-server' }, 'best-match']])
})

// The HF repo-detail route overlays each checkpoint row with "is it already downloaded, and
// which local model is it?" (ADR-434 (h)) — beside, never instead of, the existing `files`
// overlay.
function appWithRepoDetail(detail: unknown, provenance: unknown[], models: ModelEntry[]) {
  const d = {
    store: { snapshot: () => ({}), read: () => ({}) },
    hf: { getRepo: async () => detail },
    downloads: { provenance: () => provenance },
    scanner: { list: () => ({ models, scanning: false, lastScanAt: '' }) },
    hashes: { get: () => undefined, ensure: () => {} },
  } as unknown as Deps
  const app = new Hono()
  registerApi(app, d)
  return app
}

/** Fetch a repo detail and return its `files` rows — the provenance-overlay tests
 *  below assert on the annotated `downloaded` flags. */
async function repoDetailFiles(
  detail: { repo: string },
  provenance: unknown[],
  models: ModelEntry[],
): Promise<{ downloaded: boolean }[]> {
  const res = await appWithRepoDetail(detail, provenance, models).request(`/api/v1/hf/models/${detail.repo}`)
  assert.equal(res.status, 200)
  const body = (await res.json()) as { files: { downloaded: boolean }[] }
  return body.files
}

test('GET /api/v1/hf/models/:owner/:name annotates every checkpoint, leaving files untouched', async () => {
  const cp = (dir: string, sha: string) => ({
    dir,
    name: dir,
    sizeBytes: 9,
    jev: { architecture: 'Qwen3_5ForSequenceClassification', verified: true },
    files: [{ name: `${dir}/model.safetensors`, quant: 'mlx', sizeBytes: 9, parts: 1, mmproj: false, safetensors: true, sha256: sha, url: 'u' }],
  })
  const detail = {
    repo: 'AlexWortega/openjev', gated: false, license: 'mit', downloads: 1, likes: 1, card: '',
    files: [], safetensors: true,
    checkpoints: [cp('qwen3.5-4b-nli-v1', 'sha-v1'), cp('qwen3.5-4b-nli-v2', 'sha-v2')],
  }
  const dir = join('D:', 'models', 'openjev', 'qwen3.5-4b-nli-v2')
  const provenance = [{ repo: 'AlexWortega/openjev', filename: 'model.safetensors', sha256: 'sha-v2', dest: join(dir, 'model.safetensors'), at: '' }]
  const models = [entry({ key: 'v2-key', path: dir })]

  const res = await appWithRepoDetail(detail, provenance, models).request('/api/v1/hf/models/AlexWortega/openjev')

  assert.equal(res.status, 200)
  const body = (await res.json()) as { files: unknown[]; verifying: boolean; checkpoints: { dir: string; downloaded: boolean; localKey: string | null; jev: unknown }[] }
  assert.deepEqual(body.checkpoints.map((c) => [c.dir, c.downloaded, c.localKey]), [
    ['qwen3.5-4b-nli-v1', false, null],
    ['qwen3.5-4b-nli-v2', true, 'v2-key'],
  ])
  assert.deepEqual(body.checkpoints[1].jev, { architecture: 'Qwen3_5ForSequenceClassification', verified: true })
  assert.deepEqual(body.files, [])
  assert.equal(body.verifying, false)
})

test('a GGUF repo detail (no checkpoints) comes back exactly as before', async () => {
  const detail = {
    repo: 'bartowski/Qwen3-8B-GGUF', gated: false, license: '', downloads: 0, likes: 0, card: '',
    files: [{ name: 'qwen3-8b-Q4_K_M.gguf', quant: 'Q4_K_M', sizeBytes: 4, parts: 1, mmproj: false, url: 'u' }],
  }

  const res = await appWithRepoDetail(detail, [], []).request('/api/v1/hf/models/bartowski/Qwen3-8B-GGUF')

  const body = (await res.json()) as Record<string, unknown>
  assert.equal('checkpoints' in body, false)
  assert.deepEqual(body.files, [{ ...detail.files[0], downloaded: false, localKey: null }])
})

// The files overlay's provenance fallback: `filename` is always a BASENAME (downloads.ts
// records the destination filename), while a repo that disambiguates same-named bundles
// across subfolders lists them by FULL path (hf.ts litertlmFiles). Rows listed by basename
// keep the legacy unconditional name match; full-path rows match by sha256 or by their
// path being the tail of the recorded dest (dest mirrors the repo's folder layout).
test('provenance fallback: unconditional by name, full-path rows resolve by sha256 or dest path', async () => {
  const bundle = (name: string, sha: string) => ({ name, quant: 'GPU', sizeBytes: 5, parts: 1, mmproj: false, litertlm: true, sha256: sha, url: 'u' })
  const detail = {
    repo: 'litert-community/x-litert-lm', gated: false, license: '', downloads: 0, likes: 0, card: '',
    litertlm: true,
    files: [bundle('gpu/model.litertlm', 'sha-gpu'), bundle('web/model.litertlm', 'sha-web')],
  }
  const repoDir = join('D:', 'models', 'litert-community', 'x-litert-lm')
  const gpuDest = join(repoDir, 'gpu', 'model.litertlm')
  const webDest = join(repoDir, 'web', 'model.litertlm')
  const models = [entry({ key: 'gpu-key', path: gpuDest }), entry({ key: 'web-key', path: webDest })]
  const rec = (over: object) => ({ repo: 'litert-community/x-litert-lm', filename: 'model.litertlm', dest: gpuDest, at: '', ...over })

  // No provenance hash: the dest path tells the two same-named bundles apart — only the
  // one that was actually downloaded is Downloaded, not both by basename.
  let files = await repoDetailFiles(detail, [rec({})], models)
  assert.deepEqual(files.map((f) => f.downloaded), [true, false])

  // Hash known and equal: the exact bundle, and still only that one.
  files = await repoDetailFiles(detail, [rec({ sha256: 'sha-gpu' })], models)
  assert.deepEqual(files.map((f) => f.downloaded), [true, false])

  // The repo re-uploaded the GPU bundle (new LFS oid, same path): the dest path keeps it
  // Downloaded — and the sibling still is not.
  files = await repoDetailFiles(detail, [rec({ sha256: 'sha-old-gpu' })], models)
  assert.deepEqual(files.map((f) => f.downloaded), [true, false])

  // Windows-style separators in the recorded dest resolve the same way.
  const winDest = 'D:\\models\\litert-community\\x-litert-lm\\web\\model.litertlm'
  files = await repoDetailFiles(detail, [rec({ dest: winDest })], [entry({ key: 'web-key', path: winDest })])
  assert.deepEqual(files.map((f) => f.downloaded), [false, true])

  // A flat dest (no subfolder recorded) cannot identify a full-path row by name, so
  // neither row claims it — sha256 stays the only way such a download matches.
  const flat = join(repoDir, 'model.litertlm')
  files = await repoDetailFiles(detail, [rec({ dest: flat })], [entry({ key: 'flat-key', path: flat })])
  assert.deepEqual(files.map((f) => f.downloaded), [false, false])

  // A basename-listed bundle keeps the legacy unconditional name match: a re-upload
  // (new LFS oid, same name) stays Downloaded.
  const flatDest = join(repoDir, 'model.litertlm')
  const flatDetail = { ...detail, files: [bundle('model.litertlm', 'sha-new')] }
  files = await repoDetailFiles(flatDetail, [rec({ filename: 'model.litertlm', sha256: 'sha-old', dest: flatDest })], [entry({ key: 'flat-bundle', path: flatDest })])
  assert.deepEqual(files.map((f) => f.downloaded), [true])

  // Same for a GGUF whose repo re-uploaded it: both hashes known and different, the
  // row stays Downloaded by name, exactly as before this PR.
  const reupload = {
    repo: 'bartowski/Qwen3-8B-GGUF', gated: false, license: '', downloads: 0, likes: 0, card: '',
    files: [{ name: 'qwen3-8b-Q4_K_M.gguf', quant: 'Q4_K_M', sizeBytes: 4, parts: 1, mmproj: false, sha256: 'new', url: 'u' }],
  }
  const reDest = join('D:', 'models', 'bartowski', 'Qwen3-8B-GGUF', 'qwen3-8b-Q4_K_M.gguf')
  files = await repoDetailFiles(
    reupload,
    [{ repo: 'bartowski/Qwen3-8B-GGUF', filename: 'qwen3-8b-Q4_K_M.gguf', sha256: 'old', dest: reDest, at: '' }],
    [entry({ key: 'gguf-key', path: reDest })],
  )
  assert.deepEqual(files.map((f) => f.downloaded), [true])

  // A basename-listed GGUF with no hash on either side keeps matching by name, as before.
  const ggufDetail = {
    repo: 'bartowski/Qwen3-8B-GGUF', gated: false, license: '', downloads: 0, likes: 0, card: '',
    files: [{ name: 'qwen3-8b-Q4_K_M.gguf', quant: 'Q4_K_M', sizeBytes: 4, parts: 1, mmproj: false, url: 'u' }],
  }
  const ggufDest = join('D:', 'models', 'bartowski', 'Qwen3-8B-GGUF', 'qwen3-8b-Q4_K_M.gguf')
  files = await repoDetailFiles(
    ggufDetail,
    [{ repo: 'bartowski/Qwen3-8B-GGUF', filename: 'qwen3-8b-Q4_K_M.gguf', dest: ggufDest, at: '' }],
    [entry({ key: 'gguf-key', path: ggufDest })],
  )
  assert.deepEqual(files.map((f) => f.downloaded), [true])
})

// The bench route checks isBlocked() (a render holding the GPU) first; the reverse-gate hook after it also refuses
// while a render is STARTING (an acquire in flight). That refusal is the same 409, not an unhandled 500.
test('POST /api/v1/bench answers 409 comfyui_busy when the ComfyUI pre-load hook refuses', async () => {
  let started = false
  const d = {
    store: { snapshot: () => ({}), read: () => ({}) },
    comfy: {
      isBlocked: () => false,
      freeComfyUIBeforeLoad: async () => { throw new Error('ComfyUI is rendering — model loading is paused until its queue finishes.') },
    },
    bench: { start: () => { started = true } },
  } as unknown as Deps
  const app = new Hono()
  registerApi(app, d)

  const res = await app.request('/api/v1/bench', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ modelKey: 'm' }),
  })

  assert.equal(res.status, 409)
  assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'comfyui_busy')
  assert.equal(started, false)
})

// Auto-tune stops the primary between its probes, which the activate route read as idle: a switch got through mid-run
// and the rest of the run loaded the model on the newly selected engine with the old one's llama.cpp flags.
test('POST /api/v1/engines/:id/activate refuses a switch while auto-tune runs', async () => {
  let tuning = true
  const engines = [{ id: 'cuda', name: 'llama.cpp CUDA', kind: 'llama-server' }, { id: 'vllm', name: 'vLLM', kind: 'vllm' }]
  let activeId = 'cuda'
  const activated: string[] = []
  const d = {
    manager: { status: () => ({ state: 'stopped', err: null, port: 0, pid: 0, model: null }), clearError: () => {} },
    bench: { isRunning: () => tuning },
    store: { snapshot: () => ({}) },
    registry: {
      active: () => engines.find((e) => e.id === activeId),
      get: (id: string) => engines.find((e) => e.id === id),
      activate: (id: string) => { activated.push(id); activeId = id },
    },
  } as unknown as Deps
  const app = new Hono()
  registerApi(app, d)
  const activate = (id: string) => app.request(`/api/v1/engines/${id}/activate`, { method: 'POST' })

  const refused = await activate('vllm')
  assert.equal(refused.status, 409)
  const body = (await refused.json()) as { error: { code: string; message: string } }
  assert.equal(body.error.code, 'engine_running')
  assert.equal(body.error.message, 'Stop auto-tune before switching the active engine.')
  assert.deepEqual(activated, [])
  // Picking the engine the run tunes changes nothing, so it is not refused.
  assert.equal((await activate('cuda')).status, 200)
  tuning = false
  assert.equal((await activate('vllm')).status, 200)
  assert.deepEqual(activated, ['cuda', 'vllm'])
})

// The gate node (v3+) holds its lock across the release call, and a prompt ComfyUI queues meanwhile waits for that lock
// on ComfyUI's server thread. The route used to answer only once the LLM had reloaded, so every "Run (Instant)"
// auto-queue iteration froze ComfyUI for up to the node's 10 s timeout.
test('POST /api/v1/comfyui/release answers once loads are unblocked, before the model has reloaded', async () => {
  let state = 'running'
  let finishLoad = () => {}
  const loading = new Promise<void>((resolve) => { finishLoad = resolve })
  const starts: unknown[] = []
  const manager = {
    status: () => ({ state, err: null, port: 0, pid: 0, model: null, loadElapsedMs: 0 }),
    currentOpts: () => (state === 'running' || state === 'starting' ? { engine: { id: 'e' }, model: { key: 'llama-8b' } } : null),
    target: () => null,
    stopAndWait: async () => { state = 'stopped' },
    onStateChange: () => () => {},
    start: async (opts: unknown, hooks?: { beforeStart?: () => Promise<void> }) => {
      await hooks?.beforeStart?.()
      starts.push(opts)
      state = 'starting'
      await loading // the model takes a while to load
      state = 'running'
    },
  }
  // The model's engine is the selected one: release() reloads a model only on the selected engine.
  const comfyStore = {
    snapshot: () => ({ comfyui: { enabled: true, gatePath: '/cn', url: '', reverseGate: false, cachePersist: false }, activeEngineId: 'e' }), read: () => ({ comfyui: { enabled: true, gatePath: '/cn', url: '', reverseGate: false, cachePersist: false }, activeEngineId: 'e' }),
    dir: () => '/tmp',
  }
  const comfy = buildQuietGuard(comfyStore as never, manager as never, [{ id: 'e' } as never])
  await comfy.acquire()
  const app = new Hono()
  registerApi(app, { store: { snapshot: () => ({}), read: () => ({}) }, comfy } as unknown as Deps)

  let timer: ReturnType<typeof setTimeout> | undefined
  const res = await Promise.race([
    app.request('/api/v1/comfyui/release', { method: 'POST' }),
    new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 2000) }),
  ])
  clearTimeout(timer)
  finishLoad()

  assert.ok(res, 'answered while the model was still loading')
  assert.equal(res.status, 200)
  assert.equal(comfy.isBlocked(), false, 'loads are unblocked')
  assert.equal(starts.length, 1, 'the reload is under way')
  comfy.stop()
})

// The gate node is installed with TurboLLM's URL baked in, and the ComfyUI process on this machine calls it. The URL was
// built from the request's Host: installed through remote access (Tailscale Serve, a tunnel) that is the proxy's origin,
// so the node posted to 127.0.0.1:80 (or :443); on a single-address bind (`--addr 192.168.1.10:…`, daemon.host) it
// posted to 127.0.0.1, where nothing listens. Each request presents a stored key: install needs one from a caller that
// is not the host, as it is on a single-address bind (same-machine connections to it count as remote) or a LAN peer.
const COMFY_KEY = 'tllm-comfyinstallcomfyinstallcomfyinstall01'
for (const [label, bind, requestUrl, base] of [
  ['through remote access, the port really bound', { bindHost: '127.0.0.1', bindPort: 6996 }, 'https://box.tailnet.ts.net/api/v1/comfyui/install', 'http://127.0.0.1:6996'],
  ['on a single-address bind, that address', { bindHost: '192.168.1.10', bindPort: 7000 }, 'http://192.168.1.10:7000/api/v1/comfyui/install', 'http://192.168.1.10:7000'],
  ['on a wildcard bind, loopback', { bindHost: '0.0.0.0', bindPort: 6996 }, 'http://192.168.1.10:6996/api/v1/comfyui/install', 'http://127.0.0.1:6996'],
  ['on an IPv6 loopback bind, that address', { bindHost: '::1', bindPort: 6996 }, 'http://[::1]:6996/api/v1/comfyui/install', 'http://[::1]:6996'],
  ['with no bind recorded, the configured port', {}, 'http://localhost:5173/api/v1/comfyui/install', 'http://127.0.0.1:6996'],
] as const) {
  test(`POST /api/v1/comfyui/install bakes in the daemon's own address, not the request's Host: ${label}`, async () => {
    const comfyDir = tmpDir('tllm-comfy-install-')
    mkdirSync(join(comfyDir, 'custom_nodes'))
    const cfg = {
      daemon: { port: 6996 },
      comfyui: { gatePath: '' },
      apiKeys: [{ id: 'k1', name: 'mine', hash: hashKey(COMFY_KEY), prefix: COMFY_KEY.slice(0, 12), createdAt: '', lastUsedAt: null }],
    }
    const app = new Hono()
    registerApi(app, {
      store: { snapshot: () => cfg, read: () => cfg, update: (fn: (c: typeof cfg) => void) => fn(cfg) },
      ...bind,
    } as unknown as Deps)

    const res = await app.request(requestUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-TurboLLM-Auth': COMFY_KEY },
      body: JSON.stringify({ path: comfyDir }),
    })

    assert.equal(res.status, 200, await res.clone().text())
    assert.equal(((await res.json()) as { base: string }).base, base)
    const node = readFileSync(join(comfyDir, 'custom_nodes', 'turbollm_gate', '__init__.py'), 'utf8')
    assert.match(node, new RegExp(`^TURBOLLM_URL = ${JSON.stringify(base).replace(/[.[\]]/g, '\\$&')}$`, 'm'))
  })
}

// ADR-462 (plan D-11): each engine row carries the formats it reads, computed by the daemon (compat.ts engineFormats),
// so the web learns that the two SDK rows read different formats without mirroring compat.ts.
test('GET /api/v1/engines gives each row its formats, passes the SDK descriptor through, and keeps customDisabled', async () => {
  const sdkRow = (id: string, name: string, sdkId: string, formats: string[]) => ({
    id, name, kind: 'turbollm-sdk', binPath: '', version: 'in-app', capabilities: { kvTypes: [], flags: [] }, addedAt: '',
    sdkEngine: { id: sdkId, kind: sdkId, formats, backends: ['cpu'] },
  })
  const litert = sdkRow('litert', 'LiteRT-LM', 'litert-lm', ['litertlm'])
  const llama = sdkRow('llama', 'llama.cpp (CPU)', 'llama.cpp-cpu', ['gguf'])
  const server = { id: 'cpu', name: 'llama-server-android', kind: 'llama-server', binPath: '/lib/libllama_server.so', version: 'b1', capabilities: { kvTypes: [], flags: [] }, addedAt: '' }
  const disabled = { name: 'my build', binPath: join(tmpDir('tllm-engines-list-'), 'gone', 'llama-server'), sourceRepo: 'https://github.com/x/y', addedAt: '' }
  const d = {
    store: { snapshot: () => ({}) },
    registry: { list: () => ({ engines: [litert, llama, server], activeEngineId: 'litert' }), customSources: () => [disabled] },
  } as unknown as Deps
  const app = new Hono()
  registerApi(app, d)

  const body = (await (await app.request('/api/v1/engines')).json()) as {
    engines: { id: string; formats: string[]; sdkEngine?: unknown }[]
    activeEngineId: string
    customDisabled: unknown[]
  }

  assert.deepEqual(body.engines.map((e) => [e.id, e.formats]), [['litert', ['litertlm']], ['llama', ['gguf']], ['cpu', ['gguf']]])
  assert.deepEqual(body.engines[0].sdkEngine, litert.sdkEngine)
  assert.equal(body.activeEngineId, 'litert')
  assert.deepEqual(body.customDisabled, [{ ...disabled, binPathExists: false }])
})

// ADR-462 (plan D-12): the repo detail says, per .litertlm bundle, whether this device runs it. It is computed here,
// from the host the daemon runs on (the app hands over its SoC), so the web and onboarding share one rule.
test('GET /api/v1/hf/models/:owner/:name marks which .litertlm bundles run on this device', async (t) => {
  const saved = { lib: process.env.TURBOLLM_ANDROID_NATIVE_LIB_DIR, soc: process.env.TURBOLLM_ANDROID_SOC }
  t.after(() => {
    for (const [name, value] of [['TURBOLLM_ANDROID_NATIVE_LIB_DIR', saved.lib], ['TURBOLLM_ANDROID_SOC', saved.soc]] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  process.env.TURBOLLM_ANDROID_NATIVE_LIB_DIR = '/data/app/com.turbollm/lib/arm64'
  process.env.TURBOLLM_ANDROID_SOC = 'Qualcomm SM8550'
  const bundle = (name: string, target: unknown) => ({ name, quant: '?', sizeBytes: 1, parts: 1, mmproj: false, litertlm: true, url: 'u', target })
  const detail = {
    repo: 'litert-community/Gemma3-1B-IT', gated: false, license: 'gemma', downloads: 1, likes: 1, card: '', litertlm: true,
    files: [
      bundle('Gemma3-1B-IT_int4.litertlm', { kind: 'any' }),
      bundle('Gemma3-1B-IT_q4_ekv1280_sm8550.litertlm', { kind: 'soc', soc: 'SM8550' }),
      bundle('Gemma3-1B-IT_q4_ekv1280_sm8650.litertlm', { kind: 'soc', soc: 'SM8650' }),
      bundle('Gemma3-1B-IT-web.litertlm', { kind: 'web' }),
    ],
  }

  const res = await appWithRepoDetail(detail, [], []).request('/api/v1/hf/models/litert-community/Gemma3-1B-IT')

  assert.equal(res.status, 200)
  const body = (await res.json()) as { files: { name: string; runsHere?: boolean }[] }
  assert.deepEqual(body.files.map((f) => [f.name, f.runsHere]), [
    ['Gemma3-1B-IT_int4.litertlm', true],
    ['Gemma3-1B-IT_q4_ekv1280_sm8550.litertlm', true],
    ['Gemma3-1B-IT_q4_ekv1280_sm8650.litertlm', false],
    ['Gemma3-1B-IT-web.litertlm', false],
  ])
})

test('GET /api/v1/hf/models/:owner/:name adds no runsHere to a GGUF file', async () => {
  const detail = {
    repo: 'unsloth/Qwen3-GGUF', gated: false, license: 'apache-2.0', downloads: 1, likes: 1, card: '',
    files: [{ name: 'Qwen3-Q4_K_M.gguf', quant: 'Q4_K_M', sizeBytes: 1, parts: 1, mmproj: false, url: 'u' }],
  }
  const body = (await (await appWithRepoDetail(detail, [], []).request('/api/v1/hf/models/unsloth/Qwen3-GGUF')).json()) as {
    files: Record<string, unknown>[]
  }
  assert.equal('runsHere' in body.files[0], false)
})
