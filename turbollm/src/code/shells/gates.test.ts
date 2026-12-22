import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TIE_GATE as GATE_FROM_ROBUST_BASH } from '../robust-bash'
import { TIE_GATE } from './gates'

test('the Windows tie gate keeps its exact text after moving out of robust-bash', () => {
  assert.equal(TIE_GATE, 'IFS= read -t 86400 -r _ 2>/dev/null || IFS= read -r _; exec </dev/null; ')
})

test('robust-bash re-exports the very gate the shell strategies use', () => {
  assert.equal(GATE_FROM_ROBUST_BASH, TIE_GATE)
})
