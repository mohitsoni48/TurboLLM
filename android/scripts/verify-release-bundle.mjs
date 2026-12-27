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
// The 2026-12-04 crash class: the embedded Node (no full ICU) cannot handle a backslash-p-brace escape with the u or v
// flag. In a regex literal the module fails to parse, try or not. In a string handed to RegExp it throws where it runs,
// which a try block can catch (research-service.ts falls back to ASCII that way); outside one, the module dies loading.
const UNICODE_PROPERTY_ESCAPE = /\\[pP]\{/
const UNICODE_FLAGS = /[uv]/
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
  failures.push(...unicodePropertyFailures(input.daemonJsSources))
  return failures
}

export function unicodePropertyFailures(daemonJsSources) {
  const nodeLoaded = Object.entries(daemonJsSources).filter(([path]) => !path.startsWith(WEB_UI_ROOT))
  if (nodeLoaded.length === 0) return []
  let acorn
  try {
    acorn = createRequire(join(REPO_ROOT, 'turbollm', 'package.json'))('acorn')
  } catch {
    return ['acorn is not installed: run npm ci in turbollm']
  }
  return nodeLoaded.flatMap(([path, source]) => fileUnicodePropertyFailures(acorn, path, source))
}

function fileUnicodePropertyFailures(acorn, path, source) {
  let program
  try {
    program = parseDaemonFile(acorn, source)
  } catch (error) {
    return [`${path} could not be read as JavaScript: ${error.message}`]
  }
  return holdsUnloadableUnicodeProperty(program) ? [`${path} contains a backslash-p-brace regex escape`] : []
}

/** As an ES module first (the daemon's own type), then as a CommonJS script, which allows legacy syntax. */
function parseDaemonFile(acorn, source) {
  const options = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true }
  try {
    return acorn.parse(source, { ...options, sourceType: 'module' })
  } catch (moduleError) {
    try {
      return acorn.parse(source, { ...options, sourceType: 'script' })
    } catch {
      throw moduleError
    }
  }
}

/** Walked with an explicit stack: a bundle's nesting can go deeper than a recursive walk's call stack. A function
 *  starts unguarded even when written inside a try block, since it may run after that block has finished. */
function holdsUnloadableUnicodeProperty(program) {
  const pending = [{ node: program, insideTry: false }]
  while (pending.length > 0) {
    const { node, insideTry } = pending.pop()
    if (isUnicodePropertyLiteral(node) || (!insideTry && isUnicodePropertyConstruction(node))) return true
    for (const [key, child] of astChildren(node)) {
      const guarded = !FUNCTION_TYPES.has(node.type) && (insideTry || (node.type === 'TryStatement' && key === 'block'))
      pending.push({ node: child, insideTry: guarded })
    }
  }
  return false
}

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

function astChildren(node) {
  return Object.entries(node).flatMap(([key, value]) => [value].flat().filter(isAstNode).map((child) => [key, child]))
}

const isAstNode = (value) => typeof value?.type === 'string'

function isUnicodePropertyLiteral(node) {
  return node.type === 'Literal' && node.regex !== undefined
    && UNICODE_FLAGS.test(node.regex.flags) && UNICODE_PROPERTY_ESCAPE.test(node.regex.pattern)
}

/** A RegExp construction whose pattern is built from text holding the escape, unless its flags are a constant without
 *  u or v. Built rather than constant (a template, a concatenation, a spread) still counts: the escape is in it. */
function isUnicodePropertyConstruction(node) {
  if (!['NewExpression', 'CallExpression'].includes(node.type) || !namesRegExp(node.callee)) return false
  const [pattern, flags] = node.arguments
  if (!pattern || !holdsEscapeText(pattern)) return false
  if (pattern.type === 'SpreadElement' || (flags && constantString(flags) === undefined)) return true
  return UNICODE_FLAGS.test(flags ? constantString(flags) : '')
}

function namesRegExp(callee) {
  if (callee.type === 'Identifier') return callee.name === 'RegExp'
  return callee.type === 'MemberExpression' && !callee.computed && callee.property.name === 'RegExp'
}

function holdsEscapeText(root) {
  const pending = [root]
  while (pending.length > 0) {
    const node = pending.pop()
    const text = node.type === 'TemplateElement' ? node.value.cooked : node.regex?.pattern ?? node.value
    if (typeof text === 'string' && UNICODE_PROPERTY_ESCAPE.test(text)) return true
    pending.push(...astChildren(node).map(([, child]) => child))
  }
  return false
}

function constantString(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked
  return undefined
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
