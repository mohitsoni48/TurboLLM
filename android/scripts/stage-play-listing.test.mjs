// Tests for the argument handling of scripts/stage-play-listing.mjs:
//   node --test scripts/stage-play-listing.test.mjs
// The staging itself (parsing listing-copy.md, copying the graphics) runs in a Gradle build with the real listing.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'

import { parseArgs } from './stage-play-listing.mjs'

test('a missing source directory is an error that names the Gradle property', () => {
  assert.throws(() => parseArgs([]), /playListingDir/)
})

test('an empty source directory argument is treated as missing', () => {
  assert.throws(() => parseArgs(['']), /playListingDir/)
})

test('the first argument is the source directory, resolved to an absolute path', () => {
  assert.equal(parseArgs(['some/listing']).assetsDir, resolve('some/listing'))
})
