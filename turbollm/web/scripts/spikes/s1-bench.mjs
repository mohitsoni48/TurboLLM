// Spike S1 (plan P2-3 and P2-11, architecture §5 S1). Not shipped, not under src/. Run from turbollm/web after the
// models are fetched (node scripts/fetch-voice-models.mjs).
//
// S1a:  node scripts/spikes/s1-bench.mjs
//   each model's tensor names, shapes and types, then their speed on onnxruntime-web's single-threaded WASM backend:
//   Silero per 32 ms frame (2,000 frames) and Smart Turn per inference (50 random 80 x 800 log-mel inputs).
// S1b, in three steps (the middle one is Python: transformers' WhisperFeatureExtractor + onnxruntime, the reference
// Smart Turn's own inference.py uses):
//   ../node_modules/.bin/tsx scripts/spikes/s1-bench.mjs inputs <dir>     the 50 audio windows, as <dir>/inputs.json
//   python -I scripts/spikes/s1b-reference.py <dir>                          writes <dir>/reference.json + features.f32
//   ../node_modules/.bin/tsx scripts/spikes/s1-bench.mjs s1b <dir>        compares and times, prints the S1b report
// (tsx because S1b imports the product's whisper-features.ts.) <dir> is a scratch folder; no audio is copied there.
import { readFileSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import * as ort from 'onnxruntime-web'

const WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const MODELS = join(WEB_ROOT, '.voice-models')
const SILERO_FRAMES = 2000
const SILERO_WINDOW = 512
const SILERO_CONTEXT = 64
const SMART_TURN_RUNS = 50
const MEL_BINS = 80
const MEL_FRAMES = 800
const WARMUP_RUNS = 5
const UNKNOWN_DIMENSION = 4294967295
const BUDGET_MS = { silero: 3, smartTurn: 250 }

ort.env.wasm.numThreads = 1
ort.env.wasm.proxy = false

const report = []
const say = (line = '') => report.push(line)

async function main() {
  const [step, dir] = process.argv.slice(2)
  if (step === 'inputs') return writeInputs(dir)
  if (step === 's1b') return s1b(dir)
  return s1a()
}

async function s1a() {
  say(`# S1a: tensor names and speed`)
  say()
  say(`- Machine: ${cpus()[0].model.trim()}, Node ${process.version}, ${process.platform}/${process.arch}`)
  say(`- onnxruntime-web ${ort.env.versions?.web ?? '?'}, backend wasm, numThreads ${ort.env.wasm.numThreads}`)
  say(`- Warm-up: ${WARMUP_RUNS} runs per model, excluded from the timings`)
  const silero = await openSession('silero_vad.onnx')
  const smartTurn = await openSession('smart-turn-v3.onnx')
  describeTensors('silero_vad.onnx', silero)
  describeTensors('smart-turn-v3.onnx', smartTurn)
  const sileroTimes = await timeSilero(silero)
  const smartTurnTimes = await timeSmartTurn(smartTurn)
  printSpeedTable(sileroTimes, smartTurnTimes)
  console.log(report.join('\n'))
}

async function openSession(file) {
  const bytes = readFileSync(join(MODELS, file))
  return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
}

function describeTensors(file, session) {
  say()
  say(`## ${file}`)
  say()
  say('| Direction | Name | Type | Shape |')
  say('|---|---|---|---|')
  for (const meta of session.inputMetadata) say(tensorRow('input', meta))
  for (const meta of session.outputMetadata) say(tensorRow('output', meta))
}

function tensorRow(direction, meta) {
  const shape = meta.isTensor ? `[${meta.shape.map(dimension).join(', ')}]` : 'n/a'
  return `| ${direction} | \`${meta.name}\` | ${meta.isTensor ? meta.type : 'non-tensor'} | ${shape} |`
}

// ORT reports a dynamic dimension as a symbol name, or as -1 read back as an unsigned 32-bit number.
function dimension(d) {
  return typeof d === 'number' && (d < 0 || d === UNKNOWN_DIMENSION) ? '?' : String(d)
}

async function timeSilero(session) {
  let state = new ort.Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128])
  const sampleRate = new ort.Tensor('int64', BigInt64Array.from([16000n]), [])
  const runOnce = async () => {
    const input = new ort.Tensor('float32', noise(SILERO_CONTEXT + SILERO_WINDOW, 0.1), [1, SILERO_CONTEXT + SILERO_WINDOW])
    const out = await session.run({ input, state, sr: sampleRate })
    state = out.stateN
  }
  return timeRuns(runOnce, SILERO_FRAMES)
}

async function timeSmartTurn(session) {
  const [inputName] = session.inputNames
  const outputs = []
  const runOnce = async () => {
    const features = new ort.Tensor('float32', noise(MEL_BINS * MEL_FRAMES, 1), [1, MEL_BINS, MEL_FRAMES])
    const out = await session.run({ [inputName]: features })
    outputs.push(out[session.outputNames[0]].data[0])
  }
  const times = await timeRuns(runOnce, SMART_TURN_RUNS)
  say()
  say(`Smart Turn output on random features: min ${Math.min(...outputs).toFixed(4)}, max ${Math.max(...outputs).toFixed(4)} ` +
    '(inside [0, 1] means the graph already applies the sigmoid).')
  return times
}

