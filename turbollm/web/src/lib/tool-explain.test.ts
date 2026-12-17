import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALWAYS_ASK_TOOLS, describeToolCall } from './tool-explain'
import { ALWAYS_ASK_TOOLS as DAEMON_ALWAYS_ASK_TOOLS } from '../../../src/tools/tool-policy'

// Regression: a model emitting `queries: [...]` instead of the schema's `query` used to render
// as the literal string "undefined" in the tool-approval dialog. Mirrors resolveSearchQuery in
// src/tools/builtin.ts so the two can never drift apart.

test('describeToolCall: web_search reads the schema-correct singular query', () => {
  assert.equal(
    describeToolCall('web_search', { query: 'latest stable Node.js version' }),
    'Search the web for "latest stable Node.js version"',
  )
})

test('describeToolCall: web_search falls back to a plural queries array', () => {
  assert.equal(
    describeToolCall('web_search', { queries: ['latest stable Node.js version'] }),
    'Search the web for "latest stable Node.js version"',
  )
})

test('describeToolCall: web_search never renders the literal string "undefined"', () => {
  assert.equal(describeToolCall('web_search', {}), 'Search the web for ""')
})

test('describeToolCall: run_python says how much code it is; the bar shows the code itself (GitHub #52)', () => {
  assert.equal(describeToolCall('run_python', { code: 'import pandas as pd\nprint(1)' }), 'Run Python in the sandbox (2 lines)')
  assert.equal(describeToolCall('run_python', { code: 'print(1)' }), 'Run Python in the sandbox (1 line)')
})

// The approval bar offers Allow once only for these, and the daemon refuses a standing approval for them: a tool the
// daemon asks about before every call must never get Always Allow buttons here (GitHub #52).
test('ALWAYS_ASK_TOOLS is the same set as in the daemon (tool-policy.ts)', () => {
  assert.deepEqual([...ALWAYS_ASK_TOOLS].sort(), [...DAEMON_ALWAYS_ASK_TOOLS].sort())
})
