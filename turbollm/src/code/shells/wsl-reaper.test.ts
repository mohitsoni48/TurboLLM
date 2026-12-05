import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KILL_TOKEN_RE, newKillToken } from './wsl-reaper'

test('a kill token is 16 lowercase hex digits and fresh each time', () => {
  const first = newKillToken()
  assert.match(first, KILL_TOKEN_RE)
  assert.notEqual(newKillToken(), first)
})

test('the kill token pattern refuses anything a shell could read as more than a word', () => {
  for (const bad of ['zz', '0123456789ABCDEF', '0123456789abcdef0', '0123456789abcde', '0123456789abcde;']) {
    assert.doesNotMatch(bad, KILL_TOKEN_RE)
  }
})
