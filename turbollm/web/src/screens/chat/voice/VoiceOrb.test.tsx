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

/** A 2D context that accepts every call and assignment (jsdom has none), recording the calls made (by name, and with
 *  their arguments) and the colours painted with: every fillStyle/strokeStyle assigned a string, and every gradient
 *  colour stop. */
function installCanvas() {
  const calls: string[] = []
  const drawn: { name: string; args: unknown[] }[] = []
  const colours: string[] = []
  const gradient = { addColorStop: (_offset: number, colour: string) => { colours.push(colour) } }
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return (...args: unknown[]) => {
        calls.push(key)
        drawn.push({ name: key, args })
        return key.startsWith('create') ? gradient : undefined
      }
    },
    set: (target, key: string, value) => {
      drawn.push({ name: `=` + key, args: [typeof value === 'object' ? 'gradient' : value] })
      if ((key === 'fillStyle' || key === 'strokeStyle') && typeof value === 'string') colours.push(value)
      target[key] = value
      return true
    },
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx as unknown as CanvasRenderingContext2D)
  return { calls, drawn, colours }
}

/** The theme colour (as `#rrggbb`) appears among the colours painted with. */
function paintedWith(colours: readonly string[], hex: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return colours.some((colour) => colour.startsWith(`rgba(${r}, ${g}, ${b},`))
}

/** The orb's radius in the last frame: its core is the last circle drawn. */
function lastCoreRadius(drawn: readonly { name: string; args: unknown[] }[]): number {
  const arcs = drawn.filter((call) => call.name === 'arc')
  return arcs[arcs.length - 1].args[2] as number
}

