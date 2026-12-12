// The orb at the centre of a voice conversation (arch §2.10): it shows both sides of the talk. While the user may be
// speaking, a ring of their own waveform (the microphone's AnalyserNode) runs around it; while TurboLLM speaks, rings
// pulse out of it with the speaking envelope (speechSynthesis gives the page no audio to measure, tts-envelope.ts).
// While a reply is being thought out or a tool runs, arcs orbit it.
//
// Drawn on a 2D canvas, one requestAnimationFrame per frame and nothing else: no React state changes per frame, no
// layout reads in the loop. Colours come from the theme's CSS variables (--info for the user, --accent for TurboLLM,
// --faint at rest), read again when the theme changes. With reduced motion there is no loop at all: the orb is drawn
// once per state, its colour saying whose turn it is.
import { useEffect, useRef, useState } from 'react'
import { cn } from '../../../lib/utils'
import { loudness } from '../../../lib/voice/loudness'
import type { TtsEnvelope } from '../../../lib/voice/tts-envelope'
import type { VoiceLabel } from '../../../lib/voice/voice-view'

export interface VoiceOrbProps {
  size: 'large' | 'small'
  label: VoiceLabel
  /** The microphone's analyser while it is open. */
  level: () => AnalyserNode | null
  envelope: TtsEnvelope
}

const SIZE_PX = { large: 224, small: 28 } as const
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

export function VoiceOrb({ size, label, level, envelope }: VoiceOrbProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const scene = useRef<OrbScene | null>(null)
  const input = useRef<FrameInput>({ label, level, envelope })
  input.current = { label, level, envelope }
  const reduced = usePrefersReducedMotion()
  const reducedNow = useRef(reduced)
  reducedNow.current = reduced
  const px = SIZE_PX[size]

  useEffect(() => {
    if (!canvas.current) return
    const made = new OrbScene(canvas.current, size)
    scene.current = made
    return followTheme(() => {
      made.readTheme()
      if (reducedNow.current) made.drawStill(input.current.label)
    })
  }, [size])

  useEffect(() => {
    if (reduced || !scene.current?.canDraw) return
    return runFrames((now) => scene.current?.draw(now, input.current))
  }, [reduced, size])

  useEffect(() => {
    if (reduced) scene.current?.drawStill(label)
  }, [reduced, label, size])

  return (
    <div
      className={cn('voice-orb relative shrink-0', reduced && 'voice-orb--static')}
      data-label={label}
      style={{ width: px, height: px }}
    >
      <canvas ref={canvas} aria-hidden="true" className="block" style={{ width: px, height: px }} />
    </div>
  )
}

/** Whether the user asked for less motion, followed live. */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia(REDUCED_MOTION).matches)
  useEffect(() => {
    const query = window.matchMedia(REDUCED_MOTION)
    const onChange = (): void => setReduced(query.matches)
    query.addEventListener('change', onChange)
    onChange()
    return () => query.removeEventListener('change', onChange)
  }, [])
  return reduced
}

function runFrames(draw: (now: number) => void): () => void {
  let id = requestAnimationFrame(function frame(now) {
    draw(now)
    id = requestAnimationFrame(frame)
  })
  return () => cancelAnimationFrame(id)
}

/** The theme is a class (and sometimes a style) on <html>: a change there may change every colour. */
function followTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] })
  return () => observer.disconnect()
}

type Rgb = readonly [number, number, number]
/** A colour the frame loop writes into, frame after frame. */
type Channels = [number, number, number]

interface Palette {
  you: Rgb
  assistant: Rgb
  rest: Rgb
}

interface FrameInput {
  label: VoiceLabel
  level: () => AnalyserNode | null
  envelope: TtsEnvelope
}

/** PURE: a theme colour as red, green and blue, from `#rgb`, `#rrggbb`, `rgb()`, `rgba()` or `color(srgb …)` (what a
 *  browser computes for `color-mix()`); null otherwise. */
export function parseColour(value: string): Rgb | null {
  const text = value.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text)
  if (hex) return hexColour(hex[1])
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(text)
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
  const srgb = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i.exec(text)
  return srgb ? [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255] : null
}

