import { describe, expectTypeOf, it } from 'vitest'
import type { MessageStats } from './chat-types'

describe('MessageStats mirrors the daemon', () => {
  it('carries the heard cut of an interrupted cascade reply (ADR-500)', () => {
    expectTypeOf<MessageStats['interrupted']>().toEqualTypeOf<boolean | undefined>()
    expectTypeOf<MessageStats['heardChars']>().toEqualTypeOf<number | undefined>()
  })
})
