#!/usr/bin/env node
// Downloads and verifies a pinned Android engine asset, then places it in a jniLibs directory.
//   node android/scripts/fetch-engine-assets.mjs --pin <pin.json> --jni-libs <dir> [--abi <abi>]... [--allow-unready]
//
// A pin (android/engines/<engine>/pin.json) names the llama.cpp source repo and commit, the patch files applied
// to it, and the release asset CI built from them. GPU pins describe one `.so` (`asset.file`, arm64-v8a);
// CPU pins describe one tarball per ABI (`asset.files`).
//
// A pin whose commit or sha256 is null is not ready. By default that is an error. With --allow-unready
// nothing is downloaded, `ready=false` and a `::notice::` line are printed (the first is for $GITHUB_OUTPUT),
// and the script exits 0. A sha256 mismatch is always an error.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const RELEASE_REPO = 'mohitsoni48/TurboLLM'
const GPU_ABI = 'arm64-v8a'
const COMMIT_PATTERN = /^[0-9a-f]{40}$/
const SHA256_PATTERN = /^[0-9a-f]{64}$/i

const isNullOrMatching = (value, pattern) => value === null || (typeof value === 'string' && pattern.test(value))

function assertNonEmptyString(value, field) {
  if (typeof value !== 'string' || value === '') throw new Error(`pin ${field} must be a non-empty string`)
}

function assertShaField(sha256, field) {
  if (!isNullOrMatching(sha256, SHA256_PATTERN)) throw new Error(`pin ${field} must be null or 64 hex characters`)
}

/** Validates the shape of a parsed pin and returns it. Null commit/sha256 are allowed here; see assertPinReady. */
export function parsePin(json) {
  assertNonEmptyString(json?.repo, 'repo')
  if (!isNullOrMatching(json.commit, COMMIT_PATTERN)) throw new Error('pin commit must be null or 40 lowercase hex characters')
  if (!Array.isArray(json.patches) || !json.patches.every((name) => typeof name === 'string' && name !== '')) {
    throw new Error('pin patches must be a list of patch file names')
  }
  const asset = json.asset
  assertNonEmptyString(asset?.release, 'asset.release')
  if (asset.files) {
    for (const [abi, entry] of Object.entries(asset.files)) {
      assertNonEmptyString(entry?.file, `asset.files.${abi}.file`)
      assertShaField(entry.sha256, `asset.files.${abi}.sha256`)
    }
  } else {
    assertNonEmptyString(asset.file, 'asset.file')
    assertShaField(asset.sha256, 'asset.sha256')
  }
  return json
}

/** Every null field that stops a pin from being used, as { field, release, file } entries. */
function missingFields(pin) {
  const missing = []
  const { asset } = pin
  if (pin.commit === null) missing.push({ field: 'commit' })
  if (asset.files) {
    for (const [abi, entry] of Object.entries(asset.files)) {
      if (entry.sha256 === null) missing.push({ field: `asset.files.${abi}.sha256`, file: entry.file })
    }
  } else if (asset.sha256 === null) {
    missing.push({ field: 'asset.sha256', file: asset.file })
  }
  return missing.map((entry) => ({ release: asset.release, ...entry }))
}

function describeMissing({ field, release, file }) {
  return file ? `${field} is null (restore the ${file} asset of release ${release} and record its sha256)` : `${field} is null`
}

/** Throws, naming the pin file and the first missing field, when the pin cannot be used for a release. */
export function assertPinReady(pin, pinPath) {
  const [first] = missingFields(pin)
  if (first) throw new Error(`${pinPath} is not ready: ${describeMissing(first)}`)
}

export function sha256Matches(buffer, expected) {
  if (typeof expected !== 'string') return false
  return createHash('sha256').update(buffer).digest('hex') === expected.toLowerCase()
}

