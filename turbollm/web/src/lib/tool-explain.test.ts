import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALWAYS_ASK_TOOLS, READ_FOLDER_FILE, describeToolCall, friendlyName } from './tool-explain'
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

test('friendlyName: read_folder_file reads as "Read folder file" (GitHub #341)', () => {
  assert.equal(friendlyName('read_folder_file'), 'Read folder file')
  assert.equal(friendlyName('web_search'), 'web search')
})

test('describeToolCall: read_folder_file names the file, and the starting line past the first', () => {
  assert.equal(describeToolCall('read_folder_file', { name: 'spec.md' }), 'Read "spec.md" from this chat\'s folder')
  assert.equal(describeToolCall('read_folder_file', { name: 'spec.md', offset: 1 }), 'Read "spec.md" from this chat\'s folder')
  assert.equal(
    describeToolCall('read_folder_file', { name: 'spec.md', offset: 401 }),
    'Read "spec.md" from this chat\'s folder, from line 401',
  )
})

test('READ_FOLDER_FILE is the daemon\'s tool name, the one place the web spells it', () => {
  assert.equal(READ_FOLDER_FILE, 'read_folder_file')
})

test('read_folder_file asks by the usual policy, not before every call', () => {
  assert.equal(ALWAYS_ASK_TOOLS.has('read_folder_file'), false)
})

// The approval bar offers Allow once only for these, and the daemon refuses a standing approval for them: a tool the
// daemon asks about before every call must never get Always Allow buttons here (GitHub #52).
test('ALWAYS_ASK_TOOLS is the same set as in the daemon (tool-policy.ts)', () => {
  assert.deepEqual([...ALWAYS_ASK_TOOLS].sort(), [...DAEMON_ALWAYS_ASK_TOOLS].sort())
})
