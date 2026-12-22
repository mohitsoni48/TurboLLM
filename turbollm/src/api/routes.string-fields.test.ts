// A JSON field of the wrong type (a number, an object) in a REST body used to reach .trim() or a URL/path parse and
// throw: Hono's bare text/plain 500 instead of the route's JSON 400 invalid_config_value.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'
import { registerApi } from './routes'
import { defaultConfig } from '../config/config'
import type { Deps } from '../deps'

function mkApp(cfg = defaultConfig()) {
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
  ['PUT', '/api/v1/mcp/servers/x', 'name'],
  ['PUT', '/api/v1/engines/x', 'sourceRepo'],
  ['PUT', '/api/v1/engines/x', 'sourceBranch'],
  ['POST', '/api/v1/comfyui/install', 'path'],
  // install-prereq answers 409 before it reads the body on a platform it does not support.
  ...(process.platform === 'linux' || process.platform === 'darwin' ? [['POST', '/api/v1/build/install-prereq', 'tool'] as [string, string, string]] : []),
]

/** Routes that read the field with `!== undefined` and then call .trim() on it, so null crashed too. */
const NULL_CASES: Array<[method: string, path: string, field: string]> = [
  ['PUT', '/api/v1/mcp/servers/x', 'name'],
  ['PUT', '/api/v1/mcp/servers/x', 'command'],
  ['PUT', '/api/v1/mcp/servers/x', 'url'],
  ['PUT', '/api/v1/engines/x', 'sourceRepo'],
  ['PUT', '/api/v1/engines/x', 'sourceBranch'],
]

// A PUT with a null must change nothing. `url: null` also deleted the stored API key, because a null URL has no origin
// that can match the old one.
test('a null url, command or transport in an MCP server update is a 400 and keeps the stored server', async () => {
  const cfg = defaultConfig()
  const stored = { id: 'x', name: 'remote', transport: 'sse' as const, enabled: false, url: 'https://mcp.example.com/sse', apiKey: 'test-key' }
  cfg.mcp.servers = [{ ...stored }]
  const app = mkApp(cfg)
  for (const patch of [{ url: null }, { command: null }, { transport: null }]) {
    const res = await app.request('/api/v1/mcp/servers/x', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) })
    assert.equal(res.status, 400, `${JSON.stringify(patch)} gave ${res.status}`)
    assert.deepEqual(cfg.mcp.servers, [stored], JSON.stringify(patch))
  }
})

test('a non-string value in a string field gets a JSON 400, not a bare 500', async () => {
  const app = mkApp()
  for (const [method, path, field] of CASES) {
    for (const bad of [123, { a: 1 }, true]) {
      const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [field]: bad }) })
      const label = `${method} ${path} ${field}=${JSON.stringify(bad)}`
      assert.equal(res.status, 400, `${label} gave ${res.status}`)
      assert.match(res.headers.get('content-type') ?? '', /json/, label)
      const json = (await res.json()) as { error?: { code?: string; message?: string } }
      assert.equal(json.error?.code, 'invalid_config_value', label)
      assert.equal(json.error?.message, `${field} must be a string.`, label)
    }
  }
})

test('a null in a field the route trims is a 400, not a bare 500', async () => {
  const app = mkApp()
  for (const [method, path, field] of NULL_CASES) {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [field]: null }) })
    assert.equal(res.status, 400, `${method} ${path} ${field}=null gave ${res.status}`)
    const json = (await res.json()) as { error?: { code?: string } }
    assert.equal(json.error?.code, 'invalid_config_value', `${method} ${path} ${field}`)
  }
})

test('PUT /engines/:id with name null does not throw', async () => {
  const res = await mkApp().request('/api/v1/engines/x', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: null }) })
  assert.equal(res.status < 500, true)
})