async function timeRuns(runOnce, count) {
  for (let i = 0; i < WARMUP_RUNS; i++) await runOnce()
  const times = []
  for (let i = 0; i < count; i++) {
    const start = performance.now()
    await runOnce()
    times.push(performance.now() - start)
  }
  return times
}

function printSpeedTable(sileroTimes, smartTurnTimes) {
  say()
  say('## Speed (single-thread WASM, dev box)')
  say()
  say('| Model | Runs | p50 ms | p95 ms | max ms | Budget p95 ms | Pass |')
  say('|---|---|---|---|---|---|---|')
  say(speedRow('Silero per 32 ms frame', sileroTimes, BUDGET_MS.silero))
  say(speedRow('Smart Turn per inference (80 x 800)', smartTurnTimes, BUDGET_MS.smartTurn))
}

function speedRow(label, times, budget) {
  const p95 = percentile(times, 95)
  const cells = [times.length, percentile(times, 50), p95, Math.max(...times)].map(formatCell)
  return `| ${label} | ${cells.join(' | ')} | ${budget} | ${p95 <= budget ? 'yes' : 'NO'} |`
}

function percentile(values, pct) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil((pct / 100) * sorted.length) - 1)]
}

function formatCell(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function noise(length, amplitude) {
  return Float32Array.from({ length }, () => (Math.random() * 2 - 1) * amplitude)
}

const FIXTURES = join(WEB_ROOT, 'test-fixtures', 'voice')
const RATE = 16000
const PARITY_CLIPS = 10
const MEL_TOLERANCE = 1e-3
const TURN_COMPLETE = 0.5
const FEATURE_WARMUP_RUNS = 3
const ASSISTANT_CUTS_SECONDS = [5, 10, 15]

/** The 50 windows S1b compares: every fixture clip whole, every speech clip but the long assistant one cut at half
 *  its length, and the assistant clip cut at 5, 10 and 15 s. */
function writeInputs(dir) {
  const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8'))
  const whole = manifest.map((clip) => audioWindow(clip, clip.file, null))
  const halves = manifest
    .filter((clip) => clip.labels.speech && clip.category !== 'assistant')
    .map((clip) => audioWindow(clip, `${clip.file} (first half)`, 'half'))
  const assistant = manifest.find((clip) => clip.category === 'assistant')
  const cuts = ASSISTANT_CUTS_SECONDS.map((s) => audioWindow(assistant, `${assistant.file} (first ${s} s)`, s * RATE))
  const inputs = [...whole, ...halves, ...cuts]
  writeFileSync(join(dir, 'inputs.json'), JSON.stringify(inputs, null, 2))
  console.log(`wrote ${inputs.length} windows to ${join(dir, 'inputs.json')}`)
}

function audioWindow(clip, name, end) {
  const file = join(FIXTURES, clip.file)
  const length = readWav(file).length
  const endSample = end === null ? length : end === 'half' ? Math.floor(length / 2) : Math.min(end, length)
  return { name, file, category: end === null ? clip.category : 'cut', endOfTurn: end === null ? clip.labels.endOfTurn : null, endSample }
}

/** A 16 kHz mono 16-bit PCM WAV as samples in [-1, 1), as soundfile reads it. */
function readWav(path) {
  const bytes = readFileSync(path)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let format = null
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = bytes.toString('ascii', at, at + 4)
    const size = view.getUint32(at + 4, true)
    if (id === 'fmt ') format = { channels: view.getUint16(at + 10, true), rate: view.getUint32(at + 12, true), bits: view.getUint16(at + 22, true) }
    if (id === 'data') {
      if (!format || format.channels !== 1 || format.rate !== RATE || format.bits !== 16) throw new Error(`${path}: not 16 kHz mono 16-bit`)
      return Float32Array.from({ length: size / 2 }, (_, i) => view.getInt16(at + 8 + i * 2, true) / 32768)
    }
    at += 8 + size + (size % 2)
  }
  throw new Error(`${path}: no data chunk`)
}

