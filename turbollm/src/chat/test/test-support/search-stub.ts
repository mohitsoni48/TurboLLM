// The search stub of flow:chef-tool-args-unparseable: a loopback SearXNG endpoint (`GET /search?q=`) that records
// every query and answers no results, so a test can count the searches web_search ran without reaching a real host.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export class SearchStub {
  readonly queries: string[] = []
  private server: Server | null = null
  private port = 0

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  async start(): Promise<this> {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://stub')
      if (url.pathname === '/search') this.queries.push(url.searchParams.get('q') ?? '')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"results":[]}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    this.port = (server.address() as AddressInfo).port
    this.server = server
    return this
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) return
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
