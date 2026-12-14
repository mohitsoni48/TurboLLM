import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkBundle, parseArgs } from './verify-release-bundle.mjs'

const SHA_VK = 'a'.repeat(64)
const SHA_CPU_ARM = 'b'.repeat(64)
const SHA_CPU_X86 = 'c'.repeat(64)
const CPU_LIBS = [
  'libllama_server.so', 'libllama-server-impl.so', 'libllama.so', 'libllama-common.so',
  'libggml.so', 'libggml-base.so', 'libggml-cpu.so', 'libmtmd.so', 'libomp.so',
]
const ABIS = ['arm64-v8a', 'x86_64']
const VK = 'base/lib/arm64-v8a/libllama_server_vk.so'
const SERVER = (abi) => `base/lib/${abi}/libllama_server.so`

function goodEntries() {
  const entries = ['base/assets/daemon/package.json', 'base/assets/daemon/dist/cli.js', VK, 'base/lib/arm64-v8a/libwhisper_server_vk.so']
  for (const abi of ABIS) {
    for (const lib of ['libturbollm_core_node.so', 'libnode.so', 'libwhisper_server.so', ...CPU_LIBS]) entries.push(`base/lib/${abi}/${lib}`)
  }
  for (const flavor of ['i8mm', 'dotprod', 'base']) entries.push(`base/lib/arm64-v8a/libturbollm_core_llama_${flavor}.so`)
  return entries
}

function good() {
  return {
    entries: goodEntries(),
    versionCode: 116010000 + 9001,
    versionName: '1.16.1',
    tag: 'v1.16.1',
    rehearsalVersion: null,
    packageVersion: '1.16.1',
    daemonPackageVersion: '1.16.1',
    entrySha256: { [VK]: SHA_VK, [SERVER('arm64-v8a')]: SHA_CPU_ARM, [SERVER('x86_64')]: SHA_CPU_X86 },
    expectedEntrySha256: { [SERVER('arm64-v8a')]: SHA_CPU_ARM, [SERVER('x86_64')]: SHA_CPU_X86 },
    daemonJsSources: { 'base/assets/daemon/dist/cli.js': 'console.log("hi")' },
    pin: { asset: { release: 'r', file: 'libllama_server_vk.so', sha256: SHA_VK }, commit: 'x'.repeat(40) },
    cpuPin: {
      commit: 'y'.repeat(40),
      asset: { release: 'r', files: { 'arm64-v8a': { file: 'a', sha256: SHA_CPU_ARM }, x86_64: { file: 'b', sha256: SHA_CPU_X86 } } },
    },
    usedCodes: [116000501, 116010000 + 1],
  }
}

const failuresOf = (mutate) => {
  const input = good()
  mutate(input)
  return checkBundle(input)
}
const assertFails = (mutate, fragment) => {
  const failures = failuresOf(mutate)
  assert.ok(failures.some((line) => line.includes(fragment)), `expected a failure containing "${fragment}", got ${JSON.stringify(failures)}`)
}

test('a complete release bundle passes', () => {
  assert.deepEqual(checkBundle(good()), [])
})

test('versionName must equal the tag without v', () => {
  assertFails((i) => { i.versionName = '1.16.2' }, 'versionName')
})

test('the tag must equal the turbollm package version', () => {
  assertFails((i) => { i.packageVersion = '1.16.0' }, 'package.json')
})

test('a rehearsal version replaces the tag', () => {
  const input = good()
  input.tag = 'main'
  input.rehearsalVersion = '1.16.1'
  assert.deepEqual(checkBundle(input), [])
  input.rehearsalVersion = '1.16.2'
  assert.ok(checkBundle(input).some((line) => line.includes('versionName')))
})

test('a tag that is not vX.Y.Z fails without a rehearsal version', () => {
  assertFails((i) => { i.tag = 'main' }, 'tag')
})

test('the version code must be in the release band', () => {
  assertFails((i) => { i.versionCode = 116020000 + 1 }, 'release band')
  assertFails((i) => { i.versionCode = 116010000 + 1 }, 'release band')
})

test('the version code must exceed every used code', () => {
  assertFails((i) => { i.usedCodes = [116010000 + 9001] }, 'already used')
  assertFails((i) => { i.usedCodes = [116010000 + 9500] }, 'already used')
})

