// The input Smart Turn v3 was trained on, computed in the browser: Whisper's 80-bin log-mel spectrogram of the last
// 8 s of 16 kHz audio, exactly as Smart Turn's own inference.py makes it with transformers' WhisperFeatureExtractor
// (chunk_length 8, do_normalize): audio shorter than 8 s is zero-padded at the start, the whole 8 s is scaled to zero
// mean and unit variance, then a 400-point STFT (hop 160, periodic Hann, reflect-padded centre), Slaney mel filters
// up to 8 kHz, log10, a floor 8 below the peak and Whisper's (x + 4) / 4.
//
// PURE: samples in, features out. 400 is not a power of two, so the FFT here is a small mixed-radix one.

export const SAMPLE_RATE = 16_000
export const WINDOW_SAMPLES = 8 * SAMPLE_RATE
export const MEL_BINS = 80
export const MEL_FRAMES = 800

const N_FFT = 400
const HOP = 160
const SPECTRUM_BINS = N_FFT / 2 + 1
const MAX_FREQUENCY = 8000
const NORMALISE_EPSILON = 1e-7
const POWER_FLOOR = 1e-10
const DYNAMIC_RANGE = 8

/** Log-mel features of the last 8 s of [samples] (16 kHz mono), row-major: MEL_BINS rows of MEL_FRAMES. */
export function logMelFeatures(samples: Float32Array): Float32Array {
  const audio = normalised(lastWindow(samples))
  const logMel = logMelSpectrogram(audio)
  return whisperScaled(logMel)
}

function lastWindow(samples: Float32Array): Float32Array {
  const window = new Float32Array(WINDOW_SAMPLES)
  const kept = samples.subarray(Math.max(0, samples.length - WINDOW_SAMPLES))
  window.set(kept, WINDOW_SAMPLES - kept.length)
  return window
}

function normalised(audio: Float32Array): Float64Array {
  let sum = 0
  for (const x of audio) sum += x
  const mean = sum / audio.length
  let squares = 0
  for (const x of audio) squares += (x - mean) ** 2
  const scale = 1 / Math.sqrt(squares / audio.length + NORMALISE_EPSILON)
  return Float64Array.from(audio, (x) => (x - mean) * scale)
}

function logMelSpectrogram(audio: Float64Array): Float32Array {
  const padded = reflectPadded(audio, N_FFT / 2)
  const logMel = new Float32Array(MEL_BINS * MEL_FRAMES)
  const frame = new Float64Array(N_FFT)
  const power = new Float64Array(SPECTRUM_BINS)
  for (let f = 0; f < MEL_FRAMES; f++) {
    for (let i = 0; i < N_FFT; i++) frame[i] = padded[f * HOP + i] * HANN[i]
    powerSpectrum(frame, power)
    for (let m = 0; m < MEL_BINS; m++) logMel[m * MEL_FRAMES + f] = Math.log10(Math.max(POWER_FLOOR, melEnergy(m, power)))
  }
  return logMel
}

/** numpy's 'reflect' padding: the edge sample is not repeated. */
function reflectPadded(audio: Float64Array, pad: number): Float64Array {
  const n = audio.length
  const padded = new Float64Array(n + 2 * pad)
  padded.set(audio, pad)
  for (let i = 1; i <= pad; i++) {
    padded[pad - i] = audio[i]
    padded[pad + n - 1 + i] = audio[n - 1 - i]
  }
  return padded
}

function whisperScaled(logMel: Float32Array): Float32Array {
  let peak = -Infinity
  for (const v of logMel) peak = Math.max(peak, v)
  const floor = peak - DYNAMIC_RANGE
  return logMel.map((v) => (Math.max(v, floor) + 4) / 4)
}

const HANN = Float64Array.from({ length: N_FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT))

const fftRe = new Float64Array(N_FFT)
const fftIm = new Float64Array(N_FFT)

function powerSpectrum(frame: Float64Array, power: Float64Array): void {
  FFT.transform(frame, fftRe, fftIm)
  for (let k = 0; k < SPECTRUM_BINS; k++) power[k] = fftRe[k] * fftRe[k] + fftIm[k] * fftIm[k]
}

/** A mel filter: its first spectrum bin and its weights from there. */
interface MelFilter {
  from: number
  weights: Float64Array
}

function melEnergy(mel: number, power: Float64Array): number {
  const { from, weights } = MEL_FILTERS[mel]
  let energy = 0
  for (let i = 0; i < weights.length; i++) energy += weights[i] * power[from + i]
  return energy
}

