// TLS source (downloads-safety harness): one loopback HTTPS server answering as every origin a model
// download names (`huggingface.co`, `*.dlsf.test`), with a test certificate authority generated per run
// with openssl into a temporary folder (never committed, DLSF-SF-8). It records every request's host,
// path, `Authorization`, `Range` and `Accept-Encoding`.
//
// Name routing ("net-capture"): while armed, the process's global HTTPS and HTTP agents connect every
// request to this server, keeping the URL's host as the TLS server name and `Host` header, and trust
// the test authority. Candidate builds also take the test-only `connect` and `ca` options of
// `httpGet` (plan section 5.1); `getInit()` returns both. A lookup of any routed name through `dns`
// fails, so a request that escaped the routing can never reach a real host.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { connect as tlsConnect } from 'node:tls'
import { createServer, type Server } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpDir } from '../../../test-support/tmp'
import { writeBytes } from './download-harness'

const require = createRequire(import.meta.url)

export const ROUTED_HOSTS = ['huggingface.co', 'cdn-lfs.dlsf.test', 'raw.dlsf.test', 'other.dlsf.test', 'models.dlsf.test']

export interface TlsRequest {
  host: string
  path: string
  authorization: string | undefined
  acceptEncoding: string | undefined
  range: string | undefined
}

export type TlsHandler = (request: IncomingMessage, response: ServerResponse) => void

export class TlsSource {
  readonly requests: TlsRequest[] = []
  readonly ca: string
  private readonly server: Server
  private readonly handlers = new Map<string, TlsHandler>()
  private readonly restores: Array<() => void> = []
  private port = 0

  constructor() {
    const pki = makeTestPki()
    this.ca = pki.ca
    this.server = createServer({ key: pki.key, cert: pki.cert }, (request, response) => this.answer(request, response))
  }

  /** Answers `https://<host><path>` with `handler`. */
  route(url: string, handler: TlsHandler): void {
    const parsed = new URL(url)
    this.handlers.set(`${parsed.host}${parsed.pathname}`, handler)
  }

  async start(): Promise<void> {
    await new Promise<void>((ready) => this.server.listen(0, '127.0.0.1', ready))
    this.port = (this.server.address() as AddressInfo).port
    this.routeAgents()
    this.refuseLookups()
  }

  /** The test-only `httpGet` options of a candidate build. */
  getInit(): { connect: (url: URL) => { host: string; port: number }; ca: string } {
    return { connect: () => ({ host: '127.0.0.1', port: this.port }), ca: this.ca }
  }

  async stop(): Promise<void> {
    for (const restore of this.restores.splice(0).reverse()) restore()
    this.server.closeAllConnections()
    await new Promise<void>((done) => this.server.close(() => done()))
  }

  private answer(request: IncomingMessage, response: ServerResponse): void {
    const host = request.headers.host ?? ''
    const path = (request.url ?? '/').split('?')[0]
    this.requests.push({
      host,
      path,
      authorization: request.headers.authorization,
      acceptEncoding: request.headers['accept-encoding'],
      range: request.headers.range,
    })
    const handler = this.handlers.get(`${host}${path}`)
    if (!handler) {
      response.writeHead(404).end()
      return
    }
    handler(request, response)
  }

  private routeAgents(): void {
    const https = require('https') as { globalAgent: { createConnection: unknown } }
    const original = https.globalAgent.createConnection
    https.globalAgent.createConnection = (options: { servername?: string; host?: string }) =>
      tlsConnect({ host: '127.0.0.1', port: this.port, servername: options.servername ?? options.host, ca: this.ca })
    this.restores.push(() => {
      https.globalAgent.createConnection = original
    })
  }

  private refuseLookups(): void {
    const dns = require('dns') as { lookup: (...args: unknown[]) => unknown }
    const original = dns.lookup
    dns.lookup = (...args: unknown[]) => {
      const host = String(args[0])
      if (ROUTED_HOSTS.some((routed) => host === routed || host.endsWith('.dlsf.test'))) {
        throw new Error(`test name routing: ${host} must never be looked up`)
      }
      return original(...args)
    }
    this.restores.push(() => {
      dns.lookup = original
    })
  }
}

/** A test CA and a leaf for every routed host, made with openssl into a temporary folder. */
function makeTestPki(): { ca: string; key: string; cert: string } {
  const dir = tmpDir('dlsf-pki-')
  const at = (name: string) => join(dir, name)
  const openssl = (...args: string[]) => execFileSync('openssl', args, { stdio: 'pipe' })
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', at('ca.key'), '-out', at('ca.pem'), '-days', '2', '-subj', '/CN=dlsf test ca')
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', at('leaf.key'), '-out', at('leaf.csr'), '-subj', '/CN=huggingface.co')
  const names = ['huggingface.co', '*.dlsf.test'].map((name, index) => `DNS.${index + 1} = ${name}`).join('\n')
  writeBytes(at('leaf.ext'), Buffer.from(`subjectAltName = @alt\n[alt]\n${names}\n`))
  openssl('x509', '-req', '-in', at('leaf.csr'), '-CA', at('ca.pem'), '-CAkey', at('ca.key'), '-CAcreateserial', '-out', at('leaf.pem'), '-days', '2', '-extfile', at('leaf.ext'))
  return { ca: readFileSync(at('ca.pem'), 'utf8'), key: readFileSync(at('leaf.key'), 'utf8'), cert: readFileSync(at('leaf.pem'), 'utf8') }
}
