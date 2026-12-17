// Supervisor for one-shot moshi.cpp workers. Usage:
//   node server.mjs <port> <model> <worker> [workerArgs...]
// The worker runs as `<worker> [workerArgs...] <model>`; production passes the moshi-worker binary and its device,
// tests pass `node fake-worker.mjs`. The recording, persona and reply travel over the worker's stdin and stdout
// (protocol in worker.cpp), so a turn never writes the user's voice or text to disk, and a killed supervisor or
// worker leaves nothing behind.
import http from 'node:http'
import { spawn } from 'node:child_process'

// Keep in step with worker.cpp, which sizes the model's context from the same numbers.
const LIMITS = { recordingSeconds: 30, personaBytes: 200, replyFrames: 250 }
const RECORDING_BYTES = LIMITS.recordingSeconds * 24000 * 2
const BODY_BYTES = Math.ceil(RECORDING_BYTES / 3) * 4 + 64 * 1024

const [port, model, worker, ...workerArgs] = process.argv.slice(2)
let active, busy = false, shuttingDown = false, lastIdleRestart = 0
/** Settles once the last turn's worker has exited and the next one is starting. The busy flag is cleared as soon as a
 *  reply is sent, so a client that sends its next turn straight away waits here instead of getting a 409. */
let settled = Promise.resolve()
/** A loaded worker that dies while idle (out of memory, a crash) is replaced at once, at most once per this window, so a
 *  worker that keeps dying does not respawn in a loop: the next request then starts one and reports its error. */
const IDLE_RESTART_MS = 30_000

/** Splits the worker's stdout into the MOSHI_READY line and one MOSHI_REPLY frame. Other lines before the reply are
 *  logged to stderr so they reach the engine log. The worker keeps its protocol on a stdout of its own and sends library
 *  output to stderr, but a marker is still found at the end of a line, so stray output without a newline before it
 *  cannot corrupt a header. */
function readWorker(stdout, onReady) {
  let buf = Buffer.alloc(0), ready = false, header = null
  return new Promise((resolve, reject) => {
    stdout.on('data', chunk => {
      buf = Buffer.concat([buf, chunk])
      for (;;) {
        if (header) {
          if (buf.length < header.pcm + header.text) return
          resolve({ pcm: buf.subarray(0, header.pcm), text: buf.subarray(header.pcm, header.pcm + header.text).toString('utf8') })
          return
        }
        const nl = buf.indexOf(10)
        if (nl < 0) return
        const line = buf.subarray(0, nl).toString('utf8').replace(/\r$/, '')
        buf = buf.subarray(nl + 1)
        const m = /MOSHI_REPLY (\d+) (\d+)$/.exec(line)
        const stray = m ? line.slice(0, m.index) : line.endsWith('MOSHI_READY') ? line.slice(0, -'MOSHI_READY'.length) : line
        if (stray) console.error(stray)
        if (line.endsWith('MOSHI_READY') && !ready) { ready = true; onReady() }
        else if (m && ready) header = { pcm: Number(m[1]), text: Number(m[2]) }
      }
    })
    stdout.on('error', reject)
  })
}

function preload() {
  const child = spawn(worker, [...workerArgs, model], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  child.stdin.on('error', () => {})
  let markReady
  const ready = new Promise(resolve => { markReady = resolve })
  const reply = readWorker(child.stdout, () => markReady())
  const finished = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Moshi worker exited with code ' + code)))
  })
  const loaded = Promise.race([ready, finished.then(() => { throw new Error('Moshi stopped before loading') })])
  const result = Promise.race([reply, finished.then(() => { throw new Error('Moshi exited without a reply') })])
  loaded.catch(() => {})
  result.catch(() => {})
  const slot = { child, loaded, finished, result, inTurn: false }
  let wasReady = false
  ready.then(() => { wasReady = true })
  child.once('close', code => {
    if (active !== slot || slot.inTurn || shuttingDown) return
    active = undefined
    if (!wasReady) return
    console.error(`Moshi worker exited while idle (code ${code})`)
    if (Date.now() - lastIdleRestart < IDLE_RESTART_MS) return
    lastIdleRestart = Date.now()
    preloadNext()
  })
  active = slot
  if (shuttingDown) child.kill()
  return slot
}