function hexColour(digits: string): Rgb {
  const full = digits.length === 3 ? [...digits].map((d) => d + d).join('') : digits
  const channel = (i: number): number => parseInt(full.slice(2 * i, 2 * i + 2), 16)
  return [channel(0), channel(1), channel(2)]
}

/** The light theme's colours, for a theme colour that cannot be read: the orb is never left undrawn. */
const FALLBACK_PALETTE: Palette = { you: [0x5a, 0x7d, 0x9a], assistant: [0xc9, 0x64, 0x42], rest: [0x6f, 0x6e, 0x69] }

function readPalette(): Palette {
  return {
    you: themeColour('--info', FALLBACK_PALETTE.you),
    assistant: themeColour('--accent', FALLBACK_PALETTE.assistant),
    rest: themeColour('--faint', FALLBACK_PALETTE.rest),
  }
}

/** A theme colour as written when it is plain, else as the browser computes it (`color-mix()`), else `fallback`. */
function themeColour(token: string, fallback: Rgb): Rgb {
  const written = getComputedStyle(document.documentElement).getPropertyValue(token)
  const colour = parseColour(written) ?? parseColour(computedColour(`var(${token})`))
  if (colour) return colour
  warnUnreadable(token, written)
  return fallback
}

/** The colour the browser computes for `value`, read off a hidden element that holds it for a moment. */
function computedColour(value: string): string {
  const probe = document.createElement('span')
  probe.style.display = 'none'
  probe.style.color = value
  document.body.appendChild(probe)
  try {
    return getComputedStyle(probe).color
  } finally {
    probe.remove()
  }
}

const warnedUnreadable = new Set<string>()

function warnUnreadable(token: string, written: string): void {
  const what = `${token}: ${written.trim()}`
  if (!import.meta.env.DEV || warnedUnreadable.has(what)) return
  warnedUnreadable.add(what)
  console.warn(`Voice orb: the theme colour ${what} cannot be read; drawing in its own colour.`)
}

const rgba = ([r, g, b]: Rgb, alpha: number): string => `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`
/** `a` moved `t` of the way to `b`, written into `out` (the frame loop allocates nothing for its colours). */
function mixInto(out: Channels, a: Rgb, b: Rgb, t: number): Channels {
  out[0] = a[0] + (b[0] - a[0]) * t
  out[1] = a[1] + (b[1] - a[1]) * t
  out[2] = a[2] + (b[2] - a[2]) * t
  return out
}
const mix = (a: Rgb, b: Rgb, t: number): Rgb => mixInto([0, 0, 0], a, b, t)

/** Rise fast, fall slowly: how a level meter reads as alive rather than jittery. Time constants, so a 144 Hz display
 *  moves as a 60 Hz one does (these are the old per-frame 0.45 and 0.1 at 60 Hz). */
const LEVEL_ATTACK_MS = 28
const LEVEL_RELEASE_MS = 158
/** How long the core takes to change colour for a new turn (the old per-frame 0.08 at 60 Hz). */
const COLOUR_FADE_MS = 200
/** A longer gap between frames (a background tab, a stall) moves things as this much would. */
const MAX_FRAME_GAP_MS = 100

/** The share of the way to its target a value moves in `elapsedMs`, for a time constant of `timeMs`. */
const shareOfWay = (elapsedMs: number, timeMs: number): number => 1 - Math.exp(-elapsedMs / timeMs)
const follow = (current: number, target: number, elapsedMs: number): number =>
  current + (target - current) * shareOfWay(elapsedMs, target > current ? LEVEL_ATTACK_MS : LEVEL_RELEASE_MS)

const MIC_LABELS: ReadonlySet<VoiceLabel> = new Set(['listening', 'hearing'])
const WAVE_POINTS = 72
const RIPPLE_MS = 1300
const RIPPLE_EVERY_MS = 220
const RIPPLE_AT = 0.55

interface Ripple {
  born: number
  strength: number
}

