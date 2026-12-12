// Per-engine model profiles (issue #35). Covers:
//   1. the v2→v3 shape migration (flat { modelKey → profile } → nested
//      { modelKey → { '*' → ProfileEntry } }), driven through ConfigStore.load on a real
//      temp file so it exercises migrate() + normalize() exactly as production does,
//   2. that the migration is idempotent (a second load must NOT re-wrap the already
//      nested value), and preserves other v2 data (engines/benchResults/etc.),
//   3. the getModelProfile / setModelProfile / deleteModelProfile semantics — exact-engine
//      match wins, otherwise fall back to whichever engine's profile for the model was
//      saved most recently (there is no fixed "default engine"; mainline llama.cpp and
//      forks like ik_llama.cpp/TurboQuant are indistinguishable in this codebase),
//   4. the real bug scenario: two engine ids for the same model resolve to independent
//      profiles, and a model with no engine-specific profile falls back to the last-used one.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs, { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import {
  ANY_ENGINE,
  ConfigStore,
  MODEL_PRESET_CAP,
  SCHEMA_VERSION,
  configAccessProblem,
  configuredDaemonPort,
  decodeConfigText,
  defaultConfig,
  deleteModelProfile,
  getModelProfile,
  migrateLegacyDataDir,
  migrateModelKey,
  prunePresets,
  setModelProfile,
  type Config,
  type ModelPreset,
  type ProfileEntry,
} from './config'
import { tmpDir } from '../test-support/tmp'

/** A minimal but LoadProfile-shaped flat profile — the discriminator only needs a
 *  numeric `ctx` at the top level, but we carry a couple more fields to prove the whole
 *  object is preserved intact under '*'. */
function flatProfile(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { ctx: 8192, ngl: 99, tunedBy: 'user', ...over }
}

function tmpConfigPath(): string {
  const dir = tmpDir('tllm-cfg-')
  return join(dir, 'config.json')
}

function cleanup(path: string): void {
  rmSync(join(path, '..'), { recursive: true, force: true })
}

test('v2→v3 migration wraps each flat profile into a single "*" entry', () => {
  const path = tmpConfigPath()
  try {
    // A realistic v2 config on disk: modelProfiles is the OLD flat shape.
    const v2 = {
      ...defaultConfig(),
      version: 2,
      modelProfiles: {
        'llama|q4|100': flatProfile({ ctx: 4096 }),
        'qwen|q8|200': flatProfile({ ctx: 16384 }),
      },
    }
    writeFileSync(path, JSON.stringify(v2))

    const store = ConfigStore.load(path)
    const cfg = store.snapshot()

    assert.equal(cfg.version, SCHEMA_VERSION)
    assert.equal(SCHEMA_VERSION, 4)
    // Each old profile is now a single ProfileEntry under '*', value preserved intact.
    const llamaEntry = cfg.modelProfiles['llama|q4|100'][ANY_ENGINE] as ProfileEntry
    assert.deepEqual(llamaEntry.profile, flatProfile({ ctx: 4096 }))
    assert.equal(typeof llamaEntry.updatedAt, 'string')
    const qwenEntry = cfg.modelProfiles['qwen|q8|200'][ANY_ENGINE] as ProfileEntry
    assert.deepEqual(qwenEntry.profile, flatProfile({ ctx: 16384 }))
  } finally {
    cleanup(path)
  }
})

test('v2→v3 migration is idempotent — a second load does not re-wrap', () => {
  const path = tmpConfigPath()
  try {
    const v2 = {
      ...defaultConfig(),
      version: 2,
      modelProfiles: { 'm|q4|1': flatProfile() },
    }
    writeFileSync(path, JSON.stringify(v2))

    // First load migrates + persists.
    ConfigStore.load(path)
    const afterFirst = JSON.parse(readFileSync(path, 'utf8')) as Config
    const firstEntry = afterFirst.modelProfiles['m|q4|1'][ANY_ENGINE] as ProfileEntry
    assert.deepEqual(firstEntry.profile, flatProfile())

    // Second load must see the already-nested value and leave it alone (no re-wrap into
    // { '*': { profile: { profile: …, updatedAt: … }, updatedAt: … } }), and must not
    // stamp a fresh updatedAt over the one written by the first load.
    const store2 = ConfigStore.load(path)
    const cfg2 = store2.snapshot()
    const secondEntry = cfg2.modelProfiles['m|q4|1'][ANY_ENGINE] as ProfileEntry
    assert.deepEqual(secondEntry.profile, flatProfile())
    assert.equal(secondEntry.updatedAt, firstEntry.updatedAt)
  } finally {
    cleanup(path)
  }
})

