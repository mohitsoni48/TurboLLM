// contract:rtmd-route-inventory (RTMD-C-001.1) and the build-without-Code half of contract:rtmd-code-routes-presence
// (RTMD-C-001.7; the desktop half is the presence cases of the Code corpus). The base inventory is recorded on the base
// commit into corpus/inventory.json (RTMD_RECORD=1); these tests pass there.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { writeFileAtomicSync } from '../../util/atomic-write'
import { CORPUS_DIR, corpusBase } from './test-support/corpus'
import { inventoryDiff, type RoutePair } from './test-support/judges'
import { HOST, RtmdDaemon } from './test-support/rtmd-daemon'

const INVENTORY_FILE = join(CORPUS_DIR, 'inventory.json')
/** The routes in scope: chat, Code and External Chat API (Terms). The Code terminal routes are registered by the
 *  terminal module, outside the Code route groups, and stay out. */
const IN_SCOPE = [/^\/api\/v1\/(conversations|folders|memory|tokens|tools|chat\/|attachments)/, /^\/api\/v1\/code\/(?!terminals$)(?!sessions\/:sessionId\/terminal)/, /^\/api\/ext\/v1\//]
/** One route of each Code route group (sessions, session history, git and commands, environment, turns). */
const CODE_GROUP_ROUTES: [string, string][] = [
  ['GET', '/api/v1/code/sessions'],
  ['POST', '/api/v1/code/sessions/s-1/clear'],
  ['GET', '/api/v1/code/sessions/s-1/git/status'],
  ['GET', '/api/v1/code/shells'],
  ['GET', '/api/v1/code/sessions/s-1/stream'],
]

/** The method and path pairs the router holds for the routes in scope; middleware (registered for every method) is left
 *  out. */
function inventoryOf(rtmd: RtmdDaemon): RoutePair[] {
  const routes = rtmd.daemon.app.routes as { method: string; path: string }[]
  return routes.filter((route) => route.method !== 'ALL' && IN_SCOPE.some((scope) => scope.test(route.path))).map((route): RoutePair => [route.method, route.path])
}

test('RTMD-C-001.1 contract:rtmd-route-inventory: the routes in scope are the base commit\'s, none added, removed, renamed or registered a different number of times', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const after = inventoryOf(rtmd)
  if (process.env.RTMD_RECORD === '1') writeFileAtomicSync(INVENTORY_FILE, `${JSON.stringify({ baseCommit: corpusBase().baseCommit, routes: after }, null, 1)}\n`)
  const recorded = JSON.parse(readFileSync(INVENTORY_FILE, 'utf8')) as { baseCommit: string; routes: RoutePair[] }
  assert.equal(recorded.baseCommit, corpusBase().baseCommit, 'the inventory was recorded on the base commit')
  assert.ok(recorded.routes.some(([, path]) => path.startsWith('/api/v1/code/')), 'the base inventory holds the Code routes')
  const verdict = inventoryDiff({ base: recorded.routes, after })
  assert.deepEqual(verdict, { verdict: 'pass', added: [], removed: [] })
})

test('RTMD-C-001.7 contract:rtmd-code-routes-presence: a build without Code support (the Android platform) answers each Code route group as an absent route and registers no Code route', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  assert.ok(platform)
  Object.defineProperty(process, 'platform', { ...platform, value: 'android' })
  let rtmd: RtmdDaemon
  try {
    rtmd = await RtmdDaemon.boot(t)
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
  const answer = async (method: string, path: string) => {
    const res = await rtmd.call(HOST, path, { method, ...(method === 'POST' ? { body: {} } : {}) })
    return { status: res.status, body: await res.text() }
  }
  for (const [method, path] of CODE_GROUP_ROUTES) {
    // The router's not-found answer for the same method on a path no route has.
    const absent = await answer(method, path.replace('/api/v1/code/', '/api/v1/no-such-group/'))
    assert.equal(absent.status, 404)
    assert.deepEqual(await answer(method, path), absent, `${method} ${path}`)
  }
  assert.deepEqual(inventoryOf(rtmd).filter(([, path]) => path.startsWith('/api/v1/code/')), [], 'no Code route group is registered')
})
