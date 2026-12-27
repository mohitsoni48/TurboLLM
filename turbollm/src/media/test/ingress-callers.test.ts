// Remote-access callers on one daemon (test-support TSUP-C-031, TSUP-C-032, TSUP-SB-4; seam plan section 4.5):
// flow:tsup-ingress-callers and flow:tsup-caller-revoke, driven by the tsup_ingress vectors. The daemon's remote ingress
// (`deps.remote`) sits behind a recording property that counts each replacement and each restore; teardown is the
// daemon's own stop. Keys are read from the owner's key list (GET /api/v1/keys on loopback); a caller authenticates when
// its read of a stored item is answered with the item, and is refused with 401.
import { fixtureFile } from './test-support/store-fixture'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Deps } from '../../deps'
import { restartMediaDaemon } from './test-support/forward-restart'
import { bootMediaDaemon, type MediaDaemon } from './test-support/media-daemon'
import { IngressCaller } from './test-support/store-access'
import { bootStoreWorld, type StoreWorld } from './test-support/store-world'
import { TestBackend } from './test-support/test-backend'

// The item read is one a chat shows, which a remote credential reaches with `models:use`.
const MEDIA_READ = ['media:generate', 'models:use']

interface IngressExpectation {
  patches: number
  restores: number
  ingress: 'original' | 'patched'
  keys: string[]
  authenticates: Record<string, boolean>
}

interface IngressCase {
  id: string
  note: string
  input: { events: string[] }
  expect: IngressExpectation
}

const VECTORS = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../specs/test-support/validation/vectors/tsup_ingress.json', import.meta.url)), 'utf8')) as {
  cases: IngressCase[]
}

/** in-005 is step 4 of flow:tsup-ingress-callers, part of its step 1 (TSUP-C-031.1); every other note names its ID. */
function criterionOf(vector: IngressCase): string {
  return /TSUP-C-\d{3}\.\d+/.exec(vector.note)?.[0] ?? 'TSUP-C-031.1'
}

function methodOf(vector: IngressCase): string {
  return criterionOf(vector).startsWith('TSUP-C-032') ? 'flow:tsup-caller-revoke' : 'flow:tsup-ingress-callers'
}

/** The daemon's remote ingress behind a recording property: every write to `deps.remote` is a replacement, or a restore
 *  when it writes back the value held before the first caller. */
class RecordedIngress {
  patches = 0
  restores = 0
  readonly original: Deps['remote']
  private value: Deps['remote']

  constructor(private readonly deps: Deps) {
    this.original = deps.remote
    this.value = deps.remote
    Object.defineProperty(deps, 'remote', {
      configurable: true,
      enumerable: true,
      get: () => this.value,
      set: (next: Deps['remote']) => {
        if (next === this.original) this.restores++
        else this.patches++
        this.value = next
      },
    })
  }

  state(): IngressExpectation['ingress'] {
    return this.value === this.original ? 'original' : 'patched'
  }

  /** Puts a plain data property back, holding whatever the ingress is now. */
  release(): void {
    Object.defineProperty(this.deps, 'remote', { configurable: true, enumerable: true, writable: true, value: this.value })
  }
}

function recordIngress(t: TestContext, daemon: MediaDaemon): RecordedIngress {
  const recorded = new RecordedIngress(daemon.deps)
  t.after(() => recorded.release())
  return recorded
}

async function listedKeyIds(daemon: MediaDaemon): Promise<string[]> {
  const res = await fetch(`${daemon.origin}/api/v1/keys`)
  assert.equal(res.status, 200, `the owner's key list answered ${res.status}`)
  return ((await res.json()) as { keys: { id: string }[] }).keys.map((key) => key.id)
}

/** Callers opened by a vector's events, each with the key its opening minted. */
class CallerSet {
  private readonly callers = new Map<string, { caller: IngressCaller; keyId: string }>()

  constructor(private readonly world: StoreWorld) {}

  async open(name: string): Promise<void> {
    const before = await listedKeyIds(this.world.daemon)
    const caller = IngressCaller.open(this.world.daemon, MEDIA_READ)
    const minted = (await listedKeyIds(this.world.daemon)).filter((id) => !before.includes(id))
    assert.equal(minted.length, 1, `opening ${name} mints exactly one key`)
    this.callers.set(name, { caller, keyId: minted[0] })
    const call = await caller.call('GET', '/api/v1/media')
    assert.equal(call.status, 200, `${name}'s first remote call authenticates (${call.status})`)
  }