/** Where an ABI's asset goes under the jniLibs directory. GPU pins ship one .so; CPU pins ship an archive. */
export function destinationFor(pin, abi, jniLibs) {
  const dir = join(jniLibs, abi)
  if (pin.asset.files) {
    if (!pin.asset.files[abi]) throw new Error(`pin has no asset for ABI ${abi}`)
    return { kind: 'archive', dir }
  }
  if (abi !== GPU_ABI) throw new Error(`pin has no asset for ABI ${abi} (only ${GPU_ABI})`)
  return { kind: 'file', dir, path: join(dir, pin.asset.file) }
}

function assetFor(pin, abi) {
  const entry = pin.asset.files ? pin.asset.files[abi] : pin.asset
  return { file: entry.file, sha256: entry.sha256 }
}

function defaultAbis(pin) {
  return pin.asset.files ? Object.keys(pin.asset.files) : [GPU_ABI]
}

/**
 * Fetches the pinned assets. `io` supplies download({release, file}) -> Buffer, writeFile(path, data),
 * extract(buffer, dir) and print(line), so tests never touch the network or disk.
 */
export async function run({ pinPath, pin, jniLibs, abis, allowUnready }, io) {
  parsePin(pin)
  const [first] = missingFields(pin)
  if (first) {
    if (!allowUnready) assertPinReady(pin, pinPath)
    io.print(`::notice::${pinPath} is not filled yet (${first.field} is null); building without this engine`)
    io.print('ready=false')
    return { exitCode: 0 }
  }
  for (const abi of abis.length > 0 ? abis : defaultAbis(pin)) {
    const destination = destinationFor(pin, abi, jniLibs)
    const { file, sha256 } = assetFor(pin, abi)
    const bytes = await io.download({ release: pin.asset.release, file })
    if (!sha256Matches(bytes, sha256)) throw new Error(`sha256 mismatch for ${file} of release ${pin.asset.release}: expected ${sha256}`)
    if (destination.kind === 'file') io.writeFile(destination.path, bytes)
    else io.extract(bytes, destination.dir)
  }
  io.print('ready=true')
  return { exitCode: 0 }
}

function scratchDir() {
  return mkdtempSync(join(tmpdir(), 'engine-asset-'))
}

function ghDownload({ release, file }) {
  const dir = scratchDir()
  try {
    const result = spawnSync('gh', ['release', 'download', release, '-p', file, '-R', RELEASE_REPO, '-D', dir], { stdio: 'inherit' })
    if (result.status !== 0) throw new Error(`gh release download ${release} ${file} failed (exit ${result.status})`)
    return readFileSync(join(dir, file))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function tarExtract(buffer, dir) {
  const scratch = scratchDir()
  try {
    mkdirSync(dir, { recursive: true })
    const archive = join(scratch, 'asset.tar.gz')
    writeFileSync(archive, buffer)
    const result = spawnSync('tar', ['-xzf', archive, '-C', dir], { stdio: 'inherit' })
    if (result.status !== 0) throw new Error(`tar extraction into ${dir} failed (exit ${result.status})`)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

const defaultIo = {
  download: ghDownload,
  extract: tarExtract,
  writeFile: (path, data) => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, data)
  },
  print: (line) => console.log(line),
}

export function parseArgs(argv) {
  const options = { pinPath: null, jniLibs: null, abis: [], allowUnready: false }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--allow-unready') options.allowUnready = true
    else if (flag === '--pin') options.pinPath = argv[++i]
    else if (flag === '--jni-libs') options.jniLibs = argv[++i]
    else if (flag === '--abi') options.abis.push(argv[++i])
    else throw new Error(`unknown argument ${flag}`)
  }
  if (!options.pinPath || !options.jniLibs) throw new Error('usage: fetch-engine-assets.mjs --pin <pin.json> --jni-libs <dir> [--abi <abi>]... [--allow-unready]')
  return options
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2))
    const pin = JSON.parse(readFileSync(options.pinPath, 'utf8'))
    const { exitCode } = await run({ ...options, pin }, defaultIo)
    process.exitCode = exitCode
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  }
}
