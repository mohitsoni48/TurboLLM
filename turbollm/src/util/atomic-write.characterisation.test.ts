// TSUP-C-033.2 characterisation (contract:tsup-atomic-bytes, step 2): what the atomic writer stores for text today.
// Committed before the writer learns to take bytes; it must pass before and after that change.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { tmpDir } from '../test-support/tmp'
import { writeFileAtomicSync } from './atomic-write'

const TEXTS: { name: string; text: string }[] = [
  { name: 'empty text', text: '' },
  { name: 'ASCII text', text: '{"model":"fake","size":3}\n' },
  { name: 'multi-byte text', text: 'zoë 日本 🙂' },
]

const OWNER_ONLY = 0o600

function storedBytes(file: string): Buffer {
  return readFileSync(file)
}

for (const { name, text } of TEXTS) {
  test(`TSUP-C-033.2 characterisation: ${name} is stored as its UTF-8 bytes`, () => {
    const dir = tmpDir('tsup-atomic-text-')
    const file = join(dir, 'state.txt')
    writeFileAtomicSync(file, text)
    assert.deepEqual(storedBytes(file), Buffer.from(text, 'utf8'))
    assert.deepEqual(readdirSync(dir), ['state.txt'])
  })
}

test('TSUP-C-033.2 characterisation: a text over an existing file replaces its bytes', () => {
  const dir = tmpDir('tsup-atomic-text-')
  const file = join(dir, 'state.txt')
  writeFileAtomicSync(file, 'a longer first version of the file')
  writeFileAtomicSync(file, 'zoë')
  assert.deepEqual(storedBytes(file), Buffer.from('zoë', 'utf8'))
  assert.deepEqual(readdirSync(dir), ['state.txt'])
})

test('TSUP-C-033.2 characterisation: a text written with mode 0o600 on a new file is owner-only', { skip: process.platform === 'win32' }, () => {
  const dir = tmpDir('tsup-atomic-text-')
  const file = join(dir, 'secret.json')
  writeFileAtomicSync(file, '{"token":"t"}', { mode: OWNER_ONLY })
  assert.deepEqual(storedBytes(file), Buffer.from('{"token":"t"}', 'utf8'))
  assert.equal(statSync(file).mode & 0o777, OWNER_ONLY)
})
