// Spike S1a (plan P2-3, architecture §5 S1). Not shipped, not under src/. Prints each speech-detection model's
// tensor names, shapes and types, then times them on onnxruntime-web's single-threaded WASM backend in Node:
// Silero per 32 ms frame (2,000 frames) and Smart Turn per inference (50 random 80 x 800 log-mel inputs).
// Run from turbollm/web after the models are fetched:  node scripts/spikes/s1-bench.mjs
import { readFileSync } from 'node:fs'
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

await main()
