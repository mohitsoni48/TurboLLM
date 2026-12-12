import { vi } from 'vitest'

/** The overlay's orb animates on a canvas: in jsdom there is none, and no frames need to run for these tests. */
export function quietOrb(): void {
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null)
}