  caller(name: string): IngressCaller {
    const opened = this.callers.get(name)
    assert.ok(opened, `${name} was opened`)
    return opened.caller
  }

  /** The callers whose key the owner's key list still holds, by name. */
  async withListedKeys(): Promise<string[]> {
    const listed = await listedKeyIds(this.world.daemon)
    return [...this.callers.entries()]
      .filter(([, opened]) => listed.includes(opened.keyId))
      .map(([name]) => name)
      .sort()
  }

  /** Whether each named caller's read of `mediaId` is answered with the item (true) or refused unauthenticated (false). */
  async authentication(names: string[], mediaId: string): Promise<Record<string, boolean>> {
    const answers: Record<string, boolean> = {}
    for (const name of names) {
      const read = await this.caller(name).call<{ id?: string }>('GET', `/api/v1/media/${encodeURIComponent(mediaId)}`)
      assert.ok(read.status === 200 || read.status === 401, `${name}'s read answered ${read.status}, neither the item nor unauthenticated`)
      if (read.status === 200) assert.equal(read.body.id, mediaId, `${name}'s read answers the item`)
      answers[name] = read.status === 200
    }
    return answers
  }
}

/** Plays a vector's events on a fresh daemon and answers what the vector expects to observe. */
async function observedAfter(t: TestContext, vector: IngressCase): Promise<IngressExpectation> {
  const world = await bootStoreWorld(t, vector.id)
  const item = (await world.fixture.registerUnder(world.fixture.answer(await world.fixture.chat('C1')), fixtureFile('input-4x4.png'))).id
  const ingress = recordIngress(t, world.daemon)
  const callers = new CallerSet(world)
  let keysAtTeardown: string[] | null = null
  for (const event of vector.input.events) {
    const [action, name] = event.split(' ')
    if (action === 'open') await callers.open(name)
    else if (action === 'close') callers.caller(name).close()
    else if (action === 'revoke') await callers.caller(name).revoke()
    else if (action === 'teardown') {
      keysAtTeardown = await callers.withListedKeys()
      await world.daemon.stop()
    } else assert.fail(`${vector.id}: unknown event ${event}`)
  }
  const keys = keysAtTeardown ?? (await callers.withListedKeys())
  const authenticates = await callers.authentication(Object.keys(vector.expect.authenticates), item)
  return { patches: ingress.patches, restores: ingress.restores, ingress: ingress.state(), keys, authenticates }
}

for (const vector of VECTORS.cases) {
  test(`${criterionOf(vector)} ${methodOf(vector)} ${vector.id} ${vector.note}: ${vector.input.events.join(', ')}`, async (t) => {
    assert.deepEqual(await observedAfter(t, vector), vector.expect)
  })
}

test('TSUP-C-031.1 flow:tsup-ingress-callers after teardown the ingress is the very value recorded before the first caller', async (t) => {
  const world = await bootStoreWorld(t, 'TSUP-C-031.1 identity')
  const ingress = recordIngress(t, world.daemon)
  const a = IngressCaller.open(world.daemon, MEDIA_READ)
  const b = IngressCaller.open(world.daemon, MEDIA_READ)
  assert.equal(ingress.state(), 'patched', 'control: the open callers see a patched ingress')
  a.close()
  b.close()
  await world.daemon.stop()
  assert.equal(world.daemon.deps.remote, ingress.original)
})

test('TSUP-SB-4 a remote-access caller leaves the configured remote-access provider as it was before the first caller, after teardown and after a restart', async (t) => {
  const daemon = await bootMediaDaemon({ backends: { test: new TestBackend() }, configure: (c) => (c.remoteAccess.provider = 'custom') })
  t.after(() => daemon.stop())
  const before = daemon.deps.store.snapshot().remoteAccess.provider
  assert.equal(before, 'custom', 'control: the test chose a provider other than the caller’s')

  IngressCaller.open(daemon, MEDIA_READ).close()
  const restarted = await restartMediaDaemon(daemon)
  t.after(() => restarted.stop())

  assert.equal(daemon.deps.store.snapshot().remoteAccess.provider, before, 'the stopped daemon’s saved provider')
  assert.equal(restarted.deps.store.snapshot().remoteAccess.provider, before, 'the provider the restarted daemon booted with')
})
