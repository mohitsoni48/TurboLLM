// A single-use download address is spent no later than its last byte goes out: a client that has every byte must not be
// able to use it again while the server is still reading towards the end of the file.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { onLastByte } from '../http/stored-file-answer'

function chunks(...values: number[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const value of values) controller.enqueue(Uint8Array.of(value))
      controller.close()
    },
  })
}

test('the last chunk is handed on only after the delivery was noted', async () => {
  let spent = false
  const reader = onLastByte(chunks(1, 2), 2, () => { spent = true }).getReader()
  assert.deepEqual((await reader.read()).value, Uint8Array.of(1))
  assert.deepEqual((await reader.read()).value, Uint8Array.of(2))
  assert.equal(spent, true)
  assert.equal((await reader.read()).done, true)
})

test('a reader that cancels before the last chunk spends nothing; an empty body ends and spends', async () => {
  let spent = 0
  const reader = onLastByte(chunks(1, 2, 3, 4), 4, () => { spent++ }).getReader()
  await reader.read()
  await reader.cancel()
  assert.equal(spent, 0)
  assert.equal((await onLastByte(chunks(), 0, () => { spent++ }).getReader().read()).done, true)
  assert.equal(spent, 1)
})

test('a cancel during a read in flight spends nothing, and nothing is read before it is asked for', async () => {
  let spent = 0
  let pulls = 0
  const stuck = new ReadableStream<Uint8Array>({ pull: () => { pulls++; return new Promise(() => {}) } }, { highWaterMark: 0 })
  const body = onLastByte(stuck, 4, () => { spent++ })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(pulls, 0)
  const reader = body.getReader()
  const read = reader.read()
  await new Promise((resolve) => setImmediate(resolve))
  await reader.cancel()
  await read
  assert.equal(spent, 0)
})