async function s1b(dir) {
  const { logMelFeatures } = await import('../../src/lib/voice/vad/whisper-features.ts')
  const inputs = JSON.parse(readFileSync(join(dir, 'inputs.json'), 'utf8'))
  const reference = JSON.parse(readFileSync(join(dir, 'reference.json'), 'utf8'))
  const referenceFeatures = new Float32Array(readFileSync(join(dir, 'features.f32')).buffer.slice(0))
  const session = await openSession('smart-turn-v3.onnx')
  const audioOf = (input) => readWav(input.file).subarray(0, input.endSample)
  for (let i = 0; i < FEATURE_WARMUP_RUNS; i++) await smartTurnProbability(session, logMelFeatures(audioOf(inputs[0])))
  const rows = []
  for (const [i, input] of inputs.entries()) {
    const audio = audioOf(input)
    const start = performance.now()
    const features = logMelFeatures(audio)
    const featuresMs = performance.now() - start
    const probability = await smartTurnProbability(session, features)
    const totalMs = performance.now() - start
    const expected = referenceFeatures.subarray(i * MEL_BINS * MEL_FRAMES, (i + 1) * MEL_BINS * MEL_FRAMES)
    const referenceOnWeb = await smartTurnProbability(session, expected)
    rows.push({ input, python: reference.results[i].probability, probability, referenceOnWeb, melError: maxAbsDifference(features, expected), featuresMs, totalMs })
  }
  printS1b(rows, reference)
}

async function smartTurnProbability(session, features) {
  const input = new ort.Tensor('float32', features, [1, MEL_BINS, MEL_FRAMES])
  const out = await session.run({ input_features: input })
  return out.logits.data[0]
}

function maxAbsDifference(a, b) {
  let worst = 0
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]))
  return worst
}

function printS1b(rows, reference) {
  const parity = rows.filter((r) => r.input.category !== 'nonspeech' && r.input.category !== 'cut').slice(0, PARITY_CLIPS)
  const parityError = Math.max(...parity.map((r) => r.melError))
  const allError = Math.max(...rows.map((r) => r.melError))
  const complete = (p) => p >= TURN_COMPLETE
  const agreeing = rows.filter((r) => complete(r.probability) === complete(r.python)).length
  const probabilityGap = Math.max(...rows.map((r) => Math.abs(r.probability - r.python)))
  const runtimeGap = Math.max(...rows.map((r) => Math.abs(r.referenceOnWeb - r.python)))
  const featuresP95 = percentile(rows.map((r) => r.featuresMs), 95)
  const totalP95 = percentile(rows.map((r) => r.totalMs), 95)
  const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length
  const labelled = (want) => rows.filter((r) => r.input.endOfTurn === want).map((r) => r.probability)
  const all = rows.flatMap((r) => [r.probability, r.python])
  say('# S1b: feature parity, decisions and speed')
  say()
  say(`- Machine: ${cpus()[0].model.trim()}, Node ${process.version}; onnxruntime-web ${ort.env.versions?.web ?? '?'} wasm, 1 thread`)
  say(`- Reference: transformers ${reference.transformers} WhisperFeatureExtractor + onnxruntime ${reference.onnxruntime} (CPU), as Smart Turn's inference.py`)
  say(`- Inputs: ${rows.length} windows from turbollm/web/test-fixtures/voice (see writeInputs)`)
  say()
  say('| Check | Result | Pass bar | Pass |')
  say('|---|---|---|---|')
  say(`| Mel max abs error, ${parity.length} speech clips | ${parityError.toExponential(2)} | <= 1e-3 | ${parityError <= MEL_TOLERANCE ? 'yes' : 'NO'} |`)
  say(`| Mel max abs error, all ${rows.length} windows | ${allError.toExponential(2)} | <= 1e-3 | ${allError <= MEL_TOLERANCE ? 'yes' : 'NO'} |`)
  say(`| Same complete/incomplete decision as the reference | ${agreeing} / ${rows.length} | all | ${agreeing === rows.length ? 'yes' : 'NO'} |`)
  say(`| Features p50 / p95 ms | ${formatCell(percentile(rows.map((r) => r.featuresMs), 50))} / ${formatCell(featuresP95)} | | |`)
  say(`| Features + inference p50 / p95 ms | ${formatCell(percentile(rows.map((r) => r.totalMs), 50))} / ${formatCell(totalP95)} | p95 <= 250 | ${totalP95 <= BUDGET_MS.smartTurn ? 'yes' : 'NO'} |`)
  say()
  say(`- Largest probability gap, browser pipeline vs reference: ${probabilityGap.toExponential(2)}; reference features run on onnxruntime-web vs the reference: ${runtimeGap.toExponential(2)}.`)
  say(`- Output range over all windows, both runtimes: ${Math.min(...all).toFixed(4)} to ${Math.max(...all).toFixed(4)}.`)
  say(`- Mean probability: complete clips ${mean(labelled(true)).toFixed(3)} (n=${labelled(true).length}), incomplete clips ${mean(labelled(false)).toFixed(3)} (n=${labelled(false).length}).`)
  say()
  say('| Window | Category | Reference p | Browser p | Mel error | Features ms | Total ms |')
  say('|---|---|---|---|---|---|---|')
  for (const r of rows) {
    say(`| ${r.input.name} | ${r.input.category} | ${r.python.toFixed(4)} | ${r.probability.toFixed(4)} | ${r.melError.toExponential(1)} | ${formatCell(r.featuresMs)} | ${formatCell(r.totalMs)} |`)
  }
  console.log(report.join('\n'))
}

await main()
