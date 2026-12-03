// A JSON field of the wrong type (a number, an object) in a REST body used to reach .trim() or a URL/path parse and
// throw: Hono's bare text/plain 500 instead of the route's JSON 400 invalid_config_value.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'
import { registerApi } from './routes'
import { defaultConfig } from '../config/config'
import type { Deps } from '../deps'

function mkApp() {
  const cfg = defaultConfig()
  const app = new Hono()
  const d = {
    version: 'test',
    store: {
      snapshot: () => cfg, read: () => cfg,
      update: (fn: (c: typeof cfg) => void) => { const work = structuredClone(cfg); fn(work); Object.assign(cfg, work) },
      dir: () => '.',
    },
    manager: { status: () => ({ state: 'stopped', model: null }) },
    registry: { active: () => undefined, get: () => undefined, rename: () => { throw new Error('rename') } },
    scanner: { get: () => undefined, rescan: () => {} },
  } as unknown as Deps
  registerApi(app, d)
  return app
}

const CASES: Array<[method: string, path: string, field: string]> = [
  ['POST', '/api/v1/bench', 'modelKey'],
  ['POST', '/api/v1/build/run', 'repoUrl'],
  ['POST', '/api/v1/downloads', 'url'],
  ['POST', '/api/v1/downloads', 'repo'],
  ['POST', '/api/v1/engines', 'binPath'],
  ['POST', '/api/v1/engines/scan', 'path'],
  ['POST', '/api/v1/keys', 'name'],
  ['POST', '/api/v1/mcp/servers', 'name'],
  ['POST', '/api/v1/modeldirs', 'dir'],
  ['POST', '/api/v1/modeldirs/primary', 'dir'],
  ['PUT', '/api/v1/engines/x', 'name'],
]

test('a non-string value in a string field gets a JSON 400, not a bare 500', async () => {
  const app = mkApp()
  for (const [method, path, field] of CASES) {
    for (const bad of [123, { a: 1 }, true]) {
      const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [field]: bad }) })
      assert.equal(res.status < 500, true, `${method} ${path} ${field}=${JSON.stringify(bad)} gave ${res.status}`)
      assert.match(res.headers.get('content-type') ?? '', /json/, `${method} ${path} ${field}`)
    }
  }
})

test('PUT /engines/:id with name null does not throw', async () => {
  const res = await mkApp().request('/api/v1/engines/x', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: null }) })
  assert.equal(res.status < 500, true)
})