/** Everything the orb remembers between frames, and how one frame is drawn. */
class OrbScene {
  private readonly ctx: CanvasRenderingContext2D | null
  private readonly px: number
  private readonly large: boolean
  private readonly dpr: number
  private palette: Palette
  /** The core's colour as shown, easing towards the turn's colour; not shown yet after a theme change. */
  private readonly colour: Channels = [0, 0, 0]
  private colourShown = false
  private readonly shape: Geometry = { centre: 0, base: 0, core: 0 }
  private mic = 0
  private voice = 0
  private lastFrameAt: number | null = null
  private readonly ripples: Ripple[] = []
  private samples: Float32Array<ArrayBuffer> = new Float32Array(0)
  /** The waveform ring's points, x then y (64-bit, so the points are exactly what they were as tuples). */
  private readonly wave = new Float64Array(WAVE_POINTS * 2)

  constructor(canvas: HTMLCanvasElement, size: 'large' | 'small') {
    this.px = SIZE_PX[size]
    this.large = size === 'large'
    this.dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(this.px * this.dpr)
    canvas.height = Math.round(this.px * this.dpr)
    this.ctx = canvas.getContext('2d')
    this.palette = readPalette()
  }

  /** Whether the browser gave it a canvas to draw on (none: no frames are worth asking for). */
  get canDraw(): boolean {
    return this.ctx !== null
  }

  readTheme(): void {
    this.palette = readPalette()
    this.colourShown = false
  }

  draw(now: number, input: FrameInput): void {
    const { ctx, palette } = this
    if (!ctx) return
    const elapsed = this.sinceLastFrame(now)
    this.mic = follow(this.mic, MIC_LABELS.has(input.label) ? this.micLevel(input.level()) : 0, elapsed)
    this.voice = follow(this.voice, input.label === 'speaking' ? input.envelope.sample(now) : 0, elapsed)
    this.easeColourTo(coreColour(input.label, palette), elapsed)
    this.spawnRipple(now)
    this.paint(ctx, palette, now, input.label)
  }

  /** One frame with nothing moving, for reduced motion. */
  drawStill(label: VoiceLabel): void {
    const { ctx, palette } = this
    if (!ctx) return
    this.mic = 0
    this.voice = 0
    this.ripples.length = 0
    this.colourShown = false
    this.easeColourTo(coreColour(label, palette), 0)
    this.paint(ctx, palette, 0, label)
  }

  private easeColourTo(target: Rgb, elapsed: number): void {
    mixInto(this.colour, this.colourShown ? this.colour : target, target, shareOfWay(elapsed, COLOUR_FADE_MS))
    this.colourShown = true
  }

