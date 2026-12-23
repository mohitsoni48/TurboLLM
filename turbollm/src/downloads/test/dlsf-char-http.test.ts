// Characterisation (downloads-safety): contract:dlsf-token-and-redirects (DLSF-C-011.1 to .3), through the
// manager's real HTTP client over loopback TLS with name routing (tls-source.ts). base: 731a03c0; runs in both
// harness modes.
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { httpGet } from '../http-get'
import { DownloadRig, HF_TOKEN, sha256 } from './test-support/download-harness'
import { fileBytes } from './test-support/source-stub'
import { TlsSource } from './test-support/tls-source'

const BODY = fileBytes(64 * 1024, 'http')
const MAX_REDIRECTS = 20

async function httpRig(t: TestContext): Promise<{ rig: DownloadRig; tls: TlsSource }> {
  const tls = new TlsSource()
  await tls.start()
  t.after(() => tls.stop())
  const rig = new DownloadRig(t, {
    repos: { 'owner/repo': [{ rfilename: 'model.gguf', bytes: BODY }] },
    get: (url, init) => httpGet(url, { ...init, ...tls.getInit() }),
  })
  rig.start()
  return { rig, tls }
}

function serveFile(tls: TlsSource, url: string): void {
  tls.route(url, (_request, response) => {
    response.writeHead(200, { 'content-length': String(BODY.length), etag: '"h1"' })
    response.end(BODY)
  })
}

/** `first` redirects to `<prefix>/1.gguf`, which redirects to `/2.gguf` ...: `hops` redirects, then the file. */
function serveRedirects(tls: TlsSource, first: string, prefix: string, hops: number): void {
  const hop = (index: number) => (index === 0 ? first : `${prefix}/${index}.gguf`)
  for (let index = 0; index < hops; index++) {
    tls.route(hop(index), (_request, response) => {
      response.writeHead(302, { location: hop(index + 1) }).end()
    })
  }
  serveFile(tls, hop(hops))
}

test('DLSF-C-011.1 a raw-address download request carries no Authorization header and asks for identity encoding (rc-001, rc-007)', async (t) => {
  const { rig, tls } = await httpRig(t)
  serveFile(tls, 'https://raw.dlsf.test/model.gguf')
  const [row] = await rig.manager.enqueue({ url: 'https://raw.dlsf.test/model.gguf' })
  const ended = await rig.waitSettled(row.id)
  assert.equal(ended.status, 'done', `${ended.status}: ${ended.error}`)
  const requests = tls.requests.filter((request) => request.host === 'raw.dlsf.test')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].authorization, undefined)
  assert.equal(requests[0].acceptEncoding, 'identity')
})

test('DLSF-C-011.2 a Hugging Face download carries the token to huggingface.co only, never to cdn-lfs.dlsf.test or a later hop (rc-002 to rc-004)', async (t) => {
  const { rig, tls } = await httpRig(t)
  tls.route('https://huggingface.co/owner/repo/resolve/main/model.gguf', (_request, response) => {
    response.writeHead(302, { location: 'https://cdn-lfs.dlsf.test/repos/model.gguf' }).end()
  })
  tls.route('https://cdn-lfs.dlsf.test/repos/model.gguf', (_request, response) => {
    response.writeHead(302, { location: '/final/model.gguf' }).end()
  })
  serveFile(tls, 'https://cdn-lfs.dlsf.test/final/model.gguf')
  const [row] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'model.gguf' })
  const ended = await rig.waitSettled(row.id)
  assert.equal(ended.status, 'done', `${ended.status}: ${ended.error}`)
  assert.deepEqual(
    tls.requests.map((request) => [request.host, request.authorization ?? null]),
    [
      ['huggingface.co', `Bearer ${HF_TOKEN}`],
      ['cdn-lfs.dlsf.test', null],
      ['cdn-lfs.dlsf.test', null],
    ],
  )
  for (const request of tls.requests) assert.equal(request.acceptEncoding, 'identity')
  assert.equal(sha256(BODY), ended.sha256)
})

test('DLSF-C-011.3 a source redirecting 21 times ends the row error after 21 requests, one redirecting 20 times finishes (rc-005, rc-006)', async (t) => {
  const { rig, tls } = await httpRig(t)
  serveRedirects(tls, 'https://raw.dlsf.test/loop.gguf', 'https://raw.dlsf.test/loop', MAX_REDIRECTS + 1)
  serveRedirects(tls, 'https://raw.dlsf.test/loop20.gguf', 'https://raw.dlsf.test/loop20', MAX_REDIRECTS)
  const [tooMany] = await rig.manager.enqueue({ url: 'https://raw.dlsf.test/loop.gguf' })
  const failed = await rig.waitSettled(tooMany.id)
  assert.equal(failed.status, 'error')
  assert.equal(tls.requests.filter((request) => request.path.startsWith('/loop.gguf') || request.path.startsWith('/loop/')).length, MAX_REDIRECTS + 1)
  const [twenty] = await rig.manager.enqueue({ url: 'https://raw.dlsf.test/loop20.gguf' })
  const done = await rig.waitSettled(twenty.id)
  assert.equal(done.status, 'done', `${done.status}: ${done.error}`)
  assert.equal(tls.requests.filter((request) => request.path.startsWith('/loop20')).length, MAX_REDIRECTS + 1)
})