test('a skipped used-codes check does not run the comparison', () => {
  const input = good()
  input.usedCodes = null
  assert.deepEqual(checkBundle(input), [])
})

test('the Vulkan engine must be present with the pinned sha256', () => {
  assertFails((i) => { i.entries = i.entries.filter((e) => e !== VK) }, 'libllama_server_vk.so')
  assertFails((i) => { i.entrySha256[VK] = 'd'.repeat(64) }, 'sha256')
})

test('a null Vulkan pin fails naming the pin', () => {
  assertFails((i) => { i.pin.asset.sha256 = null }, 'vulkan pin')
})

test('a null CPU pin fails naming the pin', () => {
  assertFails((i) => { i.cpuPin.commit = null }, 'cpu pin')
  assertFails((i) => { i.cpuPin.asset.files.x86_64.sha256 = null }, 'cpu pin')
})

test('the GPU whisper server and both CPU whisper servers are required', () => {
  assertFails((i) => { i.entries = i.entries.filter((e) => !e.endsWith('libwhisper_server_vk.so')) }, 'libwhisper_server_vk.so')
  assertFails((i) => { i.entries = i.entries.filter((e) => e !== 'base/lib/x86_64/libwhisper_server.so') }, 'x86_64/libwhisper_server.so')
})

test('the core addon and node are required in both ABIs, the llama flavours on arm64', () => {
  assertFails((i) => { i.entries = i.entries.filter((e) => e !== 'base/lib/x86_64/libnode.so') }, 'x86_64/libnode.so')
  assertFails((i) => { i.entries = i.entries.filter((e) => !e.endsWith('libturbollm_core_node.so') || !e.includes('arm64')) }, 'arm64-v8a/libturbollm_core_node.so')
  assertFails((i) => { i.entries = i.entries.filter((e) => !e.endsWith('libturbollm_core_llama_dotprod.so')) }, 'libturbollm_core_llama_dotprod.so')
})

test('every spawned CPU engine library is required in both ABIs', () => {
  for (const lib of CPU_LIBS) {
    assertFails((i) => { i.entries = i.entries.filter((e) => e !== `base/lib/x86_64/${lib}`) }, `x86_64/${lib}`)
  }
})

test('libllama_server.so must match the extracted CPU pin tarball', () => {
  assertFails((i) => { i.entrySha256[SERVER('arm64-v8a')] = 'e'.repeat(64) }, 'arm64-v8a/libllama_server.so')
})

test('the daemon package version must equal the tag version', () => {
  assertFails((i) => { i.daemonPackageVersion = '1.16.0' }, 'daemon package.json')
})

const CLI = 'base/assets/daemon/dist/cli.js'
const escapeFailure = (path) => `${path} contains a backslash-p-brace regex escape`
const failuresForCli = (source) => failuresOf((i) => { i.daemonJsSources[CLI] = source })

test('no daemon source may contain a backslash-p-brace escape', () => {
  assertFails((i) => { i.daemonJsSources[CLI] = 'const r = /\\p{L}/u' }, escapeFailure(CLI))
  assertFails((i) => { i.daemonJsSources[CLI] = 'const r = /\\P{L}/u' }, escapeFailure(CLI))
  assertFails((i) => { i.daemonJsSources[CLI] = 'const r = /[\\p{L}--[a-z]]/v' }, escapeFailure(CLI))
  const chunk = 'base/assets/daemon/dist/chunk-A.js'
  assertFails((i) => { i.daemonJsSources[chunk] = 'x = a / b; const r = /[\\p{L}]+/gu' }, escapeFailure(chunk))
})

test('a backslash-p-brace in a regex without the u or v flag passes, since it is a plain p there', () => {
  assert.deepEqual(failuresForCli('const r = /\\p{L}/'), [])
})

test('an unguarded new RegExp of a backslash-p-brace string fails, since it throws while the module loads', () => {
  assertFails((i) => { i.daemonJsSources[CLI] = 'const r = new RegExp("\\\\p{L}", "u")' }, escapeFailure(CLI))
  assertFails((i) => { i.daemonJsSources[CLI] = 'function f() { return RegExp("[\\\\p{N}]", "gu") }' }, escapeFailure(CLI))
})