  private paint(ctx: CanvasRenderingContext2D, palette: Palette, now: number, label: VoiceLabel): void {
    const { colour } = this
    const geometry = this.measure(now)
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, this.px, this.px)
    drawHalo(ctx, geometry, colour, Math.max(this.mic, this.voice))
    this.drawRipples(ctx, geometry, palette.assistant, now)
    drawSpeechRings(ctx, geometry, palette.assistant, this.voice, this.large ? 3 : 1)
    if (this.large && MIC_LABELS.has(label) && this.samples.length) drawWaveform(ctx, palette.you, this.traceWaveform(geometry), this.mic)
    if (label === 'thinking' || label === 'tool') drawOrbit(ctx, geometry, palette, now, label, this.large)
    drawCore(ctx, geometry, colour)
    if (!this.large && MIC_LABELS.has(label)) drawLevelRing(ctx, geometry, palette.you, this.mic)
  }

  /** The orb breathes slowly at rest and swells with whoever is speaking. */
  private measure(now: number): Geometry {
    const { shape } = this
    shape.centre = this.px / 2
    shape.base = this.px * (this.large ? 0.2 : 0.3)
    const breath = Math.sin((now / 1000) * Math.PI * 0.5)
    shape.core = shape.base * (1 + 0.035 * breath + 0.2 * this.mic + 0.14 * this.voice)
    return shape
  }

  /** The user's own waveform wrapped round the orb, mirrored left to right so the ring has no seam. */
  private traceWaveform(g: Geometry): Float64Array {
    const { samples, wave } = this
    const radius = g.core + g.base * 0.22
    const gain = g.base * (0.25 + 1.6 * this.mic)
    for (let i = 0; i < WAVE_POINTS; i++) {
      const mirrored = Math.min(i, WAVE_POINTS - i) / (WAVE_POINTS / 2)
      const sample = samples[Math.min(samples.length - 1, Math.floor(mirrored * (samples.length - 1)))]
      const r = radius + Math.max(-g.base * 0.4, Math.min(g.base * 0.6, sample * gain))
      const angle = (i / WAVE_POINTS) * Math.PI * 2 - Math.PI / 2
      wave[2 * i] = g.centre + r * Math.cos(angle)
      wave[2 * i + 1] = g.centre + r * Math.sin(angle)
    }
    return wave
  }

  /** Milliseconds since the frame before, at most MAX_FRAME_GAP_MS; 0 for the first frame. */
  private sinceLastFrame(now: number): number {
    const elapsed = this.lastFrameAt === null ? 0 : Math.min(MAX_FRAME_GAP_MS, Math.max(0, now - this.lastFrameAt))
    this.lastFrameAt = now
    return elapsed
  }

  /** How loud the microphone looks, 0..1 (lib/voice/loudness.ts); the waveform is kept for the ring. */
  private micLevel(analyser: AnalyserNode | null): number {
    if (!analyser) return 0
    if (this.samples.length !== analyser.fftSize) this.samples = new Float32Array(analyser.fftSize)
    analyser.getFloatTimeDomainData(this.samples)
    let sum = 0
    for (const s of this.samples) sum += s * s
    return loudness(Math.sqrt(sum / (this.samples.length || 1)))
  }

  private spawnRipple(now: number): void {
    this.forgetSpentRipples(now)
    const last = this.ripples[this.ripples.length - 1]
    if (this.voice > RIPPLE_AT && (!last || now - last.born > RIPPLE_EVERY_MS)) this.ripples.push({ born: now, strength: this.voice })
  }

  /** Drops the ripples that have finished opening out, in place. */
  private forgetSpentRipples(now: number): void {
    let kept = 0
    for (const ripple of this.ripples) if (now - ripple.born < RIPPLE_MS) this.ripples[kept++] = ripple
    this.ripples.length = kept
  }

  private drawRipples(ctx: CanvasRenderingContext2D, g: Geometry, colour: Rgb, now: number): void {
    const reach = g.base * (this.large ? 2.45 : 1.6)
    for (const ripple of this.ripples) {
      const age = (now - ripple.born) / RIPPLE_MS
      const eased = 1 - (1 - age) ** 3
      ring(ctx, g.centre, g.core + (reach - g.core) * eased, rgba(colour, (1 - age) ** 2 * 0.45 * ripple.strength), this.large ? 1.5 : 1)
    }
  }
}

interface Geometry {
  centre: number
  /** The orb's radius at rest. */
  base: number
  /** Its radius this frame. */
  core: number
}

function coreColour(label: VoiceLabel, palette: Palette): Rgb {
  switch (label) {
    case 'listening':
    case 'hearing':
      return palette.you
    case 'speaking':
      return palette.assistant
    case 'thinking':
    case 'tool':
      return mix(palette.assistant, palette.rest, 0.35)
    case 'paused':
      return palette.rest
    case 'interrupted':
      return mix(palette.assistant, palette.rest, 0.6)
  }
}

function ring(ctx: CanvasRenderingContext2D, centre: number, radius: number, stroke: string, width: number): void {
  ctx.beginPath()
  ctx.arc(centre, centre, Math.max(0, radius), 0, Math.PI * 2)
  ctx.strokeStyle = stroke
  ctx.lineWidth = width
  ctx.stroke()
}

function drawHalo(ctx: CanvasRenderingContext2D, g: Geometry, colour: Rgb, activity: number): void {
  const halo = ctx.createRadialGradient(g.centre, g.centre, g.core * 0.8, g.centre, g.centre, g.base * 2.4)
  halo.addColorStop(0, rgba(colour, 0.16 + 0.3 * activity))
  halo.addColorStop(1, rgba(colour, 0))
  ctx.fillStyle = halo
  ctx.fillRect(0, 0, g.centre * 2, g.centre * 2)
}

