// The harness's model-host stub (workflows checks.md, Harness): an HTTP server on a loopback port that the daemon
// reaches as `models.mgwf.test`. The download manager's requests go through its test seam
// (downloads.ts setDownloadGetForTests, plan section 6), which this routes: `models.mgwf.test` to the stub, any other
// host refused and recorded, so no test reaches a real host. It serves the `--models` files with byte ranges and a
// strong ETag per file version and can, per file: throttle, cut the connection after a byte count, switch to the
// `.v2` content with a new ETag, or serve the `.bad` content under the right name. It records every request.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { setDownloadGetForTests } from '../../../../downloads/downloads'
import { httpGet } from '../../../../downloads/http-get'
import { modelFiles } from './mgwf-spec'

export const MODEL_HOST = 'models.mgwf.test'

export interface ModelRequest {
  path: string
  range: string | null
  ifRange: string | null
  at: number
}

interface FileBehaviour {
  variant: '' | '.v2' | '.bad'
  bytesPerSecond: number | null
  cutAfter: number | null
}

export class ModelHost {
  readonly requests: ModelRequest[] = []
  /** Requests the daemon sent to any host other than the model host (none may reach the network). */
  readonly elsewhere: string[] = []
  private readonly behaviour = new Map<string, FileBehaviour>()
  private readonly releases = new Set<() => void>()
  private server: Server | null = null
  private port = 0

  async start(): Promise<this> {
    const server = createServer((req, res) => void this.serve(req, res))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    this.port = (server.address() as AddressInfo).port
    this.server = server
    setDownloadGetForTests((url, init) => this.route(url, init))
    return this
  }

  async stop(): Promise<void> {
    setDownloadGetForTests(httpGet)
    for (const release of this.releases) release()
    const server = this.server
    this.server = null
    if (server) {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  /** Requests for one file name. */
  requestsFor(name: string): ModelRequest[] {
    return this.requests.filter((r) => r.path === `/${name}`)
  }

  throttle(name: string, bytesPerSecond: number): this {
    this.file(name).bytesPerSecond = bytesPerSecond
    return this
  }

  /** Throttles every file. */
  throttleAll(bytesPerSecond: number): this {
    for (const name of modelNames()) this.throttle(name, bytesPerSecond)
    return this
  }

  /** Cuts the connection once after `bytes` of the file's body. */
  cutAfter(name: string, bytes: number): this {
    this.file(name).cutAfter = bytes
    return this
  }

  switchToV2(name: string): this {
    this.file(name).variant = '.v2'
    return this
  }

  serveBad(name: string): this {
    this.file(name).variant = '.bad'
    return this
  }

  /** The bytes the stub serves for a file now. */
  content(name: string): Buffer {
    return readFileSync(join(modelFiles(), `${name}${this.file(name).variant}`))
  }

  private file(name: string): FileBehaviour {
    let found = this.behaviour.get(name)
    if (!found) {
      found = { variant: '', bytesPerSecond: null, cutAfter: null }
      this.behaviour.set(name, found)
    }
    return found
  }

  private route(url: string, init: { headers: Record<string, string>; signal: AbortSignal }): Promise<Response> {
    const parsed = new URL(url)
    if (parsed.hostname !== MODEL_HOST) {
      this.elsewhere.push(url)
      return Promise.reject(Object.assign(new Error(`getaddrinfo ENOTFOUND ${parsed.hostname}`), { code: 'ENOTFOUND' }))
    }
    return fetch(`http://127.0.0.1:${this.port}${parsed.pathname}`, { headers: init.headers, signal: init.signal })
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://stub').pathname
    const header = (name: string) => {
      const value = req.headers[name]
      return typeof value === 'string' ? value : null
    }
    this.requests.push({ path, range: header('range'), ifRange: header('if-range'), at: Date.now() })
    const name = path.slice(1)
    if (!modelNames().includes(name)) {
      res.statusCode = 404
      res.end('no such model')
      return
    }
    const behaviour = this.file(name)
    const body = this.content(name)
    const etag = `"${createHash('sha256').update(body).digest('hex').slice(0, 16)}"`
    const range = /^bytes=(\d+)-$/.exec(header('range') ?? '')
    const ifRange = header('if-range')
    const from = range && (ifRange === null || ifRange === etag) ? Number(range[1]) : 0
    res.setHeader('ETag', etag)
    res.setHeader('Accept-Ranges', 'bytes')
    if (from > 0) {
      res.statusCode = 206
      res.setHeader('Content-Range', `bytes ${from}-${body.length - 1}/${body.length}`)
    }
    res.setHeader('Content-Length', String(body.length - from))
    await this.stream(res, body.subarray(from), behaviour)
  }

  private async stream(res: ServerResponse, body: Buffer, behaviour: FileBehaviour): Promise<void> {
    const chunk = 65_536
    let sent = 0
    while (sent < body.length && !res.destroyed) {
      if (behaviour.cutAfter !== null && sent >= behaviour.cutAfter) {
        behaviour.cutAfter = null
        await this.pause(CUT_SETTLE_MS)
        res.socket?.destroy()
        return
      }
      const end = Math.min(body.length, sent + chunk, behaviour.cutAfter ?? Number.POSITIVE_INFINITY)
      const piece = body.subarray(sent, end)
      if (end === behaviour.cutAfter) await flushed(res, piece)
      else res.write(piece)
      const written = end - sent
      sent = end
      if (behaviour.bytesPerSecond) await this.pause((written / behaviour.bytesPerSecond) * 1000)
    }
    if (!res.destroyed) res.end()
  }

  private pause(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.releases.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.releases.add(done)
    })
  }
}

/** How long a cut response waits, after its last bytes reached the kernel, for the client to read them before the
 *  socket is destroyed: a destroyed socket drops unsent bytes, and a fetch body that errors discards chunks it has
 *  queued but not yet handed out, so the cut must come after a known prefix has arrived. */
const CUT_SETTLE_MS = 300

/** Writes the last `bytes` before a cut and resolves once they have been handed to the socket (the write callback),
 *  so the destroy that follows cannot drop them. */
function flushed(res: ServerResponse, bytes: Buffer): Promise<void> {
  return new Promise<void>((resolve) => {
    res.write(bytes, () => resolve())
  })
}

/** Every model file name of the test manifests. */
export function modelNames(): string[] {
  return [
    'mgwf_base_xl.safetensors',
    'mgwf_edit_xl.safetensors',
    'mgwf_detail_lora.safetensors',
    'mgwf_t2v_1b.safetensors',
    'mgwf_i2v_14b.safetensors',
    'mgwf_umt5_text.safetensors',
    'mgwf_video_vae.safetensors',
    'mgwf_clip_vision.safetensors',
  ]
}
