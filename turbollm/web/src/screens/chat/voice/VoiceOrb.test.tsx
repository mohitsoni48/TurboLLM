import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TtsEnvelope } from '../../../lib/voice/tts-envelope'
import { parseColour, VoiceOrb } from './VoiceOrb'

/** A matchMedia whose reduced-motion answer the test can change while the orb is on screen. */
function installReducedMotion(initially: boolean) {
  const listeners = new Set<() => void>()
  const query = {
    matches: initially,
    media: '(prefers-reduced-motion: reduce)',
    addEventListener: (_type: string, l: () => void) => { listeners.add(l) },
    removeEventListener: (_type: string, l: () => void) => { listeners.delete(l) },
  }
  vi.stubGlobal('matchMedia', vi.fn(() => query))
  return {
    set(on: boolean) {
      query.matches = on
      for (const l of listeners) l()
    },
    listeners,
  }
}

/** requestAnimationFrame that runs only when the test says a frame has passed. */
function installFrames() {
  let next = 1
  const pending = new Map<number, FrameRequestCallback>()
  const request = vi.fn((cb: FrameRequestCallback) => {
    const id = next++
    pending.set(id, cb)
    return id
  })
  const cancel = vi.fn((id: number) => { pending.delete(id) })
  vi.stubGlobal('requestAnimationFrame', request)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  return {
    request,
    cancel,
    pending,
    frame(now: number) {
      const due = [...pending.values()]
      pending.clear()
      for (const cb of due) cb(now)
    },
  }
}

/** A 2D context that accepts every call and assignment (jsdom has none), recording the calls made and the colours
 *  painted with: every fillStyle/strokeStyle assigned a string, and every gradient colour stop. */
function installCanvas() {
  const calls: string[] = []
  const colours: string[] = []
  const gradient = { addColorStop: (_offset: number, colour: string) => { colours.push(colour) } }
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return () => {
        calls.push(key)
        return key.startsWith('create') ? gradient : undefined
      }
    },
    set: (target, key: string, value) => {
      if ((key === 'fillStyle' || key === 'strokeStyle') && typeof value === 'string') colours.push(value)
      target[key] = value
      return true
    },
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx as unknown as CanvasRenderingContext2D)
  return { calls, colours }
}

/** The theme colour (as `#rrggbb`) appears among the colours painted with. */
function paintedWith(colours: readonly string[], hex: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return colours.some((colour) => colour.startsWith(`rgba(${r}, ${g}, ${b},`))
}

function analyser(samples: number[]): AnalyserNode {
  return {
    fftSize: samples.length,
    getFloatTimeDomainData: (out: Float32Array) => { out.set(samples.slice(0, out.length)) },
  } as unknown as AnalyserNode
}

let root: HTMLElement
beforeEach(() => {
  root = document.documentElement
  root.style.setProperty('--accent', '#c96442')
  root.style.setProperty('--info', '#5a7d9a')
  root.style.setProperty('--faint', '#6f6e69')
  root.style.setProperty('--ink', '#1a1a18')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  root.removeAttribute('style')
})

const envelope = () => new TtsEnvelope(() => 0)