/** Starts the next worker so the model is in memory before the next turn. A failure is logged, and the next request
 *  starts a fresh worker and reports that worker's own error. */
function preloadNext() {
  if (shuttingDown) return
  const slot = preload()
  slot.loaded.catch(error => {
    console.error(String(error))
    if (active === slot) active = undefined
  })
}

function json(res, code, value) {
  if (!res.destroyed && !res.headersSent) res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(value))
}

const initial = preload()
await initial.loaded

const server = http.createServer(async (req, res) => {
  if (req.headers.host !== '127.0.0.1:' + port || req.headers.origin) return json(res, 403, { error: 'Local daemon only' })
  if (req.method === 'GET' && req.url === '/health') return json(res, 200, { status: 'ok' })
  if (req.method === 'GET' && req.url === '/props') return json(res, 200, { modalities: { audio: true } })
  if (req.method === 'GET' && req.url === '/v1/models') return json(res, 200, { data: [{ id: 'default_model', architecture: { output_modalities: ['text', 'audio'] } }] })
  if (req.method !== 'POST' || req.url !== '/audio-reply' || req.headers['content-type'] !== 'application/json')
    return json(res, 404, { error: 'This engine accepts recorded audio.' })
  if (busy) return json(res, 409, { error: 'A recorded turn is already running.' })
  busy = true
  let slot
  const stop = () => slot?.child.kill()
  res.on('close', stop)
  try {
    let size = 0
    const chunks = []
    // An oversize body is read to the end and dropped, not cut off: cutting it resets the socket, and the client then
    // sees a connection error instead of the message.
    for await (const chunk of req) {
      size += chunk.length
      if (size <= BODY_BYTES) chunks.push(chunk)
    }
    if (size > BODY_BYTES) return json(res, 413, { error: tooLong })
    let data
    try { data = JSON.parse(Buffer.concat(chunks).toString()) } catch {
      return json(res, 400, { error: 'Invalid JSON' })
    }
    if (!data || typeof data.pcm !== 'string' || typeof data.persona !== 'string')
      return json(res, 400, { error: 'Invalid audio request' })
    const persona = Buffer.from(data.persona, 'utf8')
    if (persona.length > LIMITS.personaBytes) return json(res, 400, { error: `The persona is limited to ${LIMITS.personaBytes} bytes.` })
    const pcm = Buffer.from(data.pcm, 'base64')
    if (!pcm.length || pcm.length % 2) return json(res, 400, { error: 'Invalid PCM16 recording' })
    if (pcm.length > RECORDING_BYTES) return json(res, 413, { error: tooLong })
    const maxFrames = Number.isInteger(data.maxFrames) ? Math.max(1, Math.min(LIMITS.replyFrames, data.maxFrames)) : LIMITS.replyFrames
    await settled
    slot = active ?? preload()
    slot.inTurn = true
    await slot.loaded
    if (res.destroyed) return
    slot.child.stdin.write(`reply ${persona.length} ${pcm.length} ${maxFrames}\n`)
    slot.child.stdin.write(persona)
    slot.child.stdin.write(pcm)
    const reply = await slot.result
    json(res, 200, { pcm: reply.pcm.toString('base64'), text: reply.text })
  } catch (error) { json(res, 500, { error: String(error) }) }
  finally {
    res.off('close', stop)
    let release = () => {}
    if (slot) settled = new Promise(resolve => { release = resolve })
    busy = false
    if (slot) {
      slot.child.kill()
      await slot.finished.catch(() => {})
      if (active === slot) active = undefined
      preloadNext()
      release()
    }
  }
})
const tooLong = `Recording too long: PersonaPlex turns are limited to ${LIMITS.recordingSeconds} seconds. Record a shorter message.`

async function shutdown() {
  shuttingDown = true
  server.close()
  const slot = active
  if (slot) {
    slot.child.kill()
    await slot.finished.catch(() => {})
  }
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
server.listen(Number(port), '127.0.0.1', () => console.error('MOSHI_SERVER_LISTENING ' + port))
