// The privacy checks read saved files through savedText: it must see nested files and leave the profile out.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { tmpDir } from '../tmp'
import { savedText } from './computer-harness'

test('savedText reads nested files and skips the browser profile', () => {
  const dir = tmpDir('tllm-saved-')
  mkdirSync(join(dir, 'computer', 'runs', 'r1'), { recursive: true })
  mkdirSync(join(dir, 'computer', 'profile'))
  writeFileSync(join(dir, 'computer', 'runs', 'r1', 'run.json'), 'in-the-record')
  writeFileSync(join(dir, 'computer', 'profile', 'Cookies'), 'in-the-profile')
  assert.equal(savedText(dir), 'in-the-record')
})
