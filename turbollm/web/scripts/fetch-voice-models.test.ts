import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { tmpDir } from '../../src/test-support/tmp'
import { ensureModels } from './fetch-voice-models.mjs'

const MODEL_BYTES = Buffer.from('pretend onnx model bytes')
const MODEL = {
  file: 'silero_vad.onnx',
  url: 'https://models.example/silero_vad.onnx',
  sha256: sha256Of(MODEL_BYTES),
  bytes: MODEL_BYTES.length,
  license: 'MIT',
}

function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

type FakeFetch = ((url: string) => Promise<Response>) & { calls: string[] }

function fetchAnswering(...responses: Array<() => Response>): FakeFetch {
  const calls: string[] = []
  const fake = async (url: string) => {
    calls.push(url)
    const next = responses[Math.min(calls.length - 1, responses.length - 1)]
    return next()
  }
  return Object.assign(fake, { calls })
}

const serveModel = () => new Response(MODEL_BYTES)
const serveOutage = () => new Response('unavailable', { status: 503 })

function freshFolders() {
  const root = tmpDir('voice-models-')
  return { dir: join(root, 'models'), cacheDir: join(root, 'cache') }
}

function run(dir: string, fetch: FakeFetch, cacheDir?: string) {
  return ensureModels({ dir, manifest: [MODEL], fetch, log: () => {}, cacheDir })
}

function cachedCopyPath(cacheDir: string): string {
  return join(cacheDir, `${MODEL.sha256}-${MODEL.file}`)
}

function writeModelFile(path: string, bytes: Buffer): void {
  writeFileSync(path, bytes)
}

test('a missing model is downloaded, checked and written in place', async () => {
  const { dir } = freshFolders()
  const fetch = fetchAnswering(serveModel)

  const result = await run(dir, fetch)

  assert.deepEqual(result, { fetched: [MODEL.file], kept: [], fromCache: [] })
  assert.deepEqual(fetch.calls, [MODEL.url])
  assert.deepEqual(readFileSync(join(dir, MODEL.file)), MODEL_BYTES)
  assert.deepEqual(readdirSync(dir), [MODEL.file])
})

test('a model already present with the right hash is kept without a download', async () => {
  const { dir } = freshFolders()
  await run(dir, fetchAnswering(serveModel))
  const fetch = fetchAnswering(serveModel)

  const result = await run(dir, fetch)

  assert.deepEqual(result, { fetched: [], kept: [MODEL.file], fromCache: [] })
  assert.deepEqual(fetch.calls, [])
})

test('a model present with the wrong hash is downloaded again', async () => {
  const { dir } = freshFolders()
  await run(dir, fetchAnswering(serveModel))
  writeModelFile(join(dir, MODEL.file), Buffer.from('corrupted'))

  const result = await run(dir, fetchAnswering(serveModel))

  assert.deepEqual(result.fetched, [MODEL.file])
  assert.deepEqual(readFileSync(join(dir, MODEL.file)), MODEL_BYTES)
})

test('downloaded bytes with the wrong hash fail the build and leave no file behind', async () => {
  const { dir } = freshFolders()
  const fetch = fetchAnswering(() => new Response('tampered bytes'))

  await assert.rejects(run(dir, fetch), new RegExp(MODEL.sha256))

  assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], [])
})

test('a non-200 answer fails with the URL in the message', async () => {
  const { dir } = freshFolders()

  await assert.rejects(run(dir, fetchAnswering(serveOutage)), (error: Error) =>
    error.message.includes(MODEL.url),
  )
})

test('a good cached copy is copied in and the network is never used', async () => {
  const { dir, cacheDir } = freshFolders()
  await run(join(dir, 'seed'), fetchAnswering(serveModel), cacheDir)
  const fetch = fetchAnswering(serveModel)

  const result = await run(dir, fetch, cacheDir)

  assert.deepEqual(result, { fetched: [], kept: [], fromCache: [MODEL.file] })
  assert.deepEqual(fetch.calls, [])
  assert.deepEqual(readFileSync(join(dir, MODEL.file)), MODEL_BYTES)
})

test('a cached copy with the wrong hash is deleted and the model is downloaded', async () => {
  const { dir, cacheDir } = freshFolders()
  await run(join(dir, 'seed'), fetchAnswering(serveModel), cacheDir)
  writeModelFile(cachedCopyPath(cacheDir), Buffer.from('rotten cache'))
  const fetch = fetchAnswering(serveModel)

  const result = await run(dir, fetch, cacheDir)

  assert.deepEqual(result.fetched, [MODEL.file])
  assert.deepEqual(fetch.calls, [MODEL.url])
  assert.deepEqual(readFileSync(cachedCopyPath(cacheDir)), MODEL_BYTES)
})

test('a download with a cache folder set also fills the cache, keyed by hash', async () => {
  const { dir, cacheDir } = freshFolders()

  await run(dir, fetchAnswering(serveModel), cacheDir)

  assert.deepEqual(readFileSync(cachedCopyPath(cacheDir)), MODEL_BYTES)
  assert.deepEqual(readdirSync(cacheDir), [`${MODEL.sha256}-${MODEL.file}`])
})

test('a failed first attempt is retried once and the second succeeds', async () => {
  const { dir } = freshFolders()
  const fetch = fetchAnswering(serveOutage, serveModel)

  const result = await run(dir, fetch)

  assert.deepEqual(result.fetched, [MODEL.file])
  assert.equal(fetch.calls.length, 2)
})

test('two failed attempts name the file, URL, SHA-256 and the folders to supply it in', async () => {
  const { dir, cacheDir } = freshFolders()
  const fetch = fetchAnswering(serveOutage)

  await assert.rejects(run(dir, fetch, cacheDir), (error: Error) => {
    for (const expected of [MODEL.file, MODEL.url, MODEL.sha256, dir, cacheDir]) {
      assert.ok(error.message.includes(expected), `message names ${expected}: ${error.message}`)
    }
    return true
  })
  assert.equal(fetch.calls.length, 2)
})
