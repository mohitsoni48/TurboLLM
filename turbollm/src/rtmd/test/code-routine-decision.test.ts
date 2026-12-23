// flow:rtmd-code-routine-decision (RTMD-C-005.9). Replacing an exported function in the module production calls it
// from needs node:test module mocks, which only a process started with --experimental-test-module-mocks has, so the
// flow runs in code-routine-decision.probe.ts in a child process and this test judges its result.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const TSX_LOADER = join(dirname(createRequire(import.meta.url).resolve('tsx/package.json')), 'dist', 'loader.mjs')
/** Long enough for the child's daemon boot and four scripted turns. */
const CHILD_DEADLINE_MS = 120_000

test('RTMD-C-005.9 flow:rtmd-code-routine-decision: with the decision replaced by a refusing one, send and continue answer the routine call as refused; restored, both author it', () => {
  const child = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--import', TSX_LOADER, '--test', '--test-reporter=tap', join(HERE, 'code-routine-decision.probe.ts')], {
    encoding: 'utf8',
    // Without the parent's test-runner context, so the child reports to its own output and exit status.
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'NODE_TEST_CONTEXT')),
    timeout: CHILD_DEADLINE_MS,
  })
  const failure = child.stdout.split('\n').find((line) => /^\s*(error|message):/.test(line)) ?? child.stderr.split('\n').find((line) => line.trim()) ?? ''
  assert.equal(child.status, 0, `the flow failed: ${failure.trim()}`)
})
