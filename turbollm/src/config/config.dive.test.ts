import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConfigStore } from './config'
import { tmpDir } from '../test-support/tmp'

/** Load `raw` as a config.json the way the daemon does, so migrate() + normalize() run for real. */
function loadRaw(raw: unknown) {
  const dir = tmpDir('tllm-dive-cfg-')
  const path = join(dir, 'config.json')
  writeFileSync(path, JSON.stringify(raw), 'utf8')
  return ConfigStore.load(path).snapshot()
}

test('experimental.dive reads false on a config that predates it', () => {
  const c = loadRaw({ daemon: { experimental: { memory: true, routines: true, turboLink: true, remoteAccess: true } } })
  assert.equal(c.daemon.experimental.dive, false)
  assert.equal(c.daemon.experimental.routines, true)
})

test('experimental.dive: true survives a reload', () => {
  assert.equal(loadRaw({ daemon: { experimental: { dive: true } } }).daemon.experimental.dive, true)
})

test('experimental.dive: anything but a literal true reads false', () => {
  for (const v of ['true', 1, null, {}]) assert.equal(loadRaw({ daemon: { experimental: { dive: v } } }).daemon.experimental.dive, false)
})