test('a RegExp whose pattern is built from a backslash-p-brace string fails', () => {
  assertFails((i) => { i.daemonJsSources[CLI] = 'const r = new RegExp(`[${x}\\\\p{L}]`, "u")' }, escapeFailure(CLI))
  assertFails((i) => { i.daemonJsSources[CLI] = 'const r = new globalThis.RegExp("\\\\p{" + "L}", "u")' }, escapeFailure(CLI))
  assertFails((i) => { i.daemonJsSources[CLI] = 'const r = new RegExp(...["\\\\p{L}", "u"])' }, escapeFailure(CLI))
})

test('a function written inside a try block but run outside it is not guarded', () => {
  assertFails((i) => { i.daemonJsSources[CLI] = 'let f; try { f = () => new RegExp("\\\\p{L}", "u") } catch {} f()' }, escapeFailure(CLI))
})

test('a RegExp in a catch or finally block is not guarded', () => {
  assertFails((i) => { i.daemonJsSources[CLI] = 'try {} catch { new RegExp("\\\\p{L}", "u") }' }, escapeFailure(CLI))
  assertFails((i) => { i.daemonJsSources[CLI] = 'try {} finally { new RegExp("\\\\p{L}", "u") }' }, escapeFailure(CLI))
})

test('deeply nested daemon code is checked without overflowing the stack', () => {
  const chain = Array.from({ length: 5000 }, (_, n) => `a${n}`).join(' + ')
  assert.deepEqual(failuresForCli(`const s = ${chain}`), [])
})

test('a new RegExp of a backslash-p-brace string inside a try block passes', () => {
  assert.deepEqual(failuresForCli('let r; try { r = new RegExp("\\\\p{L}", "u") } catch { r = /[a-z]/ }'), [])
})

test('a daemon file that cannot be parsed fails the gate', () => {
  assertFails((i) => { i.daemonJsSources[CLI] = 'const = ;' }, `${CLI} could not be read as JavaScript`)
})

test('a daemon file with legacy CommonJS syntax is read as a script', () => {
  assert.deepEqual(failuresForCli('var mode = 010; module.exports = mode'), [])
})

test('a backslash-p-brace escape inside a string the daemon hands to new RegExp passes', () => {
  // research-service.ts builds its Unicode regexes this way on purpose: an engine without ICU throws a catchable
  // SyntaxError there and the ASCII fallback is used, instead of the module failing to parse.
  const guarded = 'var WORD_SPLIT_RE = tryUnicodeRegex("[^\\\\p{L}\\\\p{N}]+", "u", /[^a-zA-Z0-9]+/);'
  assert.deepEqual(failuresOf((i) => { i.daemonJsSources['base/assets/daemon/dist/cli.js'] = guarded }), [])
})

test('a backslash-p-brace regex in the web UI passes, since the WebView runs it, not the embedded Node', () => {
  const webAsset = 'base/assets/daemon/dist/webdist/assets/ChatScreen-abc.js'
  assert.deepEqual(failuresOf((i) => { i.daemonJsSources[webAsset] = 'const r = /\\p{L}/u' }), [])
})

test('parseArgs reads the documented options', () => {
  const options = parseArgs([
    '--aab', 'a.aab', '--tag', 'v1.2.3', '--pin', 'v.json', '--cpu-pin', 'c.json', '--used', 'u.json',
    '--bundletool', 'b.jar', '--rehearsal-version', '1.2.3', '--expect-sha256', 'base/lib/x/y.so=abc',
  ])
  assert.equal(options.aab, 'a.aab')
  assert.equal(options.rehearsalVersion, '1.2.3')
  assert.deepEqual(options.expectSha256, { 'base/lib/x/y.so': 'abc' })
  assert.equal(options.skipUsedCheck, false)
})

test('parseArgs needs --used unless --skip-used-check is given', () => {
  const base = ['--aab', 'a', '--tag', 'v1.2.3', '--pin', 'p', '--cpu-pin', 'c', '--bundletool', 'b']
  assert.throws(() => parseArgs(base), /--used/)
  assert.equal(parseArgs([...base, '--skip-used-check']).skipUsedCheck, true)
})

test('the next block testing code that a beta upload already took does not fail the release gate', () => {
  const input = good()
  input.usedCodes = [116000501, 116020001]
  assert.deepEqual(checkBundle(input), [])
})
