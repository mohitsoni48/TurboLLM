// Installs the pinned NSFW image classifier (media-generation/nsfw-blur, SF-1) beside the built daemon, as
// dist/nsfw/classifier.json, the model file and its licence notice, so the daemon never downloads a model at runtime.
// `npm run build` runs it after tsup (which empties dist/). Every file is checked against the SHA-256 in
// nsfw-classifier.json; a mismatch fails the build. Verified copies are kept in .nsfw-classifier/ so a rebuild does not
// download them again. To build without the network, put the files there by hand (the error names each one).
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const DOWNLOAD_DEADLINE_MS = 300_000

/** Puts every pinned file in `storeDir` (downloading what is missing or changed), then installs them in `installDir`. */
export async function installClassifier({ manifest, storeDir, installDir, fetch, log }) {
  for (const pinned of pinnedFiles(manifest)) {
    const how = await ensureStored(pinned, { storeDir, fetch })
    log(`nsfw classifier ${pinned.file}: ${how}`)
  }
  mkdirSync(installDir, { recursive: true })
  for (const pinned of pinnedFiles(manifest)) {
    copyAtomically(join(storeDir, pinned.file), join(installDir, pinned.file))
  }
  // The manifest goes in last: the daemon treats the classifier as installed only once it is there.
  writeAtomically(join(installDir, 'classifier.json'), Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`))
}

function pinnedFiles(manifest) {
  return [{ file: manifest.model, url: manifest.url, sha256: manifest.sha256 }, ...manifest.notices]
}

async function ensureStored(pinned, { storeDir, fetch }) {
  const target = join(storeDir, pinned.file)
  if (existsSync(target) && sha256Of(readFileSync(target)) === pinned.sha256) return 'kept'
  const bytes = await download(pinned, { target, fetch })
  writeAtomically(target, bytes)
  return 'fetched'
}

async function download(pinned, { target, fetch }) {
  let bytes
  try {
    const response = await fetch(pinned.url, { signal: AbortSignal.timeout(DOWNLOAD_DEADLINE_MS) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    bytes = Buffer.from(await response.arrayBuffer())
  } catch (error) {
    throw new Error(
      `Could not download ${pinned.file} from ${pinned.url} (${error.message}). ` +
        `To build without the network, put a file with SHA-256 ${pinned.sha256} at ${target}.`,
    )
  }
  const actual = sha256Of(bytes)
  if (actual !== pinned.sha256) {
    throw new Error(
      `${pinned.file} downloaded from ${pinned.url} has SHA-256 ${actual}, expected ${pinned.sha256}. ` +
        'The build stops rather than ship a classifier it cannot verify.',
    )
  }
  return bytes
}

function copyAtomically(from, to) {
  copyFileSync(from, `${to}.part`)
  renameSync(`${to}.part`, to)
}

function writeAtomically(path, bytes) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(`${path}.part`, bytes)
  renameSync(`${path}.part`, path)
}

function sha256Of(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  await installClassifier({
    manifest: JSON.parse(readFileSync(join(root, 'nsfw-classifier.json'), 'utf8')),
    storeDir: join(root, '.nsfw-classifier'),
    installDir: join(root, 'dist', 'nsfw'),
    fetch: globalThis.fetch,
    log: console.log,
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
