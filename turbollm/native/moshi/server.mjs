import http from 'node:http'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const [worker, model, port] = process.argv.slice(2)
const device = (await readFile(join(dirname(worker), 'device'), 'utf8')).trim()
let active, busy = false, shuttingDown = false
async function preload() {
  const dir = await mkdtemp(join(tmpdir(), 'turbollm-moshi-'))
  const child = spawn(worker, [device, model, dir], { cwd: dirname(worker), windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: child.stdout })
  child.stdin.on('error', () => {})
  const finished = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Moshi worker exited with code ' + code)))
  })
  const loaded = new Promise((resolve, reject) => {
    lines.on('line', line => {
      if (line === 'MOSHI_READY') { resolve() }
      else console.error(line)
    })
    finished.then(() => reject(new Error('Moshi stopped before loading')), reject)
  })
  loaded.catch(() => {})
  const slot = { dir, child, loaded, finished }
  active = slot
  if (shuttingDown) child.kill()
  return slot
}
function json(res, code, value) {
  if (!res.destroyed) res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(value))
}
const initial = await preload()
try { await initial.loaded } catch (error) {
  await rm(initial.dir, { recursive: true, force: true })
  throw error
}
const server = http.createServer(async (req, res) => {
  if (req.headers.host !== '127.0.0.1:' + port || req.headers.origin) return json(res, 403, { error: 'Local daemon only' })
  if (req.method === 'GET' && req.url === '/health') return json(res, 200, { status: 'ok' })
  if (req.method === 'GET' && req.url === '/props') return json(res, 200, { modalities: { audio: true } })
  if (req.method === 'GET' && req.url === '/v1/models') return json(res, 200, { data: [{ id: 'default_model', architecture: { output_modalities: ['text','audio'] } }] })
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
    for await (const chunk of req) {
      size += chunk.length
      if (size > 24 * 1024 * 1024) return json(res, 413, { error: 'Recording too long' })
      chunks.push(chunk)
    }
    let data
    try { data = JSON.parse(Buffer.concat(chunks).toString()) } catch {
      return json(res, 400, { error: 'Invalid JSON' })
    }
    if (!data || typeof data.pcm !== 'string' || typeof data.instructions !== 'string')
      return json(res, 400, { error: 'Invalid audio request' })
    const pcm = Buffer.from(data.pcm, 'base64')
    if (!pcm.length || pcm.length % 2) return json(res, 400, { error: 'Invalid PCM16 recording' })
    slot = active ?? await preload()
    if (res.destroyed) { stop(); return }
    await slot.loaded
    const maxFrames = Number.isInteger(data.maxFrames) ? Math.max(1, Math.min(4096, data.maxFrames)) : 1024
    await Promise.all([writeFile(join(slot.dir,'input.pcm'), pcm), writeFile(join(slot.dir,'prompt.txt'), data.instructions), writeFile(join(slot.dir,'limit.txt'), String(maxFrames))])
    if (res.destroyed) { stop(); return }
    slot.child.stdin.write('reply\n')
    await slot.finished
    const [audio, text] = await Promise.all([readFile(join(slot.dir,'reply.pcm')), readFile(join(slot.dir,'reply.txt'),'utf8')])
    json(res, 200, { pcm: audio.toString('base64'), text })
  } catch (error) { json(res, 500, { error: String(error) }) }
  finally {
    res.off('close', stop)
    if (slot) {
      slot.child.kill()
      await slot.finished.catch(() => {})
      await rm(slot.dir, { recursive: true, force: true })
      active = undefined
    }
    busy = false
  }
})
async function shutdown() {
  shuttingDown = true
  server.close()
  const slot = active
  if (slot) {
    slot.child.kill()
    await slot.finished.catch(() => {})
    await rm(slot.dir, { recursive: true, force: true })
  }
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
server.listen(Number(port), '127.0.0.1')