/** The red of the core's colour in the last frame: the core's gradient starts fully opaque. */
function lastCoreRed(colours: readonly string[]): number {
  const opaque = colours.filter((colour) => colour.endsWith(', 1)'))
  return Number(/rgba\((\d+)/.exec(opaque[opaque.length - 1])?.[1])
}

/** Everything drawn in the last frame (from its setTransform), numbers rounded so only a visible change shows. */
function lastFrame(drawn: readonly { name: string; args: unknown[] }[]): string[] {
  const start = drawn.map((call) => call.name).lastIndexOf('setTransform')
  const round = (arg: unknown): unknown => (typeof arg === 'number' ? Math.round(arg * 1000) / 1000 : arg)
  return drawn.slice(start).map((call) => `${call.name}(${call.args.map(round).join(', ')})`)
}

/** Frame times from `after` (exclusive) to `until` (inclusive), one every `frameMs`. */
function everyFrame(frameMs: number, after: number, until: number): number[] {
  const times: number[] = []
  for (let now = after + frameMs; now <= until; now += frameMs) times.push(now)
  return times
}

/** Runs the large orb hearing a loud user over `hearing` frame times, then its own turn to speak over `speaking`. */
function playTurns(hearing: readonly number[], speaking: readonly number[]) {
  installReducedMotion(false)
  const frames = installFrames()
  const canvas = installCanvas()
  const loud = () => analyser([0.5, -0.5])
  const { rerender, unmount } = render(<VoiceOrb size="large" label="listening" level={loud} envelope={envelope()} />)
  for (const now of hearing) act(() => frames.frame(now))
  rerender(<VoiceOrb size="large" label="speaking" level={loud} envelope={envelope()} />)
  for (const now of speaking) act(() => frames.frame(now))
  const result = { radius: lastCoreRadius(canvas.drawn), red: lastCoreRed(canvas.colours) }
  unmount()
  vi.restoreAllMocks()
  return result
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

  it('settles the same in the same time on a 60 Hz and a 144 Hz display', () => {
    const at60Hz = playTurns(everyFrame(16, 0, 336), everyFrame(16, 336, 560))
    const at144Hz = playTurns(everyFrame(7, 0, 336), everyFrame(7, 336, 560))
    expect(at144Hz.radius).toBeCloseTo(at60Hz.radius, 1)
    expect(Math.abs(at144Hz.red - at60Hz.red)).toBeLessThanOrEqual(1)
  })

  it('treats a long gap between frames (a background tab) as at most 100 ms', () => {
    // 436 ms and 1564 ms are the same point of the orb's 4 s breath, so only the level can differ.
    const hearing = everyFrame(16, 0, 336)
    const afterOneTenth = playTurns(hearing, [436])
    const afterAStall = playTurns(hearing, [1564])
    expect(afterAStall.radius).toBeCloseTo(afterOneTenth.radius, 1)
  })

  it('still draws when a theme colour is one the page must compute, such as color-mix()', () => {
    installReducedMotion(false)
    const frames = installFrames()
    const { calls } = installCanvas()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    root.style.setProperty('--accent', 'color-mix(in srgb, #c96442 80%, white)')
    render(<VoiceOrb size="large" label="speaking" level={() => null} envelope={envelope()} />)
    act(() => frames.frame(16))
    expect(calls).toContain('arc')
  })

  it('paints with the colour the browser computes for such a token', () => {
    installReducedMotion(false)
    const frames = installFrames()
    const { colours } = installCanvas()
    root.style.setProperty('--accent', 'color-mix(in srgb, #c96442 80%, white)')
    const computed = window.getComputedStyle
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) =>
      element === root ? computed(element) : ({ color: 'color(srgb 0.2 0.4 0.6)' } as CSSStyleDeclaration))
    render(<VoiceOrb size="large" label="speaking" level={() => null} envelope={envelope()} />)
    act(() => frames.frame(16))
    expect(paintedWith(colours, '#336699')).toBe(true)
  })

  it('warns once, in development, when a theme colour cannot be read, and draws in its own colours', () => {
    installReducedMotion(false)
    const frames = installFrames()
    const { calls } = installCanvas()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    root.style.setProperty('--info', 'not-a-colour')
    render(<VoiceOrb size="large" label="listening" level={() => null} envelope={envelope()} />)
    render(<VoiceOrb size="small" label="listening" level={() => null} envelope={envelope()} />)
    act(() => frames.frame(16))
    expect(calls).toContain('arc')
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('asks for no frames when the browser gives it no canvas to draw on', () => {
    installReducedMotion(false)
    const frames = installFrames()
    render(<VoiceOrb size="large" label="listening" level={() => null} envelope={envelope()} />)
    expect(frames.request).not.toHaveBeenCalled()
  })

  it('with reduced motion, redraws on a theme change from the setting it already follows', async () => {
    installReducedMotion(true)
    installFrames()
    const { colours } = installCanvas()
    render(<VoiceOrb size="large" label="speaking" level={() => null} envelope={envelope()} />)
    vi.mocked(window.matchMedia).mockClear()
    colours.length = 0
    root.style.setProperty('--accent', '#112233')
    await Promise.resolve()
    expect(paintedWith(colours, '#112233')).toBe(true)
    expect(window.matchMedia).not.toHaveBeenCalled()
  })

  it.each([
    ['large', 'listening'],
    ['small', 'listening'],
    ['large', 'speaking'],
    ['large', 'thinking'],
  ] as const)('draws the same picture, call for call: %s orb, %s', (size, label) => {
    installReducedMotion(false)
    const frames = installFrames()
    const { drawn } = installCanvas()
    const speech = new TtsEnvelope(() => 0)
    speech.feed({ readingId: 'r1', kind: 'reply', state: 'start' })
    const voice = () => analyser([0.3, -0.1, 0.25, -0.4, 0.05, 0.2, -0.3, 0.1])
    render(<VoiceOrb size={size} label={label} level={voice} envelope={speech} />)
    for (const now of everyFrame(16, 0, 400)) act(() => frames.frame(now))
    expect(lastFrame(drawn)).toMatchSnapshot()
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

  it('reads the sRGB form a browser computes for color-mix()', () => {
    expect(parseColour('color(srgb 0.2 0.4 0.6)')).toEqual([51, 102, 153])
    expect(parseColour('color(srgb 1 0.5 0 / 0.5)')).toEqual([255, 127.5, 0])
  })

  it('is null for what it cannot read', () => {
    expect(parseColour('')).toBeNull()
    expect(parseColour('color-mix(in srgb, red, blue)')).toBeNull()
  })
})

// Review P4 Q-10: the orb's colour follows labelRole, as the overlay's state dot does, for every label.
describe('the orb follows whose turn it is (labelRole)', () => {
  function coreRedFor(label: 'interrupted' | 'paused' | 'thinking' | 'tool' | 'speaking' | 'listening' | 'hearing') {
    installReducedMotion(true)
    installFrames()
    const { colours } = installCanvas()
    const { unmount } = render(<VoiceOrb size="large" label={label} level={() => null} envelope={new TtsEnvelope(() => 0)} />)
    const red = lastCoreRed(colours)
    unmount()
    return red
  }

  it('interrupted is drawn as rest, like paused', () => {
    expect(coreRedFor('interrupted')).toBe(coreRedFor('paused'))
  })

  it('the labels of one role share one colour', () => {
    expect(coreRedFor('thinking')).toBe(coreRedFor('tool'))
    expect(coreRedFor('listening')).toBe(coreRedFor('hearing'))
    expect(coreRedFor('speaking')).not.toBe(coreRedFor('thinking'))
  })
})
