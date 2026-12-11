#!/usr/bin/env node
// Fetch the embedded Node runtime (nodejs-mobile) into composeApp/src/androidMain/cpp/libnode/,
// where CMake (native-lib) and jniLibs expect it. That directory is gitignored, so before this
// a fresh clone could not build at all, and nobody could say where the files on disk came from
// (PROVENANCE.md).
//
// Source: the digidem fork of nodejs-mobile, release v18.20.4 — the same Node 18.20.4 the app has
// always embedded, rebuilt with 16 KB-aligned LOAD segments. The upstream nodejs-mobile build is
// 4 KB-aligned, which Android 16 flags on every launch of a debuggable build and 16 KB-page
// devices cannot load at all; upstream's 16 KB re-release (nodejs-mobile/nodejs-mobile#155) never
// shipped. The archive is pinned by SHA-256 and every libnode.so is checked for alignment.
//
// Usage: node scripts/fetch-libnode.mjs [--force]
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const URL_ = 'https://github.com/digidem/nodejs-mobile/releases/download/v18.20.4/nodejs-mobile-v18.20.4-android.zip'
const SHA256 = '16f70c90946f24c45858fdc0943b8b8d1c0a70c153d7fd19f9a55442d1f38e26'
// Each extracted libnode.so, pinned on its own too (PROVENANCE.md): the archive hash proves the download, these prove
// the files the APK actually ships, so CI and a local build verify the same binaries.
const LIBNODE_SHA256 = {
  'arm64-v8a': '8ce0cc6d1753afbd92fc0e3656789f8af50f786a162c2f157b2b61d5e742b7a1',
  'armeabi-v7a': '182b5227b4beb7c5fd30c00f23e8432a890e66d8b8a21aa9ae23f4467f6306fc',
  x86_64: 'd0a5acb6d6deddd71d8414d89fd1cebf500c2cbedee5bed2587faeb50bbf04c5',
}

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dest = join(appRoot, 'composeApp', 'src', 'androidMain', 'cpp', 'libnode')
const stamp = join(dest, '.source')

function fail(msg) {
  console.error(`FATAL: ${msg}`)
  process.exit(1)
}

function loadAlignOk(path) {
  const b = readFileSync(path)
  const phoff = Number(b.readBigUInt64LE(32))
  const phentsize = b.readUInt16LE(54)
  for (let i = 0; i < b.readUInt16LE(56); i++) {
    const o = phoff + i * phentsize
    if (b.readUInt32LE(o) === 1 && Number(b.readBigUInt64LE(o + 48)) < 16384) return false
  }
  return true
}

/**
 * The tar that can read the zip archive. On Windows it is the system's bsdtar by absolute path: Git for Windows puts a
 * GNU tar first on PATH, and that one cannot read zip.
 */
export function tarCommand(platform, env) {
  if (platform !== 'win32') return 'tar'
  if (!env.SystemRoot) throw new Error('SystemRoot is not set, so the Windows system tar (System32\\tar.exe) cannot be located')
  return join(env.SystemRoot, 'System32', 'tar.exe')
}

async function main() {
  if (!process.argv.includes('--force') && existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === SHA256) {
    console.log('libnode already present (digidem nodejs-mobile v18.20.4)')
    process.exit(0)
  }

  console.log(`downloading ${URL_}…`)
  const res = await fetch(URL_)
  if (!res.ok) fail(`download failed: HTTP ${res.status}`)
  const zip = Buffer.from(await res.arrayBuffer())
  const got = createHash('sha256').update(zip).digest('hex')
  if (got !== SHA256) fail(`sha256 ${got} does not match the pinned ${SHA256}`)

  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  const tmp = join(dest, '..', 'libnode.zip')
  writeFileSync(tmp, zip)
  try {
    // tar reads zip archives on Windows 10+ (bsdtar) and macOS; Linux tar does not, so use unzip there.
    if (process.platform === 'linux') execFileSync('unzip', ['-q', tmp, '-d', dest], { stdio: 'inherit' })
    else execFileSync(tarCommand(process.platform, process.env), ['-xf', tmp, '-C', dest], { stdio: 'inherit' })
  } finally {
    rmSync(tmp, { force: true })
  }
  for (const [abi, want] of Object.entries(LIBNODE_SHA256)) {
    const so = join(dest, 'bin', abi, 'libnode.so')
    if (!existsSync(so)) fail(`archive has no bin/${abi}/libnode.so`)
    const got = createHash('sha256').update(readFileSync(so)).digest('hex')
    if (got !== want) fail(`bin/${abi}/libnode.so: sha256 ${got} does not match the pinned ${want}`)
    if (abi !== 'armeabi-v7a' && !loadAlignOk(so)) fail(`${so} is not 16 KB-aligned`)
  }
  writeFileSync(stamp, `${SHA256}\n`)
  console.log(`libnode installed into ${dest}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main().catch((e) => fail(e.message))
