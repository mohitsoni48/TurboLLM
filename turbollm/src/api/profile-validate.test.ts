import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateLoadProfileFields } from './profile-validate'

function validateWithCacheRam(cacheRam: unknown): string | null {
  return validateLoadProfileFields({ ctx: 4096, cacheRam }, { requireCtx: true })
}

test('cacheRam: omitted is fine, since older clients never send it', () => {
  assert.equal(validateLoadProfileFields({ ctx: 4096 }, { requireCtx: true }), null)
})

test('cacheRam: zero, positive whole MiB values and the 32-bit int ceiling are accepted', () => {
  assert.equal(validateWithCacheRam(0), null)
  assert.equal(validateWithCacheRam(2048), null)
  assert.equal(validateWithCacheRam(2_147_483_647), null)
})

test('cacheRam: anything else is rejected before it can reach the engine command line', () => {
  for (const bad of [null, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2048', 1e21, 2_147_483_648]) {
    assert.match(String(validateWithCacheRam(bad)), /cacheRam must be a non-negative whole number/, `cacheRam=${String(bad)}`)
  }
})

test('litertLm.backend: auto, cpu and gpu are accepted; anything else is rejected', () => {
  for (const backend of ['auto', 'cpu', 'gpu']) {
    assert.equal(validateLoadProfileFields({ ctx: 4096, litertLm: { backend } }, { requireCtx: true }), null, backend)
  }
  assert.equal(validateLoadProfileFields({ ctx: 4096, litertLm: {} }, { requireCtx: true }), null)
  for (const bad of ['npu', 'GPU', 3, null]) {
    assert.match(String(validateLoadProfileFields({ ctx: 4096, litertLm: { backend: bad } }, { requireCtx: true })), /litertLm\.backend must be/, String(bad))
  }
  assert.match(String(validateLoadProfileFields({ ctx: 4096, litertLm: 'gpu' }, { requireCtx: true })), /litertLm must be a JSON object/)
})

test('validation rejects a non-string lazyMode', () => {
  for (const bad of [null, 1, true, ['on'], {}]) {
    assert.match(String(validateLoadProfileFields({ ctx: 4096, lazyMode: bad }, { requireCtx: true })), /lazyMode must be a string/, JSON.stringify(bad))
  }
  for (const ok of [undefined, '', 'on', 'auto', 'off']) {
    assert.equal(validateLoadProfileFields({ ctx: 4096, lazyMode: ok }, { requireCtx: true }), null, String(ok))
  }
})

test('nglFit and nCpuMoeFit: a non-boolean is rejected, never coerced', () => {
  assert.equal(validateLoadProfileFields({ ctx: 4096, nCpuMoeFit: 'true' }, { requireCtx: true }), 'nCpuMoeFit must be true or false.')
  assert.equal(validateLoadProfileFields({ ctx: 4096, nglFit: 1 }, { requireCtx: true }), 'nglFit must be true or false.')
  assert.equal(validateLoadProfileFields({ ctx: 4096, nglFit: null }, { requireCtx: true }), 'nglFit must be true or false.')
})

test('nglFit and nCpuMoeFit: booleans and absent keys are accepted', () => {
  assert.equal(validateLoadProfileFields({ ctx: 4096, nCpuMoeFit: false }, { requireCtx: true }), null)
  assert.equal(validateLoadProfileFields({ ctx: 4096, nglFit: true, nCpuMoeFit: true }, { requireCtx: true }), null)
  assert.equal(validateLoadProfileFields({ ctx: 4096 }, { requireCtx: true }), null)
})
