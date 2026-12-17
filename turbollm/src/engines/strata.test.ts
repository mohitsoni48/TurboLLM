import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Hono } from 'hono'
import { ConfigStore } from '../config/config'
import type { Deps } from '../deps'
import { startEngine } from '../services/engine-lifecycle'
import { stubFetch } from '../test-support/fetch-stub'
import { tmpDir } from '../test-support/tmp'
import { modelIncompatibility, shapeForEngine } from './compat'
import { engineRequestHeaders } from './engine-headers'
import { Manager } from './manager'
import { Registry } from './registry'
import {
  checkStrataModel, installStrata, setStrataProbe, strataBinPath, strataCommand, strataCudaBuild, strataFeedDir, strataInstalled, strataPackages,
  STRATA_VERSION, type StrataAsset, type StrataInstallDeps,
} from './strata'

// ---- the pinned packages

test('every supported host gets Strata Control and five pinned engine packages; others get none', () => {
  for (const [vendor, os, arch, build] of [
    ['nvidia', 'win32', 'x64', 'cuda13'], ['nvidia', 'win32', 'x64', 'cuda12'], ['nvidia', 'linux', 'x64', 'cuda13'],
    ['nvidia', 'linux', 'x64', 'cuda12'], ['apple', 'darwin', 'arm64', 'cuda13'],
  ] as const) {
    const assets = strataPackages(vendor, os, arch, build)!
    assert.equal(assets.length, 8)
    assert.match(assets[0].name, /^strata-control-/)
    assert.equal(assets[0].dir, 'control')
    for (const a of assets) {
      assert.match(a.digest, /^[a-f0-9]{64}$/)
      assert.ok(a.url.startsWith('https://github.com/Niko1221/Strata/releases/download/v0.2.') && a.url.endsWith('/' + a.name))
    }
    const packages = assets.filter(a => a.dir === 'package')
    assert.deepEqual(packages.map(a => a.name.replace(/-\d.*$/, '')), ['strata-engine', 'strata-hy4', 'strata-inkling', 'strata-ling32', 'strata-q4-lite'])
    if (os !== 'darwin') for (const a of packages) assert.ok(a.name.includes(`-cuda-${build}.`), a.name)
    // The release's own signed feed, so Strata's setup does not install newer engines from the live feed at load time.
    assert.deepEqual(assets.filter(a => a.dir === 'feed').map(a => [a.name, a.digest]), [
      ['strata-feed.json', '7f8df825587ae65998cfa433cae0bdcaecb000b2e0d87020d2781e29f1d14bcf'],
      ['strata-feed.json.sig', '0f72e1b772b8c3b6dc42dea029e864e1c5af56afc14aa8f2eb1dee675f9702eb'],
    ])
  }
  assert.equal(strataPackages('intel', 'linux', 'x64'), null)
  assert.equal(strataPackages('amd', 'win32', 'x64'), null)
  assert.equal(strataPackages('nvidia', 'win32', 'arm64'), null)
  assert.equal(strataPackages('nvidia', 'linux', 'arm64'), null)
})

test('the CUDA build follows the driver and the cards', () => {
  assert.deepEqual(strataCudaBuild('13.0', [7.5, 7.5]), { build: 'cuda13' })        // Kaggle's T4s on driver 580
  assert.deepEqual(strataCudaBuild('12.9', [8.6]), { build: 'cuda12' })            // driver 575
  assert.deepEqual(strataCudaBuild('13.0', [7.0]), { build: 'cuda12' })            // V100: the CUDA 13 build has no sm_70
  assert.deepEqual(strataCudaBuild(null, []), { build: 'cuda12' })                  // nvidia-smi gave nothing
  assert.match((strataCudaBuild('12.4', [8.9]) as { refusal: string }).refusal, /driver 575/)
  assert.match((strataCudaBuild('13.0', [5.2]) as { refusal: string }).refusal, /6\.0/)
})

// ---- the installer, with no network and no real Strata

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const CONTROL = Buffer.from('control archive')
const ENGINE = Buffer.from('engine archive')

function fakeAssets(): StrataAsset[] {
  return [
    { name: 'strata-control-test.tar.gz', url: 'https://example.test/control', digest: sha(CONTROL), dir: 'control' },
    { name: 'strata-engine-test.tar.gz', url: 'https://example.test/engine', digest: sha(ENGINE), dir: 'package' },
  ]
}

