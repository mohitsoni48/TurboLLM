const test = require('node:test')
const assert = require('node:assert/strict')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const { engineDeclined, needsFirstEngine, storeDaemonEnv } = require('./store-app')
const storeConfig = require('./electron-builder.store.cjs')
const normalConfig = require('./electron-builder.config.cjs')

const FIRST_RUN = ''
const SEEDED = JSON.stringify({ defaultEngineSeeded: true, engines: [] })

test('an engine is needed on a first run, and not once one was installed or added', () => {
  assert.equal(needsFirstEngine(FIRST_RUN), true)
  assert.equal(needsFirstEngine('{ broken'), true)
  assert.equal(needsFirstEngine('{}'), true)
  assert.equal(needsFirstEngine(SEEDED), false)
  assert.equal(needsFirstEngine(JSON.stringify({ engines: [{ id: 'mine' }] })), false)
  assert.equal(needsFirstEngine(JSON.stringify({ customEngineSources: [{ repo: 'fork' }] })), false)
})

test('only Download is a yes: Not now, a closed question and one that failed are a no', async () => {
  const answer = (response) => engineDeclined({ configText: FIRST_RUN, ask: async () => ({ response }) })

  assert.equal(await answer(0), false)
  assert.equal(await answer(1), true)
  assert.equal(await engineDeclined({ configText: FIRST_RUN, ask: async () => { throw new Error('no display') } }), true)
})

test('nobody is asked when no engine would be downloaded', async () => {
  const ask = async () => assert.fail('asked')

  assert.equal(await engineDeclined({ configText: SEEDED, ask }), false)
})

test('the daemon is told about the Store, and about a no', () => {
  assert.deepEqual(storeDaemonEnv(false), { TURBOLLM_STORE_APP: '1' })
  assert.deepEqual(storeDaemonEnv(true), { TURBOLLM_STORE_APP: '1', TURBOLLM_ENGINE_DECLINED: '1' })
})

test('main.js asks before it starts the daemon, only in a Store package, and leaves the updater off there', () => {
  const main = readFileSync(join(__dirname, 'main.js'), 'utf8')

  assert.match(main, /const isStoreApp = process\.windowsStore === true/)
  assert.ok(main.indexOf('if (isStoreApp) declinedEngine = await engineDeclined(') < main.indexOf('supervisor.start()'))
  assert.match(main, /if \(isStoreApp\) return/)
})

test('the Store package is the normal app with another target and no update manifest', () => {
  assert.deepEqual(storeConfig.win.target, [{ target: 'appx', arch: ['x64'] }])
  assert.equal(storeConfig.publish, null)
  assert.deepEqual(storeConfig.files, normalConfig.files)
  assert.deepEqual(storeConfig.extraResources, normalConfig.extraResources)
})

// The Store's certification kit refuses electron-builder's sample logos for their size.
test('every logo has the size its name says', () => {
  const sizes = {
    'StoreLogo.png': [50, 50],
    'Square44x44Logo.png': [44, 44],
    'Square150x150Logo.png': [150, 150],
    'Wide310x150Logo.png': [310, 150],
  }
  for (const [name, size] of Object.entries(sizes)) {
    const file = join(__dirname, 'build', 'appx', name)
    assert.ok(existsSync(file), name)
    const png = readFileSync(file)
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], size, name)
  }
})
