#!/usr/bin/env node
// The release gate over an AAB (architecture 2.3). Prints one line per failure and exits 1, or prints `ok`.
//   node android/scripts/verify-release-bundle.mjs --aab <f> --tag vX.Y.Z --pin <vulkan pin.json> --cpu-pin <cpu pin.json>
//        --bundletool <jar> (--used <codes.json> | --skip-used-check) [--rehearsal-version X.Y.Z]
//        [--expect-sha256 <aab entry>=<sha256>]...
// --used is a JSON array of every version code Play already holds. A build job has no Play access, so it passes
// --skip-used-check and the upload job (which does) must run this gate again with --used.
// --expect-sha256 states the hash an entry must have, e.g. the extracted CPU pin's libllama_server.so per ABI.
// 16 KB alignment is not checked here: check-apk-native-libs.mjs reads entry names only and has no alignment check.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertPinReady } from './fetch-engine-assets.mjs'
import { bandOf, usedCodeConflict } from './version-code.mjs'

const ABIS = ['arm64-v8a', 'x86_64']
const ARM64 = 'arm64-v8a'
const LIB = (abi, name) => `base/lib/${abi}/${name}`
const CPU_ENGINE_LIBS = [
  'libllama_server.so', 'libllama-server-impl.so', 'libllama.so', 'libllama-common.so',
  'libggml.so', 'libggml-base.so', 'libggml-cpu.so', 'libmtmd.so', 'libomp.so',
]
const ARM64_ONLY = ['libturbollm_core_llama_i8mm.so', 'libturbollm_core_llama_dotprod.so', 'libturbollm_core_llama_base.so', 'libllama_server_vk.so', 'libwhisper_server_vk.so']
const EVERY_ABI = ['libturbollm_core_node.so', 'libnode.so', 'libwhisper_server.so', ...CPU_ENGINE_LIBS]
const VULKAN_ENGINE = LIB(ARM64, 'libllama_server_vk.so')
const DAEMON_ROOT = 'base/assets/daemon/'
// The web UI's files are served to the WebView (Chromium), which parses \p{...} fine; the embedded Node never loads them.
const WEB_UI_ROOT = `${DAEMON_ROOT}dist/webdist/`
// The 2026-12-04 crash class: a backslash-p-brace regex LITERAL, which the embedded Node (no full ICU) cannot parse, so
// the module fails to load. The same escape in a string handed to new RegExp is fine: that throws a catchable error.
const UNICODE_PROPERTY_ESCAPE = /\\[pP]\{/
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const TAG_PATTERN = /^v(\d+\.\d+\.\d+)$/

function requiredEntries() {
  return [
    ...ABIS.flatMap((abi) => EVERY_ABI.map((name) => LIB(abi, name))),
    ...ARM64_ONLY.map((name) => LIB(ARM64, name)),
    `${DAEMON_ROOT}package.json`,
  ]
}

function pinFailures(pin, label) {
  try {
    assertPinReady(pin, label)
    return []
  } catch (error) {
    return [error.message]
  }
}

function versionFailures({ versionName, tag, rehearsalVersion, packageVersion, daemonPackageVersion }) {
  const tagMatch = TAG_PATTERN.exec(tag ?? '')
  const expected = rehearsalVersion ?? tagMatch?.[1]
  if (!expected) return [`tag "${tag}" is not vX.Y.Z (a rehearsal needs --rehearsal-version)`]
  return [
    versionName === expected ? null : `versionName ${versionName} != ${expected}`,
    packageVersion === expected ? null : `turbollm/package.json version ${packageVersion} != ${expected}`,
    daemonPackageVersion === expected ? null : `daemon package.json version ${daemonPackageVersion} != ${expected}`,
  ].filter(Boolean)
}

function codeFailures({ versionCode, versionName, usedCodes }) {
  const failures = []
  if (bandOf(versionCode, versionName) !== 'release') failures.push(`versionCode ${versionCode} is not in the release band of ${versionName}`)
  const conflict = usedCodeConflict(versionCode, usedCodes)
  if (conflict !== null) failures.push(`versionCode ${versionCode} is not above the already used code ${conflict}`)
  return failures
}

/** Pure: every problem with a bundle described by the inputs, as one line each. */
export function checkBundle(input) {
  const present = new Set(input.entries)
  const expected = { ...input.expectedEntrySha256, [VULKAN_ENGINE]: input.pin?.asset?.sha256 }
  const failures = [
    ...pinFailures(input.pin, 'vulkan pin').map((line) => `vulkan pin: ${line}`),
    ...pinFailures(input.cpuPin, 'cpu pin').map((line) => `cpu pin: ${line}`),
    ...versionFailures(input),
    ...codeFailures(input),
    ...requiredEntries().filter((entry) => !present.has(entry)).map((entry) => `missing ${entry}`),
  ]
  for (const [entry, sha256] of Object.entries(expected)) {
    if (!sha256 || !present.has(entry)) continue
    if (input.entrySha256[entry] !== sha256) failures.push(`${entry} sha256 ${input.entrySha256[entry]} != ${sha256}`)
  }
  for (const [path, text] of Object.entries(input.daemonJsSources)) {
    if (path.startsWith(WEB_UI_ROOT)) continue
    failures.push(...unicodePropertyLiteralFailures(path, text))
  }
  return failures
}

function unicodePropertyLiteralFailures(path, source) {
  try {
    return regexLiteralPatterns(path, source).some((pattern) => UNICODE_PROPERTY_ESCAPE.test(pattern))
      ? [`${path} contains a backslash-p-brace regex escape`]
      : []
  } catch (error) {
    return [`${path} could not be read as JavaScript: ${error.message}`]
  }
}

function regexLiteralPatterns(path, source) {
  const acorn = createRequire(join(REPO_ROOT, 'turbollm', 'package.json'))('acorn')
  const sourceType = /\.cjs$|\/node_modules\//.test(path) ? 'script' : 'module'
  const tokens = acorn.tokenizer(source, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: true })
  return [...tokens].filter((token) => token.type === acorn.tokTypes.regexp).map((token) => token.value.pattern)
}