/** The installer with the network replaced by test-support/fetch-stub (the global fetch, which downloadFile uses) and no real Strata. */
function harness(t: TestContext, respond: (url: string) => Response) {
  const calls = { fetched: [] as string[], installed: [] as string[][] }
  const stub = stubFetch(url => { calls.fetched.push(url); return respond(url) })
  t.after(() => stub.restore())
  const deps: StrataInstallDeps = {
    platform: 'linux', arch: 'x64', assets: fakeAssets(),
    gpu: async () => ({ cuda: '13.0', caps: [8.9] }),
    unpack: async (_archive, dest) => {
      const py = join(dest, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
      mkdirSync(join(py, '..'), { recursive: true })
      writeFileSync(py, '')
      writeFileSync(join(dest, 'strata.py'), '')
    },
    control: async (_py, args, env) => {
      assert.ok(env.STRATA_COMPONENTS_DIR?.endsWith(join('strata', STRATA_VERSION, 'components')))
      calls.installed.push(args)
    },
  }
  return { calls, deps }
}

const serve = (url: string) => new Response(url.endsWith('/control') ? CONTROL : ENGINE)
const install = (root: string, deps: StrataInstallDeps) => installStrata(root, 'nvidia', () => {}, new AbortController().signal, deps)

test('install: downloads each package, hands engines to `strata components install-file`, and a second install downloads nothing', async (t) => {
  const root = tmpDir('strata-install-')
  const { calls, deps } = harness(t, serve)
  const bin = await install(root, deps)
  assert.equal(bin, strataBinPath(root))
  assert.ok(strataInstalled(root))
  assert.deepEqual(calls.fetched, ['https://example.test/control', 'https://example.test/engine'])
  assert.equal(calls.installed.length, 1)
  const args = calls.installed[0]
  assert.deepEqual(args.slice(args.indexOf(bin), args.indexOf(bin) + 3), [bin, 'components', 'install-file'])
  assert.ok(!args.includes('-I'), 'isolated mode would hide Strata\'s own modules next to strata.py')
  assert.ok(!existsSync(join(root, 'strata', STRATA_VERSION, '.downloads')), 'downloaded archives are removed')
  await install(root, deps)
  assert.equal(calls.fetched.length, 2, 'a finished install is not downloaded again')
})

test('install: keeps the pinned feed and its signature in the install, handed to no installer', async (t) => {
  const root = tmpDir('strata-feed-')
  const FEED_JSON = Buffer.from('{"feed": true}')
  const { calls, deps } = harness(t, url => new Response(url.endsWith('/feed') ? FEED_JSON : url.endsWith('/control') ? CONTROL : ENGINE))
  deps.assets = [...fakeAssets(), { name: 'strata-feed.json', url: 'https://example.test/feed', digest: sha(FEED_JSON), dir: 'feed' }]
  const bin = await install(root, deps)
  assert.deepEqual(readFileSync(join(strataFeedDir(bin), 'strata-feed.json')), FEED_JSON)
  assert.equal(calls.installed.length, 1, 'only the engine package goes to `components install-file`')
})

test('install: a bad checksum stops it and leaves no version folder', async (t) => {
  const root = tmpDir('strata-badsum-')
  const { deps } = harness(t, url => url.endsWith('/engine') ? new Response('tampered') : serve(url))
  await assert.rejects(install(root, deps), /sha|checksum|hash/i)
  assert.ok(!existsSync(join(root, 'strata', STRATA_VERSION)))
  assert.ok(!strataInstalled(root))
})

test('install: an interrupted download leaves nothing behind, and the next install starts clean and finishes', async (t) => {
  const root = tmpDir('strata-interrupt-')
  let broken = true
  const { deps } = harness(t, url => {
    if (url.endsWith('/engine') && broken) {
      broken = false
      const body = new ReadableStream({ start(c) { c.enqueue(ENGINE.subarray(0, 4)); c.error(new Error('connection reset')) } })
      return new Response(body)
    }
    return serve(url)
  })
  await assert.rejects(install(root, deps))
  assert.ok(!existsSync(join(root, 'strata', STRATA_VERSION)))
  await install(root, deps)
  assert.ok(strataInstalled(root))
})

test('install: a version folder left by a half-finished install is replaced, not trusted', async (t) => {
  const root = tmpDir('strata-partial-')
  const version = join(root, 'strata', STRATA_VERSION)
  mkdirSync(join(version, 'control'), { recursive: true })
  writeFileSync(join(version, 'control', 'strata.py'), 'stale')
  writeFileSync(join(version, 'leftover'), '')
  const { calls, deps } = harness(t, serve)
  await install(root, deps)
  assert.equal(calls.fetched.length, 2)
  assert.ok(!readdirSync(version).includes('leftover'))
})

test('install: no package for this host, or a driver too old, is refused before any download', async (t) => {
  const root = tmpDir('strata-noasset-')
  const { calls, deps } = harness(t, serve)
  await assert.rejects(installStrata(root, 'amd', () => {}, new AbortController().signal, deps), /NVIDIA GPU on Windows x64 or Linux x64/)
  await assert.rejects(install(root, { ...deps, arch: 'arm64' }), /NVIDIA GPU on Windows x64 or Linux x64/)
  await assert.rejects(install(root, { ...deps, gpu: async () => ({ cuda: '12.2', caps: [8.6] }) }), /driver 575/)
  assert.equal(calls.fetched.length, 0)
  assert.ok(!existsSync(join(root, 'strata')))
})

// ---- the pre-load check

test('pre-load check: a refusal names Strata\'s reason; a timeout or no answer lets the load go on; one load checks once', async (t) => {
  t.after(() => setStrataProbe())
  let runs = 0
  setStrataProbe(async (_cmd, args) => {
    runs++
    const model = args[5]
    if (model.endsWith('llama.gguf')) throw Object.assign(new Error('exit 1'), { stderr: 'Strata cannot run this file. Unsupported model type.\n' })
    if (model.endsWith('slow.gguf')) throw Object.assign(new Error('timeout'), { killed: true, signal: 'SIGTERM', stderr: '' })
    if (model.endsWith('mute.gguf')) throw Object.assign(new Error('exit 1'), { stderr: '' })
  })
  await assert.rejects(checkStrataModel('/s/control/strata.py', '/m/llama.gguf'), { message: 'Strata cannot run this file. Unsupported model type.' })
  await checkStrataModel('/s/control/strata.py', '/m/slow.gguf')
  await checkStrataModel('/s/control/strata.py', '/m/mute.gguf')
  runs = 0
  await checkStrataModel('/s/control/strata.py', '/m/qwen4.gguf')
  await checkStrataModel('/s/control/strata.py', '/m/qwen4.gguf')
  assert.equal(runs, 1, 'the route\'s check and the manager\'s share one run')
})

test('pre-load check: Python that cannot start is a broken install, not a pass', async (t) => {
  t.after(() => setStrataProbe())
  setStrataProbe(async () => { throw Object.assign(new Error('spawn python3 ENOENT'), { code: 'ENOENT' }) })
  await assert.rejects(checkStrataModel('/gone/control/strata.py', '/m/qwen4.gguf'), /could not start \(ENOENT\)\. Reinstall Strata/)
})

test('a string error code that is not a missing or unrunnable Python is not reported as a broken install', async (t) => {
  t.after(() => setStrataProbe())
  setStrataProbe(async () => { throw Object.assign(new Error('maxBuffer exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stderr: '' }) })
  await checkStrataModel('/control/strata.py', '/m/maxbuffer.gguf')
})

test('Strata receives the library path as one argument and has no credential in its command', () => {
  const model = '/models/a & b/weights.gguf'
  const { args } = strataCommand('/engines/control/strata.py', model, 'serve', 8123)
  assert.deepEqual(args.slice(-3), [model, '8123', '8192'])
  assert.ok(!args.some(a => /key/i.test(a)))
})

// ---- compat, the route's 409, and what is sent to Strata

test('compat: Strata takes the GGUF architectures v0.2.30 runs and refuses others with the reason', () => {
  const gguf = (arch: string) => ({ format: 'gguf' as const, audio: false, arch })
  for (const arch of ['qwen4exp', 'qwen35moe', 'hy_v4_flash', 'inkling2', 'inkling2_loop']) {
    assert.equal(modelIncompatibility({ kind: 'strata' }, gguf(arch)), null, arch)
  }
  const refusal = modelIncompatibility({ kind: 'strata' }, gguf('llama'))
  assert.equal(refusal?.code, 'format')
  assert.match(refusal!.message, /Qwen4.*Inkling-2-Mini.*This GGUF uses llama\./)
  assert.match(modelIncompatibility({ kind: 'strata' }, gguf('deepseek41'))!.message, /This GGUF uses deepseek41\./)
  assert.equal(modelIncompatibility({ kind: 'llama-server' }, gguf('llama')), null, 'other engines are unchanged')
})

test('POST /engine/start answers 409 with Strata\'s reason when Strata refuses the file, before anything is stopped', async (t) => {
  t.after(() => setStrataProbe())
  setStrataProbe(async () => { throw Object.assign(new Error('exit 1'), { stderr: 'Strata cannot run this file. Unsupported model type.' }) })
  let loads = 0
  const engine = { id: 's', kind: 'strata', binPath: '/e/strata/control/strata.py', name: 'Strata', version: STRATA_VERSION }
  const entry = { key: 'm', name: 'm', path: '/lib/odd-qwen4.gguf', format: 'gguf', arch: 'qwen4exp' }
  const d = {
    store: { snapshot: () => ({ lastLoaded: {}, models: {} }), read: () => ({ lastLoaded: {}, models: {} }) },
    scanner: { get: (k: string) => (k === 'm' ? entry : undefined) },
    registry: { active: () => engine, layaEngine: () => undefined },
    manager: { load: () => { loads++ }, switchModel: () => { loads++ } },
    bench: { isRunning: () => false },
    comfy: undefined,
  } as unknown as Deps
  const app = new Hono()
  app.post('/start', async c => startEngine(c, d, await c.req.json()))
  const res = await app.request('/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelKey: 'm' }) })
  assert.equal(res.status, 409)
  assert.deepEqual(await res.json(), { error: { code: 'engine_model_mismatch', message: 'Strata cannot run this file. Unsupported model type.' } })
  assert.equal(loads, 0)
})

test('POST /engine/start refuses an incomplete file on Strata without starting Strata\'s Python', async (t) => {
  t.after(() => setStrataProbe())
  let runs = 0
  setStrataProbe(async () => { runs++ })
  const engine = { id: 's', kind: 'strata', binPath: '/e/strata/control/strata.py', name: 'Strata', version: STRATA_VERSION }
  const entry = { key: 'm', name: 'm', path: '/lib/split-00001-of-00002.gguf', format: 'gguf', arch: 'qwen4exp', incomplete: true }
  const d = {
    store: { snapshot: () => ({ lastLoaded: {}, models: {} }), read: () => ({ lastLoaded: {}, models: {} }) },
    scanner: { get: (k: string) => (k === 'm' ? entry : undefined) },
    registry: { active: () => engine, layaEngine: () => undefined },
    bench: { isRunning: () => false },
    comfy: undefined,
  } as unknown as Deps
  const app = new Hono()
  app.post('/start', async c => startEngine(c, d, await c.req.json()))
  const res = await app.request('/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelKey: 'm' }) })
  assert.equal(res.status, 409)
  assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'model_not_loadable')
  assert.equal(runs, 0)
})

test('requests to Strata carry no tools until its tool calling is verified; other engines keep them', () => {
  const body = () => ({ messages: [], tools: [{ type: 'function' }], tool_choice: 'auto', parallel_tool_calls: true })
  const strata = shapeForEngine('strata', body())
  assert.ok(!('tools' in strata) && !('tool_choice' in strata) && !('parallel_tool_calls' in strata))
  assert.deepEqual(shapeForEngine('llama-server', body()).tools, [{ type: 'function' }])
})

// ---- the manager against a stand-in Strata (POSIX: the stand-in is a shell script where Strata's Python would be)

/** Speaks what TurboLLM uses of `strata serve`: /health with service, loaded and api_key, and a keyed streaming chat. The model's
 *  file name picks the behaviour: crash-load exits before it is ready, crash-after exits after its first answer. */
const FAKE_STRATA_JS = `
const http = require('http')
const [mode, , model, port] = process.argv.slice(5)
if (mode === 'check') process.exit(0)
if (model.includes('crash-load')) { console.error('engine: out of memory while loading'); process.exit(3) }
const key = process.env.STRATA_API_KEY
let loaded = false
setTimeout(() => { loaded = true }, 300)
http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ status: 'ok', service: 'strata', loaded, api_key: Boolean(key) })) }
  if (req.headers.authorization !== 'Bearer ' + key) { res.writeHead(401); return res.end() }
  if (req.url === '/v1/chat/completions') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Paris' } }] }) + '\\n\\n')
    res.end('data: [DONE]\\n\\n')
    if (model.includes('crash-after')) setTimeout(() => process.exit(9), 50)
    return
  }
  res.writeHead(404); res.end()
}).listen(Number(port), '127.0.0.1')
process.on('SIGTERM', () => process.exit(0))
`

function fakeStrata(dir: string) {
  const control = join(dir, 'strata', STRATA_VERSION, 'control')
  mkdirSync(join(control, 'python', 'bin'), { recursive: true })
  writeFileSync(join(dir, 'fake-strata.js'), FAKE_STRATA_JS)
  writeFileSync(join(control, 'python', 'bin', 'python3'), `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'fake-strata.js')}" "$@"\n`, { mode: 0o755 })
  writeFileSync(join(control, 'strata.py'), '')
  return join(control, 'strata.py')
}

const posixOnly = { skip: process.platform === 'win32' && 'the stand-in Strata is a POSIX shell script', timeout: 60_000 }

for (const [name, file, check] of [
  ['ready, chat with the per-launch key, stop', 'qwen4.gguf', 'chat'],
  ['a crash while loading ends in an error with the engine log', 'crash-load.gguf', 'load'],
  ['a crash after loading is noticed and leaves nothing running', 'crash-after.gguf', 'after'],
] as const) {
  test(`manager with a stand-in Strata: ${name}`, posixOnly, async (t) => {
    const dir = tmpDir('strata-fake-')
    const store = ConfigStore.load(join(dir, 'config.json'))
    const manager = new Manager(store)
    t.after(() => manager.stopAndWait({ force: true }))
    const engine = new Registry(store).addStrata(fakeStrata(dir), STRATA_VERSION)
    await manager.load({ engine, modelPath: join(dir, file), model: { key: 'k', name: 'k', quant: '', ctx: 8192, vision: false }, extraArgs: [] })
    if (check === 'load') {
      assert.equal(manager.status().state, 'error')
      assert.match(JSON.stringify(manager.status().err), /out of memory while loading/)
      return
    }
    const target = manager.target()
    assert.ok(target, JSON.stringify(manager.status().err))
    const pid = manager.status().pid
    assert.equal((await fetch(target + '/v1/chat/completions', { method: 'POST' })).status, 401, 'no key, no answer')
    const headers = engineRequestHeaders('strata', new Headers({ 'content-type': 'application/json' }), undefined, target)
    const chat = await fetch(target + '/v1/chat/completions', { method: 'POST', headers, body: '{}' })
    assert.equal(chat.status, 200)
    assert.match(await chat.text(), /Paris[\s\S]*\[DONE\]/)
    if (check === 'after') {
      for (let i = 0; i < 50 && manager.status().state === 'running'; i++) await new Promise(r => setTimeout(r, 100))
      assert.notEqual(manager.status().state, 'running')
    } else {
      await manager.stopAndWait()
      assert.equal(manager.status().state, 'stopped')
    }
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  })
}

// ---- the real thing, on a GPU host

// On a host provisioned from Engines, point these at control/strata.py and a library model Strata runs.
const binPath = process.env.TURBOLLM_STRATA_TEST_BIN
const modelPath = process.env.TURBOLLM_STRATA_TEST_GGUF
test('real Strata GPU streams, cancels a request, serves again and unloads', {
  skip: !(binPath && modelPath), timeout: 2 * 60 * 60_000,
}, async t => {
  const store = ConfigStore.load(join(tmpDir('strata-live-'), 'config.json'))
  const manager = new Manager(store)
  t.after(() => manager.stopAndWait({ force: true }))
  const engine = new Registry(store).addStrata(binPath!, STRATA_VERSION)
  await checkStrataModel(engine.binPath, modelPath!)
  await manager.load({ engine, modelPath: modelPath!, model: { key: 'live', name: 'live', quant: '', ctx: 8192, vision: false }, extraArgs: [] })
  const target = manager.target()
  assert.ok(target, manager.status().err?.message)
  const pid = manager.status().pid
  assert.ok(pid > 0)
  assert.equal((await fetch(target + '/v1/models')).status, 401)
  const headers = engineRequestHeaders('strata', new Headers({ 'content-type': 'application/json' }), undefined, target)
  const chat = (signal?: AbortSignal) => fetch(target + '/v1/chat/completions', {
    method: 'POST', headers, signal,
    body: JSON.stringify({ model: 'live', stream: true, reasoning_effort: 'none', max_tokens: 48, messages: [{ role: 'user', content: 'Name the capital of France.' }] }),
  })
  const abort = new AbortController()
  const first = await chat(abort.signal)
  assert.equal(first.status, 200)
  assert.ok((await first.body!.getReader().read()).value?.length)
  abort.abort()
  const second = await chat(AbortSignal.timeout(180_000))
  assert.equal(second.status, 200)
  const stream = await second.text()
  const text = stream.split(/\r?\n/).filter(line => line.startsWith('data: {'))
    .map(line => JSON.parse(line.slice(6)).choices?.[0]?.delta?.content ?? '').join('')
  assert.ok(text.trim(), 'expected assistant text in the stream')
  assert.match(stream, /data: \[DONE\]/)
  await manager.stopAndWait()
  assert.equal(manager.status().state, 'stopped')
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  await assert.rejects(fetch(target + '/health', { signal: AbortSignal.timeout(1500) }))
})
