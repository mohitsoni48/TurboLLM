import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RESERVE_MB, chooseSttDevice, type DeviceInput } from './whisper-device'

const MODEL_MB = 300
const NEED = MODEL_MB + RESERVE_MB

/** A managed CPU build with its GPU build beside it, the option on, no failure, and plenty of room. */
function input(over: Partial<DeviceInput> = {}): DeviceInput {
  return {
    gpuSetting: true,
    server: { source: 'managed', gpuPath: '/data/whisper/server-gpu/whisper-server' },
    gpuFailure: null,
    memory: 'dedicated',
    freeVramMb: 8000,
    modelVramMb: MODEL_MB,
    ...over,
  }
}

test('the reserve left for the chat engine is 256 MB', () => {
  assert.equal(RESERVE_MB, 256)
})

test('the GPU option off runs on the CPU, before anything else is looked at', () => {
  const choice = chooseSttDevice(input({ gpuSetting: false, gpuFailure: 'it crashed', freeVramMb: 0 }))
  assert.deepEqual(choice, { device: 'cpu', reason: 'gpu_off', freeVramMb: 0, needMb: NEED, memory: 'dedicated' })
})

test('a managed or bundled server without a GPU build runs on the CPU, even with VRAM unknown', () => {
  for (const source of ['managed', 'bundled'] as const) {
    const choice = chooseSttDevice(input({ server: { source }, freeVramMb: null }))
    assert.deepEqual(choice, { device: 'cpu', reason: 'no_gpu_build', freeVramMb: null, needMb: NEED, memory: 'dedicated' }, source)
  }
})

test('a GPU build that failed this session runs on the CPU, even with room', () => {
  const choice = chooseSttDevice(input({ gpuFailure: 'The GPU build could not use the GPU.' }))
  assert.deepEqual(choice, { device: 'cpu', reason: 'gpu_failed', freeVramMb: 8000, needMb: NEED, memory: 'dedicated' })
})

test('no VRAM reading tries the GPU', () => {
  assert.deepEqual(chooseSttDevice(input({ freeVramMb: null })), { device: 'gpu', reason: 'vram_unknown', freeVramMb: null, needMb: NEED, memory: 'dedicated' })
})

test('free VRAM below the model plus the reserve runs on the CPU', () => {
  assert.deepEqual(chooseSttDevice(input({ freeVramMb: 30 })), { device: 'cpu', reason: 'not_enough_vram', freeVramMb: 30, needMb: NEED, memory: 'dedicated' })
})

test('free VRAM equal to the need is room; one MB less is not', () => {
  assert.equal(chooseSttDevice(input({ freeVramMb: NEED })).device, 'gpu')
  assert.equal(chooseSttDevice(input({ freeVramMb: NEED })).reason, 'ok')
  assert.deepEqual(chooseSttDevice(input({ freeVramMb: NEED - 1 })), { device: 'cpu', reason: 'not_enough_vram', freeVramMb: NEED - 1, needMb: NEED, memory: 'dedicated' })
})

test('enough free VRAM runs on the GPU', () => {
  assert.deepEqual(chooseSttDevice(input()), { device: 'gpu', reason: 'ok', freeVramMb: 8000, needMb: NEED, memory: 'dedicated' })
})

test('a custom or system binary with no GPU path is asked: it goes to the GPU and its run reports the truth', () => {
  for (const source of ['custom', 'system'] as const) {
    assert.deepEqual(chooseSttDevice(input({ server: { source }, freeVramMb: null })), { device: 'gpu', reason: 'vram_unknown', freeVramMb: null, needMb: NEED, memory: 'dedicated' }, source)
    assert.deepEqual(chooseSttDevice(input({ server: { source } })), { device: 'gpu', reason: 'ok', freeVramMb: 8000, needMb: NEED, memory: 'dedicated' }, source)
  }
})

test('a GPU that shares system memory runs whisper on it with no free-memory check, and reports no free figure', () => {
  assert.deepEqual(chooseSttDevice(input({ memory: 'shared', freeVramMb: null })), { device: 'gpu', reason: 'ok', freeVramMb: null, needMb: NEED, memory: 'shared' })
  assert.deepEqual(chooseSttDevice(input({ memory: 'shared', freeVramMb: 30 })), { device: 'gpu', reason: 'ok', freeVramMb: null, needMb: NEED, memory: 'shared' })
})

test('on shared memory the option off, no GPU build and a GPU failure still keep whisper on the CPU', () => {
  const shared = { memory: 'shared' as const, freeVramMb: null }
  assert.deepEqual(chooseSttDevice(input({ ...shared, gpuSetting: false })).reason, 'gpu_off')
  assert.deepEqual(chooseSttDevice(input({ ...shared, server: { source: 'managed' } })).reason, 'no_gpu_build')
  assert.deepEqual(chooseSttDevice(input({ ...shared, gpuFailure: 'it crashed' })).reason, 'gpu_failed')
  assert.equal(chooseSttDevice(input({ ...shared, gpuFailure: 'it crashed' })).device, 'cpu')
})

test('an unknown memory kind is judged as dedicated memory is', () => {
  assert.deepEqual(chooseSttDevice(input({ memory: null, freeVramMb: 30 })), { device: 'cpu', reason: 'not_enough_vram', freeVramMb: 30, needMb: NEED, memory: null })
  assert.deepEqual(chooseSttDevice(input({ memory: null, freeVramMb: null })), { device: 'gpu', reason: 'vram_unknown', freeVramMb: null, needMb: NEED, memory: null })
})