/** Concentric rings that open out with the assistant's voice. */
function drawSpeechRings(ctx: CanvasRenderingContext2D, g: Geometry, colour: Rgb, voice: number, count: number): void {
  if (voice < 0.02) return
  for (let i = 0; i < count; i++) {
    const radius = g.core + g.base * (0.16 + 0.14 * i) + voice * g.base * 0.22 * (1 + i * 0.5)
    ring(ctx, g.centre, radius, rgba(colour, voice * (0.6 - i * 0.16)), 2 - i * 0.45)
  }
}

/** The user's own waveform wrapped round the orb, mirrored left to right so the ring has no seam. */
function drawWaveform(ctx: CanvasRenderingContext2D, colour: Rgb, wave: Float64Array, mic: number): void {
  ctx.save()
  ctx.shadowColor = rgba(colour, 0.7)
  ctx.shadowBlur = 6 + 14 * mic
  smoothLoop(ctx, wave)
  ctx.strokeStyle = rgba(colour, 0.55 + 0.4 * mic)
  ctx.lineWidth = 1.75
  ctx.stroke()
  ctx.restore()
}

/** A closed curve through the midpoints of `wave`'s points (x then y, point after point). */
function smoothLoop(ctx: CanvasRenderingContext2D, wave: Float64Array): void {
  const points = wave.length / 2
  ctx.beginPath()
  ctx.moveTo(midpoint(wave, points - 1, 0, X), midpoint(wave, points - 1, 0, Y))
  for (let i = 0; i < points; i++) {
    const after = (i + 1) % points
    ctx.quadraticCurveTo(wave[2 * i + X], wave[2 * i + Y], midpoint(wave, i, after, X), midpoint(wave, i, after, Y))
  }
  ctx.closePath()
}

const X = 0
const Y = 1
const midpoint = (wave: Float64Array, a: number, b: number, axis: number): number => (wave[2 * a + axis] + wave[2 * b + axis]) / 2

/** Arcs circling the orb while the reply is being worked out; quicker, and in TurboLLM's colour, while a tool runs. */
function drawOrbit(ctx: CanvasRenderingContext2D, g: Geometry, palette: Palette, now: number, label: VoiceLabel, large: boolean): void {
  const tool = label === 'tool'
  const arcs = large ? 3 : 1
  const radius = g.base * (large ? 1.42 : 1.45)
  const turn = (now / 1000) * (tool ? 2.4 : 1.1)
  const colour = tool ? palette.assistant : mix(palette.assistant, palette.rest, 0.5)
  for (let i = 0; i < arcs; i++) {
    const start = turn * (i % 2 ? -1 : 1) + (i * Math.PI * 2) / arcs
    ctx.beginPath()
    ctx.arc(g.centre, g.centre, radius + i * g.base * 0.12, start, start + (tool ? 0.9 : 0.6))
    ctx.strokeStyle = rgba(colour, 0.75 - i * 0.18)
    ctx.lineWidth = large ? 2 : 1.5
    ctx.lineCap = 'round'
    ctx.stroke()
  }
}

function drawCore(ctx: CanvasRenderingContext2D, g: Geometry, colour: Rgb): void {
  const light = g.centre - g.core * 0.35
  const body = ctx.createRadialGradient(light, light, g.core * 0.1, g.centre, g.centre, g.core)
  body.addColorStop(0, rgba(colour, 1))
  body.addColorStop(0.7, rgba(colour, 0.85))
  body.addColorStop(1, rgba(colour, 0.55))
  ctx.beginPath()
  ctx.arc(g.centre, g.centre, g.core, 0, Math.PI * 2)
  ctx.fillStyle = body
  ctx.fill()
  ring(ctx, g.centre, g.core, rgba(colour, 0.9), 1)
}

/** The pill's orb is too small for a waveform: one ring opens with the user's level instead. */
function drawLevelRing(ctx: CanvasRenderingContext2D, g: Geometry, colour: Rgb, mic: number): void {
  if (mic < 0.02) return
  ring(ctx, g.centre, g.core + g.base * 0.5 * mic, rgba(colour, 0.35 + 0.5 * mic), 1.25)
}