test('v2→v3 migration preserves other v2 config data (no data loss on version bump)', () => {
  const path = tmpConfigPath()
  try {
    const engineId = '11111111-1111-1111-1111-111111111111'
    const v2 = {
      ...defaultConfig(),
      version: 2,
      engines: [
        {
          id: engineId,
          name: 'llama.cpp',
          binPath: '/opt/llama-server',
          kind: 'llama-server',
          version: 'b1234',
          capabilities: { kvTypes: ['f16', 'q8_0'], flags: [] },
          addedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      activeEngineId: engineId,
      modelDirs: [process.platform === 'win32' ? 'C:\\models' : '/models'],
      benchResults: { 'm|q4|1': { modelKey: 'm|q4|1', tps: 42, ttftMs: 100, vramMb: 8000, params: { ctx: 4096, ngl: 99, nCpuMoe: 0, parallel: 1, kvTypeK: 'f16', flashAttn: 'auto' }, ts: '2026-01-01T00:00:00.000Z' } },
      modelProfiles: { 'm|q4|1': flatProfile() },
    }
    writeFileSync(path, JSON.stringify(v2))

    const cfg = ConfigStore.load(path).snapshot()
    // Engines / active / dirs / benchResults survived the migrate() rebuild.
    assert.equal(cfg.engines.length, 1)
    assert.equal(cfg.engines[0].id, engineId)
    assert.equal(cfg.activeEngineId, engineId)
    assert.equal(cfg.benchResults['m|q4|1']?.tps, 42)
    // Profile migrated in place.
    const entry = cfg.modelProfiles['m|q4|1'][ANY_ENGINE] as ProfileEntry
    assert.deepEqual(entry.profile, flatProfile())
  } finally {
    cleanup(path)
  }
})

test('speechToText.conversationModel defaults to Automatic and reads as Automatic when absent or not a string', () => {
  assert.equal(defaultConfig().speechToText.conversationModel, '')
  const path = tmpConfigPath()
  try {
    const loadedWith = (conversationModel: unknown) => {
      const speechToText: Record<string, unknown> = { model: 'base', language: 'en', serverPath: '', gpu: true }
      if (conversationModel !== undefined) speechToText.conversationModel = conversationModel
      writeFileSync(path, JSON.stringify({ ...defaultConfig(), version: SCHEMA_VERSION, speechToText }))
      return ConfigStore.load(path).snapshot().speechToText
    }
    assert.equal(loadedWith(undefined).conversationModel, '')
    assert.equal(loadedWith(42).conversationModel, '')
    assert.equal(loadedWith('base.en').conversationModel, 'base.en')
    assert.deepEqual(loadedWith('base.en'), { model: 'base', language: 'en', serverPath: '', gpu: true, conversationModel: 'base.en' })
  } finally {
    cleanup(path)
  }
})

// The engine selection on load. An empty one was filled with the first engine on every load, so a config left with no
// engine selected (the selected one Disabled or Deleted, Registry.remove) came back with one the user never picked. It
// stays empty, a dangling one is cleared, and only a file with no selection on record starts on the first engine.
test('ConfigStore.load keeps an empty engine selection empty and starts a file with none on record on the first engine', () => {
  const path = tmpConfigPath()
  try {
    const engine = (id: string) => ({
      id, name: id, binPath: `/opt/${id}/llama-server`, kind: 'llama-server', version: 'b1', capabilities: { kvTypes: [], flags: [] }, addedAt: '',
    })
    const write = (over: Record<string, unknown>, drop?: string) => {
      const raw: Record<string, unknown> = { ...defaultConfig(), engines: [engine('kobold'), engine('llama')], ...over }
      if (drop) delete raw[drop]
      writeFileSync(path, JSON.stringify(raw))
    }
    const loaded = () => ConfigStore.load(path).snapshot().activeEngineId
    // The current schema (normalize only) and an older one (migrate first).
    for (const version of [SCHEMA_VERSION, 2]) {
      write({ version, activeEngineId: '' })
      assert.equal(loaded(), '', `v${version}: none selected stays so`)
      write({ version, activeEngineId: 'gone' })
      assert.equal(loaded(), '', `v${version}: a selected engine that is gone leaves none selected`)
      write({ version, activeEngineId: 'llama' })
      assert.equal(loaded(), 'llama', `v${version}: a selection is kept`)
      write({ version }, 'activeEngineId')
      assert.equal(loaded(), 'kobold', `v${version}: a file with no selection on record starts on the first engine`)
    }
  } finally {
    cleanup(path)
  }
})

// The restart keeper is the old process, its config as it stood at the restart, and its replacement owns config.json:
// work of the old process still in flight in the keeper (a Turbo Link heartbeat, an install that ends) wrote that stale
// copy over what the user had changed in the replacement since.
test('ConfigStore.stopSaving (the restart keeper): update() changes this copy only and leaves config.json to its new owner', () => {
  const path = tmpConfigPath()
  try {
    const keeper = ConfigStore.load(path)
    const replacement = ConfigStore.load(path)
    keeper.stopSaving()
    replacement.update((c) => { c.daemon.port = 7123 })
    keeper.update((c) => { c.daemon.port = 7999 })
    assert.equal(keeper.snapshot().daemon.port, 7999, 'its own copy changes, as before')
    assert.equal(ConfigStore.load(path).snapshot().daemon.port, 7123, 'the file keeps what its owner saved')
    assert.equal(existsSync(`${path}.${process.pid}.tmp`), false, 'and no tmp file is left behind')
  } finally {
    cleanup(path)
  }
})

test('getModelProfile: exact-engine match wins over any fallback', () => {
  const cfg = defaultConfig()
  const engineA = 'aaaa'
  cfg.modelProfiles = {
    'm|q4|1': {
      [engineA]: { profile: flatProfile({ ctx: 32768 }), updatedAt: '2026-01-01T00:00:00.000Z' },
      [ANY_ENGINE]: { profile: flatProfile({ ctx: 4096 }), updatedAt: '2026-06-01T00:00:00.000Z' },
    },
  }
  // Engine A has its own profile → exact match, even though '*' is the more recent entry.
  assert.equal((getModelProfile(cfg, 'm|q4|1', engineA) as { ctx: number }).ctx, 32768)
  // An engine with no slot → falls back to whichever is most recently updated ('*' here).
  assert.equal((getModelProfile(cfg, 'm|q4|1', 'bbbb') as { ctx: number }).ctx, 4096)
  // Unknown model → undefined.
  assert.equal(getModelProfile(cfg, 'nope|q4|1', engineA), undefined)
})

test('getModelProfile: falls back to whichever engine was saved most recently', () => {
  const cfg = defaultConfig()
  const cuda = 'cuda-engine-id'
  const vulkan = 'vulkan-engine-id'
  cfg.modelProfiles = {
    'm|q4|1': {
      [cuda]: { profile: flatProfile({ ctx: 4096 }), updatedAt: '2026-01-01T00:00:00.000Z' },
      [vulkan]: { profile: flatProfile({ ctx: 16384 }), updatedAt: '2026-06-01T00:00:00.000Z' },
    },
  }
  // A third engine with no slot of its own falls back to vulkan (the more recent save),
  // not cuda, even though cuda appears first in the object.
  const mlx = getModelProfile(cfg, 'm|q4|1', 'mlx-engine-id') as { ctx: number }
  assert.equal(mlx.ctx, 16384)

  // Re-saving cuda AFTER vulkan flips the fallback back to cuda.
  setModelProfile(cfg, 'm|q4|1', cuda, flatProfile({ ctx: 99999 }))
  const mlxAfter = getModelProfile(cfg, 'm|q4|1', 'mlx-engine-id') as { ctx: number }
  assert.equal(mlxAfter.ctx, 99999)
  // cuda's own exact match is unaffected either way.
  assert.equal((getModelProfile(cfg, 'm|q4|1', cuda) as { ctx: number }).ctx, 99999)
  // vulkan's own exact match is untouched by cuda's re-save.
  assert.equal((getModelProfile(cfg, 'm|q4|1', vulkan) as { ctx: number }).ctx, 16384)
})

test('getModelProfile: no entries at all for an unknown engine → undefined', () => {
  const cfg = defaultConfig()
  cfg.modelProfiles = {}
  assert.equal(getModelProfile(cfg, 'm|q4|1', 'aaaa'), undefined)
})

test('setModelProfile writes one engine slot only, leaving other engines untouched', () => {
  const cfg = defaultConfig()
  setModelProfile(cfg, 'm|q4|1', 'aaaa', flatProfile({ ctx: 1024 }))
  setModelProfile(cfg, 'm|q4|1', 'bbbb', flatProfile({ ctx: 2048 }))
  // Two independent slots under the same model.
  assert.equal((cfg.modelProfiles['m|q4|1'].aaaa.profile as { ctx: number }).ctx, 1024)
  assert.equal((cfg.modelProfiles['m|q4|1'].bbbb.profile as { ctx: number }).ctx, 2048)
  // Each write is stamped with a timestamp for the fallback comparison.
  assert.equal(typeof cfg.modelProfiles['m|q4|1'].aaaa.updatedAt, 'string')
  // Overwriting one slot leaves the other alone.
  setModelProfile(cfg, 'm|q4|1', 'aaaa', flatProfile({ ctx: 4096 }))
  assert.equal((cfg.modelProfiles['m|q4|1'].aaaa.profile as { ctx: number }).ctx, 4096)
  assert.equal((cfg.modelProfiles['m|q4|1'].bbbb.profile as { ctx: number }).ctx, 2048)
})

test('deleteModelProfile removes only the target slot, pruning the model when empty', () => {
  const cfg = defaultConfig()
  setModelProfile(cfg, 'm|q4|1', 'aaaa', flatProfile())
  setModelProfile(cfg, 'm|q4|1', 'bbbb', flatProfile())

  deleteModelProfile(cfg, 'm|q4|1', 'aaaa')
  assert.equal(cfg.modelProfiles['m|q4|1'].aaaa, undefined)
  assert.equal(cfg.modelProfiles['m|q4|1'].bbbb !== undefined, true) // sibling survives

  // Removing the last slot prunes the whole model entry (keeps hasProfile checks honest).
  deleteModelProfile(cfg, 'm|q4|1', 'bbbb')
  assert.equal(cfg.modelProfiles['m|q4|1'], undefined)

  // Deleting from an unknown model is a no-op (no throw).
  assert.doesNotThrow(() => deleteModelProfile(cfg, 'gone|q4|1', 'aaaa'))
})

test('profile helpers never reach Object or Object.prototype through a key like constructor or __proto__', () => {
  // A probe stands in for a built-in such as Object.entries, which
  // `delete cfg.modelProfiles["constructor"][engine]` used to remove process-wide.
  const probe = '__tllmProfileProbe'
  const objects = [Object, Object.prototype] as unknown as Array<Record<string, unknown>>
  for (const o of objects) Object.defineProperty(o, probe, { value: 1, configurable: true, writable: true })
  try {
    const cfg = defaultConfig()
    deleteModelProfile(cfg, 'constructor', probe)
    deleteModelProfile(cfg, '__proto__', probe)
    for (const o of objects) assert.equal(o[probe], 1)
    assert.equal(getModelProfile(cfg, 'constructor', probe), undefined)
    assert.throws(() => setModelProfile(cfg, '__proto__', 'aaaa', flatProfile()))
    assert.throws(() => setModelProfile(cfg, 'm|q4|1', '__proto__', flatProfile()))
    // An inherited name that is not reserved becomes an ordinary own entry.
    setModelProfile(cfg, 'toString', 'aaaa', flatProfile({ ctx: 1024 }))
    assert.equal(Object.hasOwn(cfg.modelProfiles, 'toString'), true)
    assert.equal((getModelProfile(cfg, 'toString', 'aaaa') as { ctx: number }).ctx, 1024)
  } finally {
    for (const o of objects) delete o[probe]
  }
})

test('bug #35 scenario: two engines for one model keep independent profiles; unknown falls back to the last-used one', () => {
  // Start from a migrated model: a single legacy profile lives under '*'.
  const cfg = defaultConfig()
  cfg.modelProfiles = {
    'm|q4|1': { [ANY_ENGINE]: { profile: flatProfile({ ctx: 8192 }), updatedAt: '2026-01-01T00:00:00.000Z' } },
  }

  const cuda = 'cuda-engine-id'
  const vulkan = 'vulkan-engine-id'

  // Before any per-engine save, BOTH engines resolve the shared legacy profile.
  assert.equal((getModelProfile(cfg, 'm|q4|1', cuda) as { ctx: number }).ctx, 8192)
  assert.equal((getModelProfile(cfg, 'm|q4|1', vulkan) as { ctx: number }).ctx, 8192)

  // Tune the model differently on each engine (vulkan second, so it's the most recent).
  setModelProfile(cfg, 'm|q4|1', cuda, flatProfile({ ctx: 65536 }))
  setModelProfile(cfg, 'm|q4|1', vulkan, flatProfile({ ctx: 16384 }))

  // Now each engine resolves its OWN profile — no cross-contamination (the original bug).
  assert.equal((getModelProfile(cfg, 'm|q4|1', cuda) as { ctx: number }).ctx, 65536)
  assert.equal((getModelProfile(cfg, 'm|q4|1', vulkan) as { ctx: number }).ctx, 16384)
  // A third, untuned engine falls back to whichever was saved most recently (vulkan).
  assert.equal((getModelProfile(cfg, 'm|q4|1', 'mlx-engine-id') as { ctx: number }).ctx, 16384)
})

test('preset seeding: a model with saved profiles but no presets gets one preset per engine slot', () => {
  const path = tmpConfigPath()
  try {
    const engineA = 'aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa'
    const engineB = 'bbbb-bbbb-bbbb-bbbb-bbbb-bbbb-bbbb-bbbb'
    const profiles = {
      'm|q4|1': {
        [engineA]: { profile: flatProfile({ ctx: 4096 }), updatedAt: '2026-01-01T00:00:00.000Z' },
        [engineB]: { profile: flatProfile({ ctx: 16384 }), updatedAt: '2026-02-01T00:00:00.000Z' },
      },
      's|q4|1': {
        [ANY_ENGINE]: { profile: flatProfile({ ctx: 8192 }), updatedAt: '2026-03-01T00:00:00.000Z' },
      },
    }
    const v4 = {
      ...defaultConfig(),
      engines: [
        {
          id: engineA,
          name: 'llama.cpp',
          binPath: '/opt/llama-server',
          kind: 'llama-server',
          version: 'b1234',
          capabilities: { kvTypes: ['f16', 'q8_0'], flags: [] },
          addedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: engineB,
          name: 'ik_llama.cpp (TurboQuant)',
          binPath: '/opt/ik-llama-server',
          kind: 'llama-server',
          version: 'b5678',
          capabilities: { kvTypes: ['f16'], flags: [] },
          addedAt: '2026-01-02T00:00:00.000Z',
        },
      ],
      modelProfiles: profiles,
    }
    writeFileSync(path, JSON.stringify(v4))

    // First load seeds one preset per engine slot, named from the engine VERBATIM.
    const store = ConfigStore.load(path)
    const cfg = store.snapshot()
    const seededM = cfg.modelPresets['m|q4|1'] ?? []
    assert.equal(seededM.length, 2)
    assert.deepEqual(
      seededM.map((p) => p.name),
      ['Saved (llama.cpp)', 'Saved (ik_llama.cpp (TurboQuant))'],
    )
    assert.deepEqual(
      seededM.map((p) => p.engineId),
      [engineA, engineB],
    )
    assert.equal(seededM.every((p) => p.origin === 'manual'), true)
    assert.deepEqual(seededM[0].profile, flatProfile({ ctx: 4096 }))
    assert.equal(seededM[0].updatedAt, '2026-01-01T00:00:00.000Z')
    assert.deepEqual(seededM[1].profile, flatProfile({ ctx: 16384 }))
    assert.equal(seededM[1].updatedAt, '2026-02-01T00:00:00.000Z')
    // A single ANY_ENGINE slot seeds as 'Saved' with engineId '' (any engine).
    const seededS = cfg.modelPresets['s|q4|1'] ?? []
    assert.equal(seededS.length, 1)
    assert.equal(seededS[0].name, 'Saved')
    assert.equal(seededS[0].engineId, '')
    assert.deepEqual(seededS[0].profile, flatProfile({ ctx: 8192 }))

    // Second load: a present array means "already seeded" — no duplicates, ids stable.
    const cfg2 = ConfigStore.load(path).snapshot()
    assert.equal((cfg2.modelPresets['m|q4|1'] ?? []).length, 2)
    assert.equal((cfg2.modelPresets['s|q4|1'] ?? []).length, 1)
    assert.deepEqual(
      (cfg2.modelPresets['m|q4|1'] ?? []).map((p) => p.id),
      seededM.map((p) => p.id),
    )
    // modelProfiles is only READ by the seeding: still present, untouched.
    assert.deepEqual(cfg2.modelProfiles, profiles)
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).modelProfiles, profiles)
  } finally {
    cleanup(path)
  }
})