/** transformers' mel_filter_bank(201, 80, 0, 8000, 16000, norm='slaney', mel_scale='slaney'), kept sparse. */
function slaneyMelFilters(): MelFilter[] {
  const edges = Array.from({ length: MEL_BINS + 2 }, (_, i) => melToHertz((hertzToMel(MAX_FREQUENCY) * i) / (MEL_BINS + 1)))
  const binHertz = (k: number) => (k * MAX_FREQUENCY) / (SPECTRUM_BINS - 1)
  return Array.from({ length: MEL_BINS }, (_, m) => {
    const [low, centre, high] = [edges[m], edges[m + 1], edges[m + 2]]
    const area = 2 / (high - low)
    const all = Array.from({ length: SPECTRUM_BINS }, (_, k) => {
      const hz = binHertz(k)
      return Math.max(0, Math.min((hz - low) / (centre - low), (high - hz) / (high - centre))) * area
    })
    const from = Math.max(0, all.findIndex((w) => w > 0))
    const to = all.findLastIndex((w) => w > 0) + 1
    return { from, weights: Float64Array.from(all.slice(from, Math.max(from, to))) }
  })
}

const LINEAR_MEL_LIMIT_HZ = 1000
const LINEAR_MEL_LIMIT = 15
const LOG_MEL_STEP = 27 / Math.log(6.4)

function hertzToMel(hz: number): number {
  return hz < LINEAR_MEL_LIMIT_HZ ? (3 * hz) / 200 : LINEAR_MEL_LIMIT + Math.log(hz / LINEAR_MEL_LIMIT_HZ) * LOG_MEL_STEP
}

function melToHertz(mel: number): number {
  return mel < LINEAR_MEL_LIMIT ? (200 * mel) / 3 : LINEAR_MEL_LIMIT_HZ * Math.exp((mel - LINEAR_MEL_LIMIT) / LOG_MEL_STEP)
}

/** A complex FFT of a real input for any size whose prime factors are small (400 = 2^4 x 5^2): recursive
 *  Cooley-Tukey, one butterfly of each factor per level. */
class MixedRadixFft {
  private readonly factors: number[]
  private readonly cos: Float64Array
  private readonly sin: Float64Array
  private readonly termRe: Float64Array
  private readonly termIm: Float64Array

  constructor(private readonly size: number) {
    this.factors = primeFactors(size)
    this.cos = Float64Array.from({ length: size }, (_, e) => Math.cos((2 * Math.PI * e) / size))
    this.sin = Float64Array.from({ length: size }, (_, e) => Math.sin((2 * Math.PI * e) / size))
    const widest = Math.max(...this.factors)
    this.termRe = new Float64Array(widest)
    this.termIm = new Float64Array(widest)
  }

  transform(input: Float64Array, outRe: Float64Array, outIm: Float64Array): void {
    this.split(input, { start: 0, stride: 1, n: this.size, depth: 0 }, outRe, outIm, 0)
  }

  private split(
    input: Float64Array,
    at: { start: number; stride: number; n: number; depth: number },
    outRe: Float64Array,
    outIm: Float64Array,
    outStart: number,
  ): void {
    if (at.n === 1) {
      outRe[outStart] = input[at.start]
      outIm[outStart] = 0
      return
    }
    const radix = this.factors[at.depth]
    const m = at.n / radix
    for (let q = 0; q < radix; q++) {
      const part = { start: at.start + q * at.stride, stride: at.stride * radix, n: m, depth: at.depth + 1 }
      this.split(input, part, outRe, outIm, outStart + q * m)
    }
    this.combine(outRe, outIm, outStart, at.n, radix)
  }

  /** X[k + r m] = sum over q of W_n^(q (k + r m)) Y_q[k], with Y_q stored at [start + q m]. */
  private combine(re: Float64Array, im: Float64Array, start: number, n: number, radix: number): void {
    const m = n / radix
    const step = this.size / n
    for (let k = 0; k < m; k++) {
      for (let q = 0; q < radix; q++) {
        this.termRe[q] = re[start + q * m + k]
        this.termIm[q] = im[start + q * m + k]
      }
      for (let r = 0; r < radix; r++) {
        let sumRe = 0
        let sumIm = 0
        for (let q = 0; q < radix; q++) {
          const e = (q * (k + r * m) * step) % this.size
          const c = this.cos[e]
          const s = this.sin[e]
          sumRe += this.termRe[q] * c + this.termIm[q] * s
          sumIm += this.termIm[q] * c - this.termRe[q] * s
        }
        re[start + k + r * m] = sumRe
        im[start + k + r * m] = sumIm
      }
    }
  }
}

function primeFactors(n: number): number[] {
  const factors: number[] = []
  let rest = n
  for (let p = 2; rest > 1; p++) {
    while (rest % p === 0) {
      factors.push(p)
      rest /= p
    }
  }
  return factors
}

const FFT = new MixedRadixFft(N_FFT)
const MEL_FILTERS = slaneyMelFilters()
