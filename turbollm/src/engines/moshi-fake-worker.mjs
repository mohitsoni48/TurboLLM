// A stand-in for native/moshi/worker.cpp that speaks the same stdin/stdout protocol, for moshi-server.test.ts.
// FAKE_MODE: 'reply' (default) echoes the recording back; 'hang' never answers; 'fail' exits before MOSHI_READY.
// 'die-idle' is 'reply', except the first worker exits 50 ms after MOSHI_READY. FAKE_NOISE writes stray stdout with no
// newline before each protocol line. FAKE_SLOW_EXIT makes the worker take 500 ms to exit after its reply or a SIGTERM. FAKE_READY_MS delays MOSHI_READY. FAKE_LOG, when set, gets one JSON line per event.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const mode = process.env.FAKE_MODE || 'reply'
const log = (event) => { if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...event }) + '\n') }
const first = !process.env.FAKE_LOG || !existsSync(process.env.FAKE_LOG) || !readFileSync(process.env.FAKE_LOG, 'utf8').includes('"spawn"')
log({ event: 'spawn', args: process.argv.slice(2) })
const noise = process.env.FAKE_NOISE ? 'stray library output, no newline ' : ''
if (mode === 'fail') { console.error('fake load failure'); process.exit(3) }

let buf = Buffer.alloc(0), header = null
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk])
  if (!header) {
    const nl = buf.indexOf(10)
    if (nl < 0) return
    const [verb, persona, pcm, frames] = buf.subarray(0, nl).toString().split(' ')
    header = { verb, persona: Number(persona), pcm: Number(pcm), frames: Number(frames) }
    buf = buf.subarray(nl + 1)
  }
  if (buf.length < header.persona + header.pcm) return
  const persona = buf.subarray(0, header.persona).toString('utf8')
  const pcm = buf.subarray(header.persona, header.persona + header.pcm)
  log({ event: 'turn', persona, pcmBytes: pcm.length, frames: header.frames })
  if (mode === 'hang') return
  const text = Buffer.from(` frames=${header.frames} persona=${persona}`, 'utf8')
  process.stdout.write(`${noise}MOSHI_REPLY ${pcm.length} ${text.length}\n`)
  process.stdout.write(pcm)
  const exit = () => process.exit(0)
  if (process.env.FAKE_SLOW_EXIT) process.on('SIGTERM', () => setTimeout(exit, 500))
  process.stdout.write(text, () => (process.env.FAKE_SLOW_EXIT ? setTimeout(exit, 500) : exit()))
})
// EOF on stdin is the supervisor going away: exit like the real worker.
process.stdin.on('end', () => { log({ event: 'eof' }); process.exit(0) })
setTimeout(() => {
  process.stdout.write(`loading log line\n${noise}MOSHI_READY\n`)
  log({ event: 'ready' })
  if (mode === 'die-idle' && first) setTimeout(() => { log({ event: 'died' }); process.exit(9) }, 50)
}, Number(process.env.FAKE_READY_MS || 0))
