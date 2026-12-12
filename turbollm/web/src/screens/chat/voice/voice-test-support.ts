import { vi } from 'vitest'

/** The overlay's orb animates: no frames need to run for these tests (the shared setup already gives it no canvas). */
export function quietOrb(): void {
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
}
