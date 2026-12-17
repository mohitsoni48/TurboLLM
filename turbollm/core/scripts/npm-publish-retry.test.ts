// Run from turbollm/: npx tsx --test core/scripts/npm-publish-retry.test.ts
// A transient registry or Sigstore failure (run 48790316110: TLOG_CREATE_ENTRY_ERROR, 500) must not fail a release.
// npm and the clock are never real: every case injects a fake runner, a fake sleep and a fake registry check.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyNpmFailure, DEFAULT_RETRY_DELAYS_MS, echoNpmOutput, npmSpawnOptions, publishWithRetry } from './npm-publish-retry.mjs'

type NpmResult = { status: number; stdout?: string; stderr?: string }

const TLOG = 'npm error code TLOG_CREATE_ENTRY_ERROR\nnpm error error creating tlog entry - (500) unexpected result from transparency log'

function harness(results: NpmResult[], publishedAfter: number | null = null) {
  const calls: string[][] = []
  const sleeps: number[] = []
  let checks = 0
  const options = {
    runNpm: (args: string[]) => {
      const attempt = calls.length
      calls.push(args)
      return results[Math.min(attempt, results.length - 1)] as NpmResult
    },
    args: ['publish', '--provenance', '--access', 'public'],
    cwd: '/pkg',
    isPublished: () => {
      checks += 1
      return publishedAfter !== null && calls.length >= publishedAfter
    },
    sleep: (ms: number) => void sleeps.push(ms),
    log: () => undefined,
  }
  return { calls, sleeps, options, checks: () => checks }
}

test('the default backoff is 10s, 30s, 60s, 120s (5 attempts)', () => {
  assert.deepEqual(DEFAULT_RETRY_DELAYS_MS, [10_000, 30_000, 60_000, 120_000])
})

test('success on the first attempt publishes once and sleeps never', () => {
  const h = harness([{ status: 0 }])
  assert.equal(publishWithRetry(h.options), 'published')
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.sleeps, [])
})

test('a transparency-log error then success retries after the first delay', () => {
  const h = harness([{ status: 1, stderr: TLOG }, { status: 0 }])
  assert.equal(publishWithRetry(h.options), 'published')
  assert.equal(h.calls.length, 2)
  assert.deepEqual(h.sleeps, [10_000])
})

test('transient errors on every attempt fail with the last error after 5 attempts', () => {
  const h = harness([
    { status: 1, stderr: TLOG },
    { status: 1, stderr: 'npm error code E502' },
    { status: 1, stderr: 'npm error code E503' },
    { status: 1, stderr: 'npm error code ETIMEDOUT' },
    { status: 1, stderr: 'npm error code E500\nnpm error 500 Internal Server Error - PUT https://registry.npmjs.org/x' },
  ])
  assert.throws(() => publishWithRetry(h.options), /after 5 attempts[\s\S]*500 Internal Server Error/)
  assert.equal(h.calls.length, 5)
  assert.deepEqual(h.sleeps, [10_000, 30_000, 60_000, 120_000])
})

test('delays are injectable', () => {
  const h = harness([{ status: 1, stderr: TLOG }, { status: 1, stderr: TLOG }, { status: 0 }])
  assert.equal(publishWithRetry({ ...h.options, delaysMs: [1, 2] }), 'published')
  assert.deepEqual(h.sleeps, [1, 2])
})

for (const stderr of [
  'npm error code E401\nnpm error Unable to authenticate',
  'npm error code E403\nnpm error 403 Forbidden - PUT',
  'npm error code E409',
  'npm error code EPUBLISHCONFLICT\nnpm error You cannot publish over the previously published versions',
  'npm error code E400\nnpm error 400 Bad Request',
  'npm error code E404',
]) {
  test(`a non-transient error fails at once: ${stderr.split('\n')[0]}`, () => {
    const h = harness([{ status: 1, stderr }])
    assert.throws(() => publishWithRetry(h.options), /failed/)
    assert.equal(h.calls.length, 1)
    assert.deepEqual(h.sleeps, [])
  })
}

test('a transient error whose version is on the registry afterwards stops without publishing again', () => {
  const h = harness([{ status: 1, stderr: TLOG }, { status: 0 }], 1)
  assert.equal(publishWithRetry(h.options), 'already published')
  assert.equal(h.calls.length, 1)
})

test('the registry is checked once more after the last failed attempt', () => {
  const h = harness([{ status: 1, stderr: TLOG }], 5)
  assert.equal(publishWithRetry({ ...h.options, delaysMs: [1, 1, 1, 1] }), 'already published')
  assert.equal(h.calls.length, 5)
})

test('classification: transient signals', () => {
  for (const text of [
    TLOG,
    'npm error code E500',
    'npm error 502 Bad Gateway - PUT https://registry.npmjs.org/x',
    'npm error code E429\nnpm error 429 Too Many Requests',
    'npm error code ETIMEDOUT',
    'npm error code ECONNRESET',
    'npm error code EAI_AGAIN',
    'npm error network socket hang up',
    'npm error (503) Service Unavailable',
  ]) {
    assert.equal(classifyNpmFailure(text), 'transient', text)
  }
})

test('classification: permanent signals win and unknown text is permanent', () => {
  assert.equal(classifyNpmFailure('npm error code E403\nnpm error 502 mentioned in passing'), 'permanent')
  assert.equal(classifyNpmFailure('something odd'), 'permanent')
  assert.equal(classifyNpmFailure(''), 'permanent')
})

test('npm runs with a 64 MiB output buffer, so a long publish log cannot kill it with ENOBUFS (spawnSync\'s default is 1 MiB)', () => {
  const options = npmSpawnOptions('/pkg')
  assert.equal(options.maxBuffer, 64 * 1024 * 1024)
  assert.equal(options.cwd, '/pkg')
  assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe'])
})

test('both of npm\'s streams are echoed to the job log, stdout to stdout and stderr to stderr', () => {
  const written: Array<[string, string]> = []
  const stream = (name: string) => ({ write: (text: string) => { written.push([name, text]); return true } })
  echoNpmOutput({ stdout: 'build log', stderr: 'npm notice' }, { stdout: stream('stdout'), stderr: stream('stderr') })
  assert.deepEqual(written, [['stdout', 'build log'], ['stderr', 'npm notice']])
})