export function parseArgs(argv) {
  const options = { expectSha256: {}, rehearsalVersion: null, skipUsedCheck: false, used: null }
  const names = { '--aab': 'aab', '--tag': 'tag', '--pin': 'pin', '--cpu-pin': 'cpuPin', '--used': 'used', '--bundletool': 'bundletool', '--rehearsal-version': 'rehearsalVersion' }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--skip-used-check') options.skipUsedCheck = true
    else if (flag === '--expect-sha256') {
      const [entry, sha256] = argv[++i].split('=')
      options.expectSha256[entry] = sha256
    } else if (names[flag]) options[names[flag]] = argv[++i]
    else throw new Error(`unknown argument ${flag}`)
  }
  for (const key of ['aab', 'tag', 'pin', 'cpuPin', 'bundletool']) if (!options[key]) throw new Error(`missing --${key.replace('cpuPin', 'cpu-pin')}`)
  if (!options.used && !options.skipUsedCheck) throw new Error('missing --used (or --skip-used-check)')
  return options
}

const sha256Of = (buffer) => createHash('sha256').update(buffer).digest('hex')

function run(command, args) {
  const result = spawnSync(command, args, { maxBuffer: 1 << 30 })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr?.toString().trim()}`)
  return result.stdout
}

const unzipList = (aab) => run('unzip', ['-Z1', aab]).toString('utf8').split('\n').filter(Boolean)
const unzipEntry = (aab, entry) => run('unzip', ['-p', aab, entry])
const manifestAttribute = (bundletool, aab, name) =>
  run('java', ['-jar', bundletool, 'dump', 'manifest', '--bundle', aab, '--xpath', `/manifest/@android:${name}`]).toString('utf8').trim()

function inputFromFiles(options) {
  const entries = unzipList(options.aab)
  const entrySha256 = {}
  for (const entry of [VULKAN_ENGINE, ...Object.keys(options.expectSha256)]) {
    if (entries.includes(entry)) entrySha256[entry] = sha256Of(unzipEntry(options.aab, entry))
  }
  const daemonJsSources = {}
  for (const entry of entries.filter((name) => name.startsWith(DAEMON_ROOT) && /\.(js|mjs|cjs)$/.test(name))) {
    daemonJsSources[entry] = unzipEntry(options.aab, entry).toString('utf8')
  }
  const daemonPackage = entries.includes(`${DAEMON_ROOT}package.json`) ? JSON.parse(unzipEntry(options.aab, `${DAEMON_ROOT}package.json`)) : {}
  return {
    entries,
    versionCode: Number(manifestAttribute(options.bundletool, options.aab, 'versionCode')),
    versionName: manifestAttribute(options.bundletool, options.aab, 'versionName'),
    tag: options.tag,
    rehearsalVersion: options.rehearsalVersion,
    packageVersion: JSON.parse(readFileSync(join(REPO_ROOT, 'turbollm', 'package.json'), 'utf8')).version,
    daemonPackageVersion: daemonPackage.version,
    entrySha256,
    expectedEntrySha256: options.expectSha256,
    daemonJsSources,
    pin: JSON.parse(readFileSync(options.pin, 'utf8')),
    cpuPin: JSON.parse(readFileSync(options.cpuPin, 'utf8')),
    usedCodes: options.skipUsedCheck ? null : JSON.parse(readFileSync(options.used, 'utf8')),
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const failures = checkBundle(inputFromFiles(parseArgs(process.argv.slice(2))))
    for (const line of failures) console.error(`FAIL ${line}`)
    if (failures.length === 0) console.log('ok')
    process.exitCode = failures.length === 0 ? 0 : 1
  } catch (error) {
    console.error(`FAIL ${error.message}`)
    process.exitCode = 1
  }
}
