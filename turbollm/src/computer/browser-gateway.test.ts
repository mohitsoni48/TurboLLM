// The controlled browser's proxy against a site that answers badly. The proxy, the app behind it and the site share
// one listener on 6997: a proxy request is forwarded back to it as an ordinary request.
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { test, type TestContext } from 'node:test'
import { serveFixtures, takeFixtureTurn } from '../test-support/tests/computer-browsers'
import { BrowserGateway } from './browser-gateway'

await takeFixtureTurn()

async function proxied(t: TestContext) {
  const fixtures = await serveFixtures({})
  if (!fixtures) return void t.skip('port 6997 is taken by something this test does not own')
  const own = { appPort: 6996, enginePorts: [], publishedHosts: [], machineNames: [] }
  const gateway = new BrowserGateway({ ownAddresses: () => own, resolver: async () => ['127.0.0.1'] }, () => 6997)
  gateway.attach(fixtures.server)
  const access = gateway.open()
  t.after(async () => {
    gateway.close()
    await fixtures.close()
  })
  const authorization = `Basic ${Buffer.from(`${access.username}:${access.password}`).toString('base64')}`
  /** The status the browser is answered with for `path` on a site, or 'hung up'. */
  const get = (path: string) => new Promise<number | 'hung up'>((resolve) => {
    const headers = { 'proxy-authorization': authorization }
    const sent = request({ host: '127.0.0.1', port: 6997, path: `http://site.test:6997${path}`, headers, agent: false }, (res) => {
      res.resume()
      resolve(res.statusCode!)
    })
    sent.on('error', () => resolve('hung up'))
    sent.setTimeout(5_000, () => sent.destroy())
    sent.end()
  })
  return { fixtures, get }
}

for (const status of ['099', '000']) {
  test(`CU-C-011.3 a site answering HTTP status ${status} fails that request and leaves TurboLLM running`, async (t) => {
    const proxy = await proxied(t)
    if (!proxy) return
    proxy.fixtures.routes['/odd'] = (res) => { res.socket!.end(`HTTP/1.1 ${status} Odd\r\nContent-Length: 0\r\n\r\n`) }
    const answered = await proxy.get('/odd')
    assert.ok(answered === 'hung up' || answered >= 500, `answered ${answered}`)
    assert.equal(await proxy.get('/next'), 200, 'the proxy no longer serves')
  })
}
