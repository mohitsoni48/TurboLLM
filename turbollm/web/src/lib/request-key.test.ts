import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestKey } from './request-key'

describe('requestKey', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('works where randomUUID does not exist (an insecure context), and differs each time', () => {
    const real = globalThis.crypto
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) })
    const keys = [requestKey(), requestKey()]
    expect(keys[0]).toMatch(/^[0-9a-f]{32}$/)
    expect(keys[0]).not.toBe(keys[1])
  })
})
