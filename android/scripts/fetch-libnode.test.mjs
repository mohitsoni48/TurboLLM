// Tests for fetch-libnode.mjs's pure parts:  node --test scripts/fetch-libnode.test.mjs
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { tarCommand } from './fetch-libnode.mjs'

test('on Windows the tar is the system bsdtar, not whatever tar is first on PATH (Git Bash ships a GNU tar that cannot read zip)', () => {
  assert.equal(tarCommand('win32', { SystemRoot: 'C:\\Windows' }), join('C:\\Windows', 'System32', 'tar.exe'))
})

test('on Windows without SystemRoot it fails with a clear message', () => {
  assert.throws(() => tarCommand('win32', {}), /SystemRoot/)
})

test('other platforms use tar from PATH', () => {
  assert.equal(tarCommand('linux', {}), 'tar')
  assert.equal(tarCommand('darwin', {}), 'tar')
})
