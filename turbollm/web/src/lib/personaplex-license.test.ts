import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PERSONAPLEX_LICENSE } from './personaplex-license'
import { PERSONAPLEX_LICENSE as DAEMON_PERSONAPLEX_LICENSE } from '../../../src/engines/personaplex-license'

test('the licence shown before moshi.cpp is installed is the daemon\'s (src/engines/personaplex-license.ts)', () => {
  assert.deepEqual(PERSONAPLEX_LICENSE, DAEMON_PERSONAPLEX_LICENSE)
})
