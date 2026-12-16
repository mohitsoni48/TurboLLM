// ConfigStore.onUpdate: what a part of the daemon that keeps state derived from the config (the voice service's GPU
// warm-up, ADR-503 / OR-24) listens to, so a settings write reaches it without polling the store.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { tmpDir } from '../test-support/tmp'
import { ConfigStore } from './config'

const freshStore = () => ConfigStore.load(join(tmpDir('tllm-cfg-on-update-'), 'config.json'))

test('a listener hears every update, with the new config already readable', () => {
  const store = freshStore()
  const heard: boolean[] = []
  store.onUpdate(() => heard.push(store.read().speechToText.gpu))
  store.update((c) => { c.speechToText.gpu = true })
  store.update((c) => { c.speechToText.gpu = false })
  assert.deepEqual(heard, [true, false])
})

test('the returned function stops the listener', () => {
  const store = freshStore()
  let heard = 0
  const stop = store.onUpdate(() => { heard++ })
  stop()
  store.update((c) => { c.speechToText.gpu = true })
  assert.equal(heard, 0)
})

test('a listener that throws is logged, and neither the update nor the other listeners are lost', (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const store = freshStore()
  let other = 0
  store.onUpdate(() => { throw new Error('listener broke') })
  store.onUpdate(() => { other++ })
  store.update((c) => { c.speechToText.gpu = true })
  assert.equal(store.read().speechToText.gpu, true)
  assert.equal(other, 1)
  assert.equal(warn.mock.callCount(), 1)
})

test('a refused update tells nobody', () => {
  const store = freshStore()
  let heard = 0
  store.onUpdate(() => { heard++ })
  assert.throws(() => store.update((c) => { c.daemon.port = -1 }))
  assert.equal(heard, 0)
})