describe('VoiceOrb', () => {
  it('animates frame after frame while motion is allowed, and stops when it leaves the screen', () => {
    installReducedMotion(false)
    const frames = installFrames()
    installCanvas()
    const { unmount } = render(<VoiceOrb size="large" label="listening" level={() => analyser([0.1, -0.2, 0.3, -0.1])} envelope={envelope()} />)
    expect(frames.request).toHaveBeenCalledTimes(1)
    act(() => frames.frame(16))
    act(() => frames.frame(32))
    expect(frames.request).toHaveBeenCalledTimes(3)
    unmount()
    expect(frames.cancel).toHaveBeenCalled()
    expect(frames.pending.size).toBe(0)
  })

  it('draws each frame in the theme colour of whoever has the turn', () => {
    installReducedMotion(false)
    const frames = installFrames()
    const { calls, colours } = installCanvas()
    const { rerender } = render(<VoiceOrb size="large" label="speaking" level={() => null} envelope={envelope()} />)
    act(() => frames.frame(16))
    expect(calls).toContain('clearRect')
    expect(paintedWith(colours, '#c96442')).toBe(true)
    expect(paintedWith(colours, '#5a7d9a')).toBe(false)
    colours.length = 0
    rerender(<VoiceOrb size="large" label="listening" level={() => null} envelope={envelope()} />)
    for (let now = 32; now < 2000; now += 16) act(() => frames.frame(now))
    expect(paintedWith(colours.slice(-20), '#5a7d9a')).toBe(true)
  })

  it('paints in the new colours on the first frame after the theme changes', async () => {
    installReducedMotion(false)
    const frames = installFrames()
    const { colours } = installCanvas()
    render(<VoiceOrb size="large" label="speaking" level={() => null} envelope={envelope()} />)
    act(() => frames.frame(16))
    root.style.setProperty('--accent', '#112233')
    await Promise.resolve()
    colours.length = 0
    act(() => frames.frame(32))
    expect(paintedWith(colours, '#112233')).toBe(true)
    expect(paintedWith(colours, '#c96442')).toBe(false)
  })

  it('with reduced motion, draws once more in the assistant colour when its turn to speak comes', () => {
    installReducedMotion(true)
    installFrames()
    const { colours } = installCanvas()
    const { rerender } = render(<VoiceOrb size="large" label="listening" level={() => null} envelope={envelope()} />)
    expect(paintedWith(colours, '#5a7d9a')).toBe(true)
    colours.length = 0
    rerender(<VoiceOrb size="large" label="speaking" level={() => null} envelope={envelope()} />)
    expect(paintedWith(colours, '#c96442')).toBe(true)
    expect(paintedWith(colours, '#5a7d9a')).toBe(false)
  })

  it('with reduced motion, runs no animation and shows a static orb', () => {
    installReducedMotion(true)
    const frames = installFrames()
    installCanvas()
    const { container } = render(<VoiceOrb size="large" label="thinking" level={() => null} envelope={envelope()} />)
    expect(frames.request).not.toHaveBeenCalled()
    expect(container.querySelector('.voice-orb--static')).not.toBeNull()
  })

  it('follows the reduced-motion setting while on screen, both ways', () => {
    const motion = installReducedMotion(false)
    const frames = installFrames()
    installCanvas()
    const { container } = render(<VoiceOrb size="small" label="speaking" level={() => null} envelope={envelope()} />)
    expect(frames.pending.size).toBe(1)
    act(() => motion.set(true))
    expect(frames.pending.size).toBe(0)
    expect(container.querySelector('.voice-orb--static')).not.toBeNull()
    act(() => motion.set(false))
    expect(frames.pending.size).toBe(1)
    expect(container.querySelector('.voice-orb--static')).toBeNull()
  })

  it('stops listening for the setting once it leaves the screen', () => {
    const motion = installReducedMotion(false)
    installFrames()
    installCanvas()
    const { unmount } = render(<VoiceOrb size="small" label="listening" level={() => null} envelope={envelope()} />)
    unmount()
    expect(motion.listeners.size).toBe(0)
  })

  it('keeps the canvas out of the accessibility tree and names its state for styling', () => {
    installReducedMotion(false)
    installFrames()
    installCanvas()
    const { container } = render(<VoiceOrb size="large" label="hearing" level={() => null} envelope={envelope()} />)
    expect(container.querySelector('canvas')?.getAttribute('aria-hidden')).toBe('true')
    expect(container.querySelector('[data-label="hearing"]')).not.toBeNull()
  })

  it('reads the microphone only while the user may be speaking', () => {
    installReducedMotion(false)
    const frames = installFrames()
    installCanvas()
    const level = vi.fn(() => analyser([0.5, -0.5]))
    const { rerender } = render(<VoiceOrb size="large" label="speaking" level={level} envelope={envelope()} />)
    act(() => frames.frame(16))
    expect(level).not.toHaveBeenCalled()
    rerender(<VoiceOrb size="large" label="hearing" level={level} envelope={envelope()} />)
    act(() => frames.frame(32))
    expect(level).toHaveBeenCalled()
  })
})

describe('parseColour', () => {
  it('reads the theme\'s hex and rgb colours', () => {
    expect(parseColour('#c96442')).toEqual([201, 100, 66])
    expect(parseColour(' #abc ')).toEqual([170, 187, 204])
    expect(parseColour('rgb(1, 2, 3)')).toEqual([1, 2, 3])
    expect(parseColour('rgba(1, 2, 3, 0.5)')).toEqual([1, 2, 3])
  })

  it('is null for what it cannot read', () => {
    expect(parseColour('')).toBeNull()
    expect(parseColour('color-mix(in srgb, red, blue)')).toBeNull()
  })
})