test('preset seeding: slots whose engine is UNINSTALLED are named by save date, not "Saved (2)"', () => {
  // The real-world shape on a machine that churns through engine builds: a model carries
  // several profile slots whose engines have since been removed. Naming them all plain
  // "Saved" and disambiguating with (2)/(3) leaves the dropdown unusable — you cannot tell
  // which is which. Each falls back to its own save date instead.
  const path = tmpConfigPath()
  try {
    const live = 'live-engine-id'
    const gone1 = 'uninstalled-engine-1'
    const gone2 = 'uninstalled-engine-2'
    const v4 = {
      ...defaultConfig(),
      engines: [
        {
          id: live,
          name: 'Prism',
          binPath: '/opt/prism-server',
          kind: 'llama-server',
          version: 'b1',
          capabilities: { kvTypes: ['f16'], flags: [] },
          addedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      modelProfiles: {
        'g|q4|1': {
          [ANY_ENGINE]: { profile: flatProfile({ ctx: 1024 }), updatedAt: '2026-05-01T00:00:00.000Z' },
          [live]: { profile: flatProfile({ ctx: 2048 }), updatedAt: '2026-06-01T00:00:00.000Z' },
          [gone1]: { profile: flatProfile({ ctx: 4096 }), updatedAt: '2026-07-01T00:00:00.000Z' },
          [gone2]: { profile: flatProfile({ ctx: 8192 }), updatedAt: '2026-08-01T00:00:00.000Z' },
        },
      },
    }
    writeFileSync(path, JSON.stringify(v4))

    const seeded = ConfigStore.load(path).snapshot().modelPresets['g|q4|1'] ?? []
    assert.deepEqual(seeded.map((p) => p.name), [
      'Saved (2026-05-01)',   // ANY_ENGINE slot → its own date
      'Saved (Prism)',        // engine still installed → its verbatim build label
      'Saved (2026-07-01)',   // engine uninstalled → date, NOT "Saved (2)"
      'Saved (2026-08-01)',
    ])
    // Every name is distinct — that is the whole point.
    assert.equal(new Set(seeded.map((p) => p.name)).size, seeded.length)
    // The ANY_ENGINE slot still normalizes its engineId to '' (matches any engine on read).
    assert.equal(seeded[0].engineId, '')
    assert.equal(seeded[1].engineId, live)
  } finally {
    cleanup(path)
  }
})

test('preset seeding: two slots saved the SAME day still disambiguate with a numeric suffix', () => {
  const path = tmpConfigPath()
  try {
    const v4 = {
      ...defaultConfig(),
      engines: [],
      modelProfiles: {
        'h|q4|1': {
          'gone-a': { profile: flatProfile({ ctx: 1024 }), updatedAt: '2026-08-01T09:00:00.000Z' },
          'gone-b': { profile: flatProfile({ ctx: 2048 }), updatedAt: '2026-08-01T18:00:00.000Z' },
        },
      },
    }
    writeFileSync(path, JSON.stringify(v4))
    const seeded = ConfigStore.load(path).snapshot().modelPresets['h|q4|1'] ?? []
    assert.deepEqual(seeded.map((p) => p.name), ['Saved (2026-08-01)', 'Saved (2026-08-01) (2)'])
  } finally {
    cleanup(path)
  }
})

test('getModelProfile: a pinned preset wins for its engine, falls through for others', () => {
  const cfg = defaultConfig()
  const engineA = 'aaaa'
  const engineB = 'bbbb'
  cfg.modelProfiles = {
    'm|q4|1': {
      [engineA]: { profile: flatProfile({ ctx: 4096 }), updatedAt: '2026-01-01T00:00:00.000Z' },
      [engineB]: { profile: flatProfile({ ctx: 16384 }), updatedAt: '2026-02-01T00:00:00.000Z' },
    },
  }
  cfg.modelPresets = {
    'm|q4|1': [
      {
        id: 'p-1',
        name: 'Fast 4k',
        engineId: engineA,
        profile: flatProfile({ ctx: 4096, marker: 'preset' }),
        updatedAt: '2026-03-01T00:00:00.000Z',
        origin: 'manual',
      },
    ],
  }
  cfg.lastPresetId = { 'm|q4|1': 'p-1' }

  // Engine A: the pinned preset's profile wins over engine A's own saved slot.
  assert.deepEqual(getModelProfile(cfg, 'm|q4|1', engineA), flatProfile({ ctx: 4096, marker: 'preset' }))
  // Engine B: the pin does NOT shadow another engine's profile — engine B's own slot wins.
  assert.equal((getModelProfile(cfg, 'm|q4|1', engineB) as { ctx: number }).ctx, 16384)
  // An engine with no slot of its own: still the per-engine fallback (engine B, most recent),
  // not the pinned preset.
  assert.equal((getModelProfile(cfg, 'm|q4|1', 'cccc') as { ctx: number }).ctx, 16384)
})

test('getModelProfile: a preset with engineId "" (any engine) wins for every engine', () => {
  const cfg = defaultConfig()
  cfg.modelProfiles = {
    'm|q4|1': {
      aaaa: { profile: flatProfile({ ctx: 4096 }), updatedAt: '2026-01-01T00:00:00.000Z' },
      bbbb: { profile: flatProfile({ ctx: 16384 }), updatedAt: '2026-02-01T00:00:00.000Z' },
    },
  }
  cfg.modelPresets = {
    'm|q4|1': [
      {
        id: 'p-any',
        name: 'Any engine',
        engineId: '',
        profile: flatProfile({ marker: 'preset-any' }),
        updatedAt: '2026-03-01T00:00:00.000Z',
        origin: 'manual',
      },
    ],
  }
  cfg.lastPresetId = { 'm|q4|1': 'p-any' }

  for (const engineId of ['aaaa', 'bbbb', 'cccc']) {
    assert.deepEqual(getModelProfile(cfg, 'm|q4|1', engineId), flatProfile({ marker: 'preset-any' }))
  }
})

test('getModelProfile: a dangling pin (preset deleted) falls through to the pre-feature value', () => {
  const cfg = defaultConfig()
  const engineA = 'aaaa'
  cfg.modelProfiles = {
    'm|q4|1': {
      [engineA]: { profile: flatProfile({ ctx: 4096 }), updatedAt: '2026-01-01T00:00:00.000Z' },
    },
  }
  // Pin points at a preset that no longer exists (e.g. deleted via the API).
  cfg.lastPresetId = { 'm|q4|1': 'gone' }
  cfg.modelPresets = { 'm|q4|1': [] }
  // AND a pin with no lastPresetId entry at all — both must behave exactly as pre-feature.
  assert.equal((getModelProfile(cfg, 'm|q4|1', engineA) as { ctx: number }).ctx, 4096)
  delete cfg.lastPresetId['m|q4|1']
  assert.equal((getModelProfile(cfg, 'm|q4|1', engineA) as { ctx: number }).ctx, 4096)
  assert.equal(getModelProfile(cfg, 'nope|q4|1', engineA), undefined)
})

// prunePresets tests: in-memory Configs only — no auto-tune involved.
function mkPreset(id: string, over: Partial<ModelPreset> = {}): ModelPreset {
  return {
    id,
    name: id,
    engineId: '',
    profile: { ctx: 4096 },
    updatedAt: '2026-01-01T00:00:00.000Z',
    origin: 'autotune',
    ...over,
  }
}

test('prunePresets: 11 autotune + 2 manual, one manual pinned → oldest autotune pruned, manuals + pinned survive', () => {
  const cfg = defaultConfig()
  const presets = [
    mkPreset('at-0', { origin: 'autotune', updatedAt: '2026-01-01T00:00:00.000Z' }),
    mkPreset('at-1', { origin: 'autotune', updatedAt: '2026-01-02T00:00:00.000Z' }),
    mkPreset('at-2', { origin: 'autotune', updatedAt: '2026-01-03T00:00:00.000Z' }),
    mkPreset('at-3', { origin: 'autotune', updatedAt: '2026-01-04T00:00:00.000Z' }),
    mkPreset('at-4', { origin: 'autotune', updatedAt: '2026-01-05T00:00:00.000Z' }),
    mkPreset('at-5', { origin: 'autotune', updatedAt: '2026-01-06T00:00:00.000Z' }),
    mkPreset('at-6', { origin: 'autotune', updatedAt: '2026-01-07T00:00:00.000Z' }),
    mkPreset('at-7', { origin: 'autotune', updatedAt: '2026-01-08T00:00:00.000Z' }),
    mkPreset('at-8', { origin: 'autotune', updatedAt: '2026-01-09T00:00:00.000Z' }),
    mkPreset('at-9', { origin: 'autotune', updatedAt: '2026-01-10T00:00:00.000Z' }),
    mkPreset('at-10', { origin: 'autotune', updatedAt: '2026-01-11T00:00:00.000Z' }),
    mkPreset('mn-0', { origin: 'manual', updatedAt: '2026-01-01T12:00:00.000Z' }),
    mkPreset('mn-1', { origin: 'manual', updatedAt: '2026-01-12T00:00:00.000Z' }),
  ]
  cfg.modelPresets = { 'm|q4|1': presets }
  cfg.lastPresetId = { 'm|q4|1': 'mn-0' }

  prunePresets(cfg, 'm|q4|1')
  const ids = (cfg.modelPresets['m|q4|1'] ?? []).map((p) => p.id)
  assert.equal(ids.includes('at-0'), false) // the oldest autotune is pruned
  assert.equal(ids.length, 12)
  assert.equal(ids.includes('mn-0'), true) // both manuals survive
  assert.equal(ids.includes('mn-1'), true)
  assert.equal(ids.includes('at-10'), true) // newest autotune survives
})

test('prunePresets: a pinned autotune older than the cutoff still survives', () => {
  const cfg = defaultConfig()
  const presets = Array.from({ length: 12 }, (_, i) =>
    mkPreset(`at-${i}`, { origin: 'autotune', updatedAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` }),
  )
  cfg.modelPresets = { 'm|q4|1': presets }
  cfg.lastPresetId = { 'm|q4|1': 'at-0' } // the OLDEST autotune is pinned

  prunePresets(cfg, 'm|q4|1')
  const ids = (cfg.modelPresets['m|q4|1'] ?? []).map((p) => p.id)
  assert.equal(ids.includes('at-0'), true) // pinned beats the retention cutoff
  assert.equal(ids.includes('at-1'), false) // the next-oldest unpinned autotune is pruned instead
  assert.equal(ids.length, 11)
})

test('prunePresets: at the per-model cap, the oldest NON-PINNED preset of ANY origin is pruned', () => {
  const cfg = defaultConfig()
  const manual = (i: number, updatedAt: string): ModelPreset => mkPreset(`mn-${i}`, { origin: 'manual', updatedAt })
  const at = (i: number, updatedAt: string): ModelPreset => mkPreset(`at-${i}`, { origin: 'autotune', updatedAt })
  const presets: ModelPreset[] = [
    manual(0, '2026-01-01T00:00:00.000Z'), // oldest overall — a manual
    at(0, '2026-01-02T00:00:00.000Z'),
  ]
  for (let i = 1; i < 50; i += 1) presets.push(manual(i, `2026-01-01T00:${String(i).padStart(2, '0')}:00.000Z`))
  assert.equal(presets.length, MODEL_PRESET_CAP + 1)
  cfg.modelPresets = { 'm|q4|1': presets }
  cfg.lastPresetId = { 'm|q4|1': 'mn-49' } // pin the newest

  prunePresets(cfg, 'm|q4|1')
  const ids = (cfg.modelPresets['m|q4|1'] ?? []).map((p) => p.id)
  assert.equal(ids.length, MODEL_PRESET_CAP)
  assert.equal(ids.includes('mn-0'), false) // the cap prunes a manual — rule 2 yields to the cap
  assert.equal(ids.includes('mn-49'), true) // the pinned one survives
  assert.equal(ids.includes('at-0'), true)
})

test('prunePresets: nothing prunable at the cap → the last element is dropped, the pin is cleared, no throw', () => {
  const cfg = defaultConfig()
  // A hand-built config where every preset shares the pinned id: rule 4 has no non-pinned
  // candidate to prune, so the mint is undone instead of breaking the pin.
  const presets = Array.from({ length: MODEL_PRESET_CAP + 1 }, (_, i) =>
    mkPreset('dup', { updatedAt: `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`, origin: 'manual' }),
  )
  cfg.modelPresets = { 'm|q4|1': presets }
  cfg.lastPresetId = { 'm|q4|1': 'dup' }

  assert.doesNotThrow(() => prunePresets(cfg, 'm|q4|1'))
  assert.equal((cfg.modelPresets['m|q4|1'] ?? []).length, MODEL_PRESET_CAP)
  assert.equal(cfg.lastPresetId['m|q4|1'], undefined) // the pin was undone with the mint
})

test('prunePresets: an already-compliant array is left unchanged', () => {
  const cfg = defaultConfig()
  const presets = [
    mkPreset('at-0', { origin: 'autotune', updatedAt: '2026-01-01T00:00:00.000Z' }),
    mkPreset('at-1', { origin: 'autotune', updatedAt: '2026-01-02T00:00:00.000Z' }),
    mkPreset('mn-0', { origin: 'manual', updatedAt: '2026-01-03T00:00:00.000Z' }),
  ]
  cfg.modelPresets = { 'm|q4|1': presets }
  cfg.lastPresetId = { 'm|q4|1': 'mn-0' }

  prunePresets(cfg, 'm|q4|1')
  assert.equal(cfg.modelPresets['m|q4|1'], presets) // same reference — not even re-assigned
})

test('preset seeding: a present-but-empty presets array is NOT re-seeded', () => {
  const path = tmpConfigPath()
  try {
    const v4 = {
      ...defaultConfig(),
      modelProfiles: {
        'x|q4|1': { [ANY_ENGINE]: { profile: flatProfile(), updatedAt: '2026-01-01T00:00:00.000Z' } },
      },
      modelPresets: { 'x|q4|1': [] },
    }
    writeFileSync(path, JSON.stringify(v4))

    const cfg = ConfigStore.load(path).snapshot()
    assert.deepEqual(cfg.modelPresets['x|q4|1'], [])
    // And it stays empty on a second load too.
    assert.deepEqual(ConfigStore.load(path).snapshot().modelPresets['x|q4|1'], [])
  } finally {
    cleanup(path)
  }
})

// ---- migrateModelKey (2026-08-16) -----------------------------------------------------------
// The scanner's `key` embeds its derived quant label (`name|quant|sizeBytes`), so correcting how
// that label is derived (filename beats a misleading `general.file_type`, e.g. unsloth's dynamic
// quants reporting Q4_K_S/Q4_K_M for a 2-bit file) changes the key for every model it affects.
// Everything a user already saved under the old key — a tuned profile, a named preset, a pin, a
// measured bench result — must move with it, not vanish.

test('migrateModelKey moves every section keyed on the old model key', () => {
  const cfg = defaultConfig()
  const oldKey = 'qwen3.8-27b|Q4_K_S|10319907904'
  const newKey = 'qwen3.8-27b|IQ2_M|10319907904'
  setModelProfile(cfg, oldKey, 'engine-a', flatProfile({ ctx: 200000 }))
  const preset: ModelPreset = {
    id: 'p1', name: 'Saved', engineId: 'engine-a', profile: flatProfile(),
    updatedAt: '2026-08-15T00:00:00.000Z', origin: 'manual',
  }
  cfg.modelPresets[oldKey] = [preset]
  cfg.lastPresetId[oldKey] = 'p1'
  cfg.benchResults[oldKey] = { modelKey: oldKey, tps: 41.65, ttftMs: 18797, vramMb: 15328, params: { ctx: 8192, ngl: 99, nCpuMoe: 0, parallel: 1, kvTypeK: 'q8_0', flashAttn: 'on' }, ts: '2026-08-15T09:51:16.751Z' }
  cfg.lastLoaded = { modelKey: oldKey, engineId: 'engine-a' }

  const moved = migrateModelKey(cfg, oldKey, newKey)
  assert.equal(moved, true)

  // Old key is gone everywhere.
  assert.equal(cfg.modelProfiles[oldKey], undefined)
  assert.equal(cfg.modelPresets[oldKey], undefined)
  assert.equal(cfg.lastPresetId[oldKey], undefined)
  assert.equal(cfg.benchResults[oldKey], undefined)

  // New key carries everything, unchanged in content.
  assert.equal((cfg.modelProfiles[newKey]['engine-a'].profile as { ctx: number }).ctx, 200000)
  assert.equal(cfg.modelPresets[newKey][0].id, 'p1')
  assert.equal(cfg.lastPresetId[newKey], 'p1')
  assert.equal(cfg.benchResults[newKey].tps, 41.65)
  // The bench result's own embedded modelKey field is re-stamped too, not left pointing at a
  // key that no longer exists anywhere else in the config.
  assert.equal(cfg.benchResults[newKey].modelKey, newKey)
  assert.equal(cfg.lastLoaded.modelKey, newKey)
})

test('migrateModelKey is a no-op — and reports false — when nothing was ever saved under the old key', () => {
  const cfg = defaultConfig()
  const moved = migrateModelKey(cfg, 'never-saved|Q4_K_S|123', 'never-saved|IQ2_M|123')
  assert.equal(moved, false)
  assert.deepEqual(cfg, defaultConfig())
})

test('migrateModelKey never clobbers data that already exists under the new key', () => {
  const cfg = defaultConfig()
  const oldKey = 'm|Q4_K_S|1'
  const newKey = 'm|IQ2_M|1'
  setModelProfile(cfg, oldKey, 'e', flatProfile({ ctx: 111 }))
  setModelProfile(cfg, newKey, 'e', flatProfile({ ctx: 222 })) // already-correct data, hypothetically
  cfg.benchResults[oldKey] = { modelKey: oldKey, tps: 1, ttftMs: 1, vramMb: 1, params: { ctx: 8192, ngl: 99, nCpuMoe: 0, parallel: 1, kvTypeK: 'q8_0', flashAttn: 'on' }, ts: 't' }
  cfg.benchResults[newKey] = { modelKey: newKey, tps: 999, ttftMs: 1, vramMb: 1, params: { ctx: 8192, ngl: 99, nCpuMoe: 0, parallel: 1, kvTypeK: 'q8_0', flashAttn: 'on' }, ts: 't2' }

  migrateModelKey(cfg, oldKey, newKey)

  // newKey's pre-existing data survives untouched...
  assert.equal((cfg.modelProfiles[newKey].e.profile as { ctx: number }).ctx, 222)
  assert.equal(cfg.benchResults[newKey].tps, 999)
  // ...and oldKey's now-orphaned data is simply left in place rather than overwriting it.
  assert.equal((cfg.modelProfiles[oldKey].e.profile as { ctx: number }).ctx, 111)
})

test('migrateModelKey: renaming to the same key is a no-op', () => {
  const cfg = defaultConfig()
  setModelProfile(cfg, 'm|q4|1', 'e', flatProfile())
  const moved = migrateModelKey(cfg, 'm|q4|1', 'm|q4|1')
  assert.equal(moved, false)
})

// A UTF-8 BOM (Windows editors, PowerShell 5.1 `Set-Content -Encoding UTF8`) made JSON.parse
// throw, and load() then treated a valid hand-edited config as corrupt and reset it to defaults
// — API keys, engines and model dirs gone.
test('ConfigStore.load: a UTF-8 BOM before the JSON is ignored, not treated as a corrupt file', () => {
  const path = tmpConfigPath()
  try {
    const cfg = { ...defaultConfig(), modelDirs: ['/models/bom-test'] }
    writeFileSync(path, '\uFEFF' + JSON.stringify(cfg))

    const store = ConfigStore.load(path)

    assert.equal(store.brokenBackup(), '', 'no .broken-* backup may be written')
    assert.deepEqual(store.snapshot().modelDirs, ['/models/bom-test'])
  } finally {
    cleanup(path)
  }
})

// PowerShell 5.1's `>` and `Out-File` write UTF-16LE with a BOM. Read as UTF-8 that is not JSON,
// so load() reset the whole config to defaults and kept a backup decoded as UTF-8, mangling any
// non-ASCII text in it.
test('ConfigStore.load: a UTF-16 (LE or BE) config with a BOM is read, not reset to defaults', () => {
  for (const [label, encode] of [
    ['UTF-16LE', (t: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(t, 'utf16le')])],
    ['UTF-16BE', (t: string) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(t, 'utf16le').swap16()])],
  ] as const) {
    const path = tmpConfigPath()
    try {
      const cfg = defaultConfig()
      cfg.daemon.port = 7123
      cfg.modelDirs = ['C:\\Modèles\\日本']
      writeFileSync(path, encode(JSON.stringify(cfg)))

      const store = ConfigStore.load(path)

      assert.equal(store.brokenBackup(), '', `${label}: no .broken-* backup may be written`)
      assert.equal(store.snapshot().daemon.port, 7123, label)
      assert.deepEqual(store.snapshot().modelDirs, ['C:\\Modèles\\日本'], label)
    } finally {
      cleanup(path)
    }
  }
})

test('ConfigStore.load: the .broken-* backup of an unreadable config is its exact bytes', () => {
  const path = tmpConfigPath()
  try {
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('{"modelDirs": ["Modèles"', 'utf16le')])
    writeFileSync(path, bytes)

    const store = ConfigStore.load(path)

    assert.ok(store.brokenBackup(), 'a truncated file is still reset')
    assert.deepEqual(readFileSync(store.brokenBackup()), bytes)
  } finally {
    cleanup(path)
  }
})

// What `turbollm launch` and `turbollm mcp-server` dial when no pidfile names a running daemon.
test('configuredDaemonPort: reads the port through a UTF-8 or UTF-16 BOM; shipped default otherwise', () => {
  const path = tmpConfigPath()
  try {
    const json = JSON.stringify({ daemon: { port: 7123 } })
    writeFileSync(path, '\uFEFF' + json)
    assert.equal(configuredDaemonPort(path), 7123, 'UTF-8 BOM')
    writeFileSync(path, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(json, 'utf16le')]))
    assert.equal(configuredDaemonPort(path), 7123, 'UTF-16LE BOM')
    writeFileSync(path, json)
    assert.equal(configuredDaemonPort(path), 7123)
    writeFileSync(path, '{ not json')
    assert.equal(configuredDaemonPort(path), defaultConfig().daemon.port)
    assert.equal(configuredDaemonPort(join(path, '..', 'absent.json')), defaultConfig().daemon.port)
  } finally {
    cleanup(path)
  }
})

// migrateLegacyDataDir moves the pre-0.x platform config dir to ~/.turbollm and repoints engine
// binPaths that named the old dir. It read config.json as UTF-8, so a UTF-16 file (PowerShell
// 5.1's `>`, which load() reads) failed JSON.parse there and every managed build was left
// pointing into the folder that had just been moved away.
test('migrateLegacyDataDir: repoints engine binPaths in a UTF-16 (LE or BE) config too', (t) => {
  const envKeys = ['HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME'] as const
  const saved = envKeys.map((k) => [k, process.env[k]] as const)
  t.after(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })
  for (const [label, encode] of [
    ['UTF-16LE', (s: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')])],
    ['UTF-16BE', (s: string) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(s, 'utf16le').swap16()])],
  ] as const) {
    // homedir() follows HOME (USERPROFILE on Windows); the legacy dir follows APPDATA,
    // ~/Library/Application Support or XDG_CONFIG_HOME, by platform.
    const home = tmpDir('tllm-legacy-home-')
    process.env.HOME = home
    process.env.USERPROFILE = home
    process.env.APPDATA = join(home, 'AppData', 'Roaming')
    process.env.XDG_CONFIG_HOME = join(home, '.config')
    const legacy =
      process.platform === 'win32'
        ? join(home, 'AppData', 'Roaming', 'turbollm')
        : process.platform === 'darwin'
          ? join(home, 'Library', 'Application Support', 'turbollm')
          : join(home, '.config', 'turbollm')
    mkdirSync(legacy, { recursive: true })
    const cfg = defaultConfig()
    cfg.engines = [{ binPath: join(legacy, 'engines', 'llama.cpp-b4000', 'llama-server') }] as unknown as Config['engines']
    writeFileSync(join(legacy, 'config.json'), encode(JSON.stringify(cfg)))

    migrateLegacyDataDir()

    const moved = JSON.parse(decodeConfigText(readFileSync(join(home, '.turbollm', 'config.json')))) as Config
    assert.equal(moved.engines[0].binPath, join(home, '.turbollm', 'engines', 'llama.cpp-b4000', 'llama-server'), label)
  }
})

// Every process that loads the config saves it (load() persists its migration), so
// `turbollm --stop` and a refused second start write the running daemon's config.json too. With
// one shared `config.json.tmp`, such a load landing between a daemon save's write and its rename
// overwrote the daemon's tmp with its own snapshot and renamed it away: the daemon's rename then
// threw ENOENT and its change never reached disk.
test("ConfigStore: another process's load during a save leaves that save's tmp file alone", (t) => {
  const path = tmpConfigPath()
  const realRename = fs.renameSync
  const realPid = process.pid
  const setPid = (pid: number) =>
    Object.defineProperty(process, 'pid', { value: pid, writable: false, enumerable: true, configurable: true })
  try {
    writeFileSync(path, JSON.stringify(defaultConfig()))
    const daemon = ConfigStore.load(path)
    let interleaved = false
    t.mock.method(fs, 'renameSync', (from: string, to: string) => {
      if (!interleaved) {
        // The daemon's tmp is written, its rename not yet done: `turbollm --stop` loads now.
        interleaved = true
        setPid(realPid + 1)
        try {
          ConfigStore.load(path)
        } finally {
          setPid(realPid)
        }
      }
      return realRename(from, to)
    })
    syncBuiltinESMExports()

    daemon.update((c) => {
      c.modelDirs = ['/models/saved-by-daemon']
    })

    assert.equal(interleaved, true)
    assert.deepEqual((JSON.parse(readFileSync(path, 'utf8')) as Config).modelDirs, ['/models/saved-by-daemon'])
    assert.deepEqual(readdirSync(join(path, '..')).filter((n) => n.endsWith('.tmp')), [], 'no tmp file left behind')
  } finally {
    setPid(realPid)
    t.mock.restoreAll()
    syncBuiltinESMExports()
    cleanup(path)
  }
})

// A save writes the whole config (the HF and GitHub tokens, tunnel tokens) to its tmp file, then
// renames it into place. With the per-process name, a process killed between the two left
// `config.json.<pid>.tmp` behind for good: no later save overwrites another pid's, so each kept a
// copy of the tokens saved then, after the user rotated or removed them.
test('ConfigStore.load: removes a tmp file a killed process left, not one a live process may be writing', () => {
  const path = tmpConfigPath()
  const dir = join(path, '..')
  try {
    writeFileSync(path, JSON.stringify(defaultConfig()))
    const dead = spawnSync(process.execPath, ['-e', '']).pid as number // exited before spawnSync returns
    const live = process.ppid // the test runner
    writeFileSync(join(dir, `config.json.${dead}.tmp`), JSON.stringify({ hf: { token: 'hf_rotated_since' } }))
    writeFileSync(join(dir, `config.json.${live}.tmp`), '{}')
    writeFileSync(join(dir, 'other.json.123.tmp'), '{}')
    // Not a name save writes, though Number() reads a pid (one no process can have) out of it.
    writeFileSync(join(dir, 'config.json.1e9.tmp'), '{}')

    ConfigStore.load(path)

    assert.deepEqual(
      readdirSync(dir).filter((n) => n.endsWith('.tmp')).sort(),
      [`config.json.${live}.tmp`, 'other.json.123.tmp', 'config.json.1e9.tmp'].sort(),
    )
  } finally {
    cleanup(path)
  }
})

// config.json holds the tunnel, HF and GitHub tokens, the search keys, MCP env values and API keys
// of MCP servers, and link peer tokens. save() wrote its tmp file with the default mode and renamed
// it into place, so under the usual umask 022 config.json was 0644 in a 0755 ~/.turbollm (macOS
// home folders, older Debian/Ubuntu): readable by every other local account, the daemon running or
// not. A user's chmod 600 was undone by the next save. The .broken-* backup is a full copy too.
test('ConfigStore: config.json and its .broken-* backup are readable by their owner only', { skip: process.platform === 'win32' && 'no POSIX file modes' }, () => {
  const path = tmpConfigPath()
  const mode = (p: string) => statSync(p).mode & 0o777
  const umask = process.umask(0o022)
  try {
    const store = ConfigStore.load(path)
    assert.equal(mode(path), 0o600, 'a new config.json')
    store.update((c) => { c.hf.token = 'hf_SECRET' })
    assert.equal(mode(path), 0o600, 'after a save')

    // An existing install's 0644 file is tightened at its next load, and a chmod back is undone.
    chmodSync(path, 0o644)
    const existing = ConfigStore.load(path)
    assert.equal(mode(path), 0o600, 'an existing 0644 config.json, at the next load')
    chmodSync(path, 0o644)
    existing.update((c) => { c.gh.token = 'ghp_SECRET' })
    assert.equal(mode(path), 0o600, 'at the next save')

    // A tmp file under this process's pid an earlier process left (pid reuse after a kill), one the
    // load's sweep did not remove: its 0644 mode must not carry over into config.json.
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, '{}')
    chmodSync(tmp, 0o644)
    existing.update((c) => { c.hf.token = 'hf_SECRET2' })
    assert.equal(mode(path), 0o600, "a leftover tmp of this pid's")

    // An unparsable file is copied to .broken-<ts>, its tokens included.
    writeFileSync(path, '{"hf": {"token": "hf_SECRET"')
    const reset = ConfigStore.load(path)
    assert.ok(reset.brokenBackup())
    assert.equal(mode(reset.brokenBackup()), 0o600, 'the .broken-* backup')
    assert.equal(mode(path), 0o600, 'the reset config.json')
  } finally {
    process.umask(umask)
    cleanup(path)
  }
})

// Every load saved config.json, and a save creates the file anew, owned by whoever saves, mode
// 0600. `sudo turbollm --stop` (a daemon started elevated) with the owner's HOME, as macOS keeps
// it, therefore left config.json root's and unreadable to its owner, whose next start crashed with
// an uncaught EACCES. The test runs as one user, so another user's file is a stubbed getuid.
test("ConfigStore.load: a config.json of another user's is neither rewritten nor chmodded", { skip: process.platform === 'win32' && 'no POSIX owners' }, (t) => {
  const path = tmpConfigPath()
  const mode = (p: string) => statSync(p).mode & 0o777
  try {
    // Not in the form save() writes (compact, an old file's missing keys): a load would save it.
    const old = { ...defaultConfig(), modelDirs: ['/models/mine'] } as Partial<Config>
    delete old.gh
    writeFileSync(path, JSON.stringify(old))
    chmodSync(path, 0o644)
    const owner = statSync(path).uid
    t.mock.method(process as { getuid(): number }, 'getuid', () => owner + 1) // optional in the types (none on Windows)
    const bytes = readFileSync(path)
    const ino = statSync(path).ino

    const store = ConfigStore.load(path)
    assert.deepEqual(store.snapshot().modelDirs, ['/models/mine'])
    assert.equal(store.snapshot().gh.token, '', 'normalized in memory')
    assert.deepEqual(readFileSync(path), bytes, 'config.json is not rewritten')
    assert.equal(statSync(path).ino, ino, 'nor replaced')
    assert.equal(statSync(path).uid, owner)
    assert.equal(mode(path), 0o644, 'nor chmodded')

    // An unparsable one keeps its own bytes too; the backup is a new file of this user's.
    writeFileSync(path, '{"hf": {"token": "hf_SECRET"')
    const broken = readFileSync(path)
    const reset = ConfigStore.load(path)
    assert.ok(reset.brokenBackup())
    assert.deepEqual(readFileSync(reset.brokenBackup()), broken)
    assert.deepEqual(readFileSync(path), broken, 'the broken config.json is not reset on disk')
    assert.equal(reset.brokenLeftInPlace(), true, 'so the start does not say it was reset')

    t.mock.restoreAll() // this user's own: reset, as before
    const own = ConfigStore.load(path)
    assert.equal(own.brokenLeftInPlace(), false)
    assert.notDeepEqual(readFileSync(path), broken)
  } finally {
    t.mock.restoreAll()
    cleanup(path)
  }
})

// load() tightened an existing install's 0644 file by always rewriting it; a load now writes only
// what a migration or normalization changed, and fixes the mode in place.
test('ConfigStore.load: a config.json already in saved form is left in place, its mode tightened there', { skip: process.platform === 'win32' && 'no POSIX file modes' }, () => {
  const path = tmpConfigPath()
  const umask = process.umask(0o022)
  try {
    ConfigStore.load(path).update((c) => { c.modelDirs = ['/models/mine'] })
    ConfigStore.load(path) // normalizes what the first save wrote (defaultConfig() as it is)
    const bytes = readFileSync(path)
    const ino = statSync(path).ino
    chmodSync(path, 0o644)
    // A tmp under this process's pid an earlier process left (pid reuse after a kill mid-save):
    // the load's save removed it, and a load that saves nothing must still not keep its tokens.
    const leftover = `${path}.${process.pid}.tmp`
    writeFileSync(leftover, JSON.stringify({ hf: { token: 'hf_rotated_since' } }))

    const store = ConfigStore.load(path)
    assert.deepEqual(store.snapshot().modelDirs, ['/models/mine'])
    assert.equal(statSync(path).ino, ino, 'not replaced by a save')
    assert.deepEqual(readFileSync(path), bytes)
    assert.equal(statSync(path).mode & 0o777, 0o600, 'tightened in place')
    assert.equal(existsSync(leftover), false, "this pid's leftover tmp is swept")

    // One a migration or normalization changes is still saved.
    writeFileSync(path, JSON.stringify(defaultConfig()))
    ConfigStore.load(path)
    assert.notEqual(readFileSync(path, 'utf8'), JSON.stringify(defaultConfig()))
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), JSON.parse(JSON.stringify(ConfigStore.load(path).snapshot())))
  } finally {
    process.umask(umask)
    cleanup(path)
  }
})

test('configAccessProblem: names the file and whose it is for a permission error, nothing for others', { skip: process.platform === 'win32' && 'no POSIX owners' }, (t) => {
  const path = tmpConfigPath()
  try {
    writeFileSync(path, '{}')
    const denied = Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: 'EACCES' })
    assert.equal(configAccessProblem(path, Object.assign(new Error('ENOENT'), { code: 'ENOENT' })), undefined)
    assert.equal(configAccessProblem(path, new SyntaxError('Unexpected token')), undefined)

    // This user's own file and folder: no owner to blame.
    const own = configAccessProblem(path, denied) ?? ''
    assert.ok(own.includes(path) && own.includes('EACCES'), own)
    assert.ok(!own.includes('another user'), own)

    const uid = statSync(path).uid
    t.mock.method(process as { getuid(): number }, 'getuid', () => uid + 1)
    const foreign = configAccessProblem(path, denied) ?? ''
    assert.ok(foreign.includes(`TurboLLM cannot read or write its config file ${path}`), foreign)
    assert.ok(foreign.includes(`It belongs to another user (uid ${uid}; this is uid ${uid + 1})`), foreign)
    assert.ok(foreign.includes(`sudo chown "$(id -un)" '${path}'`), foreign)

    // No config.json yet (the save's tmp could not be written): the folder is named.
    rmSync(path)
    const folder = configAccessProblem(path, Object.assign(new Error('EPERM'), { code: 'EPERM' })) ?? ''
    assert.ok(folder.includes('Its folder belongs to another user') && folder.includes(`sudo chown "$(id -un)" '${join(path, '..')}'`), folder)

    // A path with quotes, `$` and a backtick in it pastes into a shell as itself.
    const odd = join(path, '..', `it's "$HOME" \`x\``, 'config.json')
    mkdirSync(join(odd, '..'))
    writeFileSync(odd, '{}')
    const line = (configAccessProblem(odd, denied) ?? '').split('\n').pop() ?? ''
    const arg = line.replace(/^ {2}sudo chown "\$\(id -un\)" /, '')
    assert.notEqual(arg, line, line)
    assert.equal(spawnSync('sh', ['-c', `printf %s ${arg}`], { encoding: 'utf8' }).stdout, odd)
  } finally {
    t.mock.restoreAll()
    cleanup(path)
  }
})
