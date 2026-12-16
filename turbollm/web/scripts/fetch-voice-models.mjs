// Puts the pinned speech-detection models in web/.voice-models/ before the web build, so they ship inside
// the package and the page never downloads a model at runtime. Every file is checked against the SHA-256 in
// voice-models.json; a mismatch fails the build. Set TURBOLLM_VOICE_MODELS_CACHE to a folder to reuse
// verified copies across builds (the cache is keyed by hash, so a model bump never reads a stale copy).
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const RETRY_DELAY_MS = 2000
const ATTEMPTS = 2

export async function ensureModels({ dir, manifest, fetch, log, cacheDir }) {
  const outcome = { fetched: [], kept: [], fromCache: [] }
  mkdirSync(dir, { recursive: true })
  for (const model of manifest) {
    const how = await ensureModel(model, { dir, fetch, cacheDir })
    outcome[how].push(model.file)
    log(`voice model ${model.file}: ${how}`)
  }
  return outcome
}

async function ensureModel(model, { dir, fetch, cacheDir }) {
  const target = join(dir, model.file)
  if (holdsExpectedBytes(target, model.sha256)) return 'kept'
  if (cacheDir && restoredFromCache(model, target, cacheDir)) return 'fromCache'
  const bytes = await download(model, { target, fetch, cacheDir })
  writeAtomically(target, bytes)
  if (cacheDir) writeAtomically(cachedCopyPath(model, cacheDir), bytes)
  return 'fetched'
}

function restoredFromCache(model, target, cacheDir) {
  const cached = cachedCopyPath(model, cacheDir)
  if (!existsSync(cached)) return false
  if (!holdsExpectedBytes(cached, model.sha256)) {
    rmSync(cached, { force: true })
    return false
  }
  copyFileSync(cached, `${target}.part`)
  renameSync(`${target}.part`, target)
  return true
}

async function download(model, { target, fetch, cacheDir }) {
  const bytes = await fetchWithOneRetry(model, { target, fetch, cacheDir })
  const actual = sha256Of(bytes)
  if (actual !== model.sha256) {
    throw new Error(
      `${model.file} downloaded from ${model.url} has SHA-256 ${actual}, expected ${model.sha256}. ` +
        'The build stops rather than ship a model it cannot verify.',
    )
  }
  return bytes
}

async function fetchWithOneRetry(model, { target, fetch, cacheDir }) {
  let lastError
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      return await fetchBytes(model.url, fetch)
    } catch (error) {
      lastError = error
      if (attempt < ATTEMPTS) await sleep(RETRY_DELAY_MS)
    }
  }
  throw new Error(unreachableModelMessage(model, { target, cacheDir, cause: lastError }))
}

async function fetchBytes(url, fetch) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`)
  return Buffer.from(await response.arrayBuffer())
}

function unreachableModelMessage(model, { target, cacheDir, cause }) {
  const cacheHint = cacheDir
    ? `or at ${cachedCopyPath(model, cacheDir)}`
    : `or in a folder named by TURBOLLM_VOICE_MODELS_CACHE as ${model.sha256}-${model.file}`
  return (
    `Could not download ${model.file} from ${model.url} (${cause?.message ?? cause}). ` +
    `To build without the network, put a file with SHA-256 ${model.sha256} at ${target} ${cacheHint}.`
  )
}

function cachedCopyPath(model, cacheDir) {
  return join(cacheDir, `${model.sha256}-${model.file}`)
}

function holdsExpectedBytes(path, sha256) {
  return existsSync(path) && sha256Of(readFileSync(path)) === sha256
}

function writeAtomically(path, bytes) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(`${path}.part`, bytes)
  renameSync(`${path}.part`, path)
}

function sha256Of(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function main() {
  const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
  const manifest = JSON.parse(readFileSync(join(webRoot, 'voice-models.json'), 'utf8'))
  await ensureModels({
    dir: join(webRoot, '.voice-models'),
    manifest,
    fetch: globalThis.fetch,
    log: console.log,
    cacheDir: process.env.TURBOLLM_VOICE_MODELS_CACHE || undefined,
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
