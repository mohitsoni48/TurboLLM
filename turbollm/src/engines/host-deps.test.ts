// Why an engine binary cannot start on a Linux host (host-deps.ts). GLIBC_MISSING and the `=> not found` lines of LDD
// are as printed on a clean Ubuntu 24.04 server image (Canonical's AWS image) running the llama.cpp b9608 builds
// TurboLLM downloads; TOO_OLD and MUSL follow the formats glibc's and musl's loaders print for those cases.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { closeSync, copyFileSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  MUSL_MESSAGE, binaryNeedsGlibcHere, blocksEveryBuild, describeHostProblem, diagnoseEngineDir, distroFamily,
  elfInterpreter, glibcBuildOnMusl, hostFailureMessage, muslHost, installCommand, mergeDiagnoses, parseLoaderOutput, versionLess,
} from './host-deps'
import { tmpDir } from '../test-support/tmp'
import { LLAMA_BUILD, LLAMA_BUILD_LINUX_MIN_GLIBC, hostIsMuslForBuild, hostTooOldForBuild } from './download'
import { isMusl } from '../util/tether'

const GLIBC_MISSING =
  '/root/.turbollm/engines/llama.cpp-b9608-cpu/llama-b9608/llama-server: error while loading shared libraries: ' +
  'libgomp.so.1: cannot open shared object file: No such file or directory'
const LDD = [
  '\tlinux-vdso.so.1 (0x00007ffd3c5f2000)',
  '\tlibllama.so.0 => /root/.turbollm/engines/llama.cpp-b9608-vulkan/llama-b9608/libllama.so.0 (0x000079abe7c00000)',
  '\tlibgomp.so.1 => not found',
  '\tlibvulkan.so.1 => not found',
  '\tlibgomp.so.1 => not found',
  '\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x000079abe7800000)',
].join('\n')
const TOO_OLD =
  "/root/.turbollm/engines/llama.cpp-b9608-cpu/llama-b9608/llama-server: /lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.34' not found " +
  '(required by /root/.turbollm/engines/llama.cpp-b9608-cpu/llama-b9608/libggml-base.so.0)\n' +
  "/root/.turbollm/engines/llama.cpp-b9608-cpu/llama-b9608/llama-server: /lib/x86_64-linux-gnu/libstdc++.so.6: version `GLIBCXX_3.4.30' not found " +
  '(required by /root/.turbollm/engines/llama.cpp-b9608-cpu/llama-b9608/libllama.so.0)'
const MUSL = 'Error loading shared library libgomp.so.1: No such file or directory (needed by /opt/llama/libggml-base.so.0)'

// The official b9608 ubuntu-x64 build started on alpine:latest (2026-12-23), as the probe runs it, with gcompat
// installed, then with gcompat plus the libgomp and libstdc++ the loader named. Trimmed to the first lines.
const MUSL_GCOMPAT =
  'Error loading shared library libgomp.so.1: No such file or directory (needed by /eng/libggml-base.so.0)\n' +
  'Error relocating /eng/libllama-server-impl.so: __res_init: symbol not found\n' +
  'Error relocating /eng/libggml-base.so.0: GOMP_parallel: symbol not found'
const MUSL_GCOMPAT_LIBS_INSTALLED =
  'Error relocating /eng/libllama-server-impl.so: __res_init: symbol not found\n' +
  'Error relocating /eng/libllama-server-impl.so: pthread_cond_clockwait: symbol not found\n' +
  'Error relocating /eng/libllama.so.0: __wmemcpy_chk: symbol not found'

const UBUNTU = 'PRETTY_NAME="Ubuntu 24.04.3 LTS"\nNAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n'
const ROCKY = 'NAME="Rocky Linux"\nID="rocky"\nID_LIKE="rhel centos fedora"\n'

test('parseLoaderOutput: reads the missing library from glibc, ldd and musl, the old versions, and nothing else', () => {
  assert.deepEqual(parseLoaderOutput(GLIBC_MISSING), { missingLibraries: ['libgomp.so.1'], tooOld: [] })
  // ldd lists every missing library at once, which the run-time loader never does; repeats are dropped.
  assert.deepEqual(parseLoaderOutput(LDD), { missingLibraries: ['libgomp.so.1', 'libvulkan.so.1'], tooOld: [] })
  assert.deepEqual(parseLoaderOutput(MUSL), { missingLibraries: ['libgomp.so.1'], tooOld: [] })
  assert.deepEqual(parseLoaderOutput(TOO_OLD), { missingLibraries: [], tooOld: ['GLIBC_2.34', 'GLIBCXX_3.4.30'] })
  // The short form seed.test.ts's stand-in prints.
  assert.deepEqual(parseLoaderOutput('libcuda.so.1: cannot open shared object file'), { missingLibraries: ['libcuda.so.1'], tooOld: [] })
  // Anything else keeps the probe's old message.
  assert.equal(parseLoaderOutput('error: invalid argument: --version'), null)
  assert.equal(parseLoaderOutput(''), null)
})

test('mergeDiagnoses keeps first-seen order without repeats', () => {
  const a = { missingLibraries: ['libgomp.so.1'], tooOld: [] }
  assert.deepEqual(mergeDiagnoses(a, { missingLibraries: ['libvulkan.so.1', 'libgomp.so.1'], tooOld: ['GLIBC_2.34'] }), {
    missingLibraries: ['libgomp.so.1', 'libvulkan.so.1'],
    tooOld: ['GLIBC_2.34'],
  })
  assert.equal(mergeDiagnoses(a, null), a)
})

test('blocksEveryBuild: only what every official build needs stops a fallback chain', () => {
  const missing = (...l: string[]) => ({ missingLibraries: l, tooOld: [] })
  assert.equal(blocksEveryBuild(missing('libgomp.so.1')), true)
  assert.equal(blocksEveryBuild(missing('libssl.so.3')), true)
  assert.equal(blocksEveryBuild({ missingLibraries: [], tooOld: ['GLIBC_2.34'] }), true)
  // A GPU runtime missing is that backend's own problem: the CPU build may still run.
  assert.equal(blocksEveryBuild(missing('libcuda.so.1')), false)
  assert.equal(blocksEveryBuild(missing('libvulkan.so.1')), false)
  assert.equal(blocksEveryBuild(missing('libamdhip64.so.6')), false)
  // A library it does not know: as before, try the next build.
  assert.equal(blocksEveryBuild(missing('libfoo.so.2')), false)
})

test('distroFamily: from ID, then ID_LIKE; quoted or not; unknown is null', () => {
  assert.equal(distroFamily(UBUNTU), 'debian')
  assert.equal(distroFamily(ROCKY), 'fedora')
  assert.equal(distroFamily('ID=linuxmint\nID_LIKE="ubuntu debian"\n'), 'debian')
  assert.equal(distroFamily('ID=fedora\n'), 'fedora')
  assert.equal(distroFamily('ID=arch\n'), 'arch')
  assert.equal(distroFamily('ID=alpine\n'), 'alpine')
  assert.equal(distroFamily('ID="opensuse-leap"\nID_LIKE="suse opensuse"\n'), 'suse')
  assert.equal(distroFamily('ID=nixos\n'), null)
  assert.equal(distroFamily(''), null)
})

test('installCommand: one command for the libraries it knows, none when it knows none', () => {
  assert.equal(installCommand(['libgomp.so.1', 'libvulkan.so.1'], 'debian', false), 'sudo apt-get update && sudo apt-get install libgomp1 libvulkan1')
  assert.equal(installCommand(['libgomp.so.1'], 'fedora', false), 'sudo dnf install libgomp')
  // The full upgrade Arch supports, not the partial -Sy it warns against: the user runs this one (build-prereqs.ts,
  // which TurboLLM runs itself, keeps -Sy).
  assert.equal(installCommand(['libgomp.so.1', 'libstdc++.so.6'], 'arch', false), 'sudo pacman -Syu gcc-libs')
  assert.equal(installCommand(['libgomp.so.1'], 'alpine', false), 'sudo apk add libgomp')
  assert.equal(installCommand(['libgomp.so.1'], 'suse', false), 'sudo zypper install libgomp1')
  // OpenSSL's package name differs between releases of one distribution: named, never guessed.
  assert.equal(installCommand(['libssl.so.3'], 'debian', false), null)
  assert.equal(installCommand(['libgomp.so.1'], null, false), null)
})

test('installCommand: as root, no sudo, which a plain ubuntu container (root, no sudo installed) cannot run', () => {
  assert.equal(installCommand(['libgomp.so.1'], 'debian', true), 'apt-get update && apt-get install libgomp1')
  assert.equal(installCommand(['libgomp.so.1'], 'alpine', true), 'apk add libgomp')
  assert.match(describeHostProblem({ missingLibraries: ['libgomp.so.1'], tooOld: [] }, 'debian', true), /Install it with: apt-get update && apt-get install libgomp1\./)
})

test('describeHostProblem: names every library, the command, and what to do next; says plainly when the host is too old', () => {
  const m = describeHostProblem({ missingLibraries: ['libgomp.so.1', 'libvulkan.so.1'], tooOld: [] }, 'debian', false)
  assert.match(m, /missing libgomp\.so\.1, libvulkan\.so\.1/)
  assert.match(m, /sudo apt-get update && sudo apt-get install libgomp1 libvulkan1/)
  assert.match(m, /restart TurboLLM, or install the engine again/)

  const mixed = describeHostProblem({ missingLibraries: ['libgomp.so.1', 'libssl.so.3'], tooOld: [] }, 'debian', false)
  assert.match(mixed, /sudo apt-get update && sudo apt-get install libgomp1 \(and the package that provides libssl\.so\.3\)/)

  const unknownDistro = describeHostProblem({ missingLibraries: ['libgomp.so.1'], tooOld: [] }, null, false)
  assert.match(unknownDistro, /package that provides it/)
  assert.doesNotMatch(unknownDistro, /sudo/)

  const old = describeHostProblem({ missingLibraries: [], tooOld: ['GLIBC_2.34'] }, 'debian', false)
  assert.match(old, /GLIBC_2\.34/)
  assert.match(old, /No package install fixes that/)
  assert.match(old, /build llama\.cpp from source/)
})

test('describeHostProblem: a missing NVIDIA driver library points at the driver or the container, never at a package', () => {
  const cuda = describeHostProblem({ missingLibraries: ['libcuda.so.1'], tooOld: [] }, 'debian', false)
  assert.match(cuda, /libcuda\.so\.1 comes with the NVIDIA driver/)
  assert.match(cuda, /--gpus all/)
  assert.match(cuda, /Vulkan or CPU build/)
  assert.doesNotMatch(cuda, /apt-get|package that provides/)
  // With a packaged library missing too, each gets its own advice.
  const both = describeHostProblem({ missingLibraries: ['libgomp.so.1', 'libcuda.so.1'], tooOld: [] }, 'debian', false)
  assert.match(both, /missing libgomp\.so\.1\. Install it with: sudo apt-get update && sudo apt-get install libgomp1\./)
  assert.match(both, /libcuda\.so\.1 comes with the NVIDIA driver/)
})

test('hostFailureMessage: an engine log tail that shows a loader refusal, on Linux only', () => {
  const tail = `[turbollm] starting engine\n${GLIBC_MISSING}\n\n[turbollm] engine process exited unexpectedly (exit 127).`
  assert.match(hostFailureMessage(tail, UBUNTU, 'linux') ?? '', /apt-get install libgomp1/)
  assert.equal(hostFailureMessage(tail, UBUNTU, 'darwin'), null)
  assert.equal(hostFailureMessage('ggml_cuda_init: failed to initialize CUDA', UBUNTU, 'linux'), null)
})

test('hostTooOldForBuild: an official Linux archive of the pinned build is refused before download on an older glibc', () => {
  const ubuntuCpu = { id: 'cpu' as const, label: 'CPU', assets: [`llama-${LLAMA_BUILD}-bin-ubuntu-x64.tar.gz`] }
  const old = hostTooOldForBuild(ubuntuCpu, LLAMA_BUILD, '2.31', UBUNTU)
  assert.equal(old?.code, 'probe_host_too_old')
  assert.deepEqual(old?.details, { missingLibraries: [], tooOld: [`GLIBC_${LLAMA_BUILD_LINUX_MIN_GLIBC}`] })
  assert.match(old?.message ?? '', /This system has glibc 2\.31/)
  // Fails open whenever it cannot tell.
  assert.equal(hostTooOldForBuild(ubuntuCpu, LLAMA_BUILD, LLAMA_BUILD_LINUX_MIN_GLIBC), null, 'new enough')
  assert.equal(hostTooOldForBuild(ubuntuCpu, LLAMA_BUILD, null), null, 'musl, or not Linux')
  assert.equal(hostTooOldForBuild(ubuntuCpu, 'b99999', '2.31'), null, 'a tag whose floor was not measured')
  const androidCpu = { id: 'cpu' as const, label: 'CPU', assets: ['llama-android-arm64.tar.gz'] }
  assert.equal(hostTooOldForBuild(androidCpu, LLAMA_BUILD, '2.31'), null, 'not an official ubuntu archive')
})

/** A minimal ELF file: header, program headers (a PT_LOAD, then a PT_INTERP when `interp` is given), the string. */
function elf(interp: string | null, { is64 = true, bigEndian = false } = {}): Buffer {
  const ehsize = is64 ? 64 : 52
  const phentsize = is64 ? 56 : 32
  const phnum = interp ? 2 : 1
  const strOff = ehsize + phnum * phentsize
  const b = Buffer.alloc(strOff + (interp ? interp.length + 1 : 0))
  const u16 = (v: number, o: number) => (bigEndian ? b.writeUInt16BE(v, o) : b.writeUInt16LE(v, o))
  const u32 = (v: number, o: number) => (bigEndian ? b.writeUInt32BE(v, o) : b.writeUInt32LE(v, o))
  const word = (v: number, o: number) =>
    is64 ? (bigEndian ? b.writeBigUInt64BE(BigInt(v), o) : b.writeBigUInt64LE(BigInt(v), o)) : u32(v, o)
  b.writeUInt32BE(0x7f454c46, 0)
  b[4] = is64 ? 2 : 1
  b[5] = bigEndian ? 2 : 1
  word(ehsize, is64 ? 0x20 : 0x1c)
  u16(phentsize, is64 ? 0x36 : 0x2a)
  u16(phnum, is64 ? 0x38 : 0x2c)
  u32(1, ehsize) // PT_LOAD
  if (interp) {
    const ph = ehsize + phentsize
    u32(3, ph) // PT_INTERP
    word(strOff, ph + (is64 ? 0x08 : 0x04))
    word(interp.length + 1, ph + (is64 ? 0x20 : 0x10))
    b.write(interp, strOff, 'latin1')
  }
  return b
}

test('elfInterpreter: the loader an ELF file asks for, in 64- and 32-bit, either byte order; null otherwise', () => {
  assert.equal(elfInterpreter(elf('/lib64/ld-linux-x86-64.so.2')), '/lib64/ld-linux-x86-64.so.2')
  assert.equal(elfInterpreter(elf('/lib/ld-linux-armhf.so.3', { is64: false })), '/lib/ld-linux-armhf.so.3')
  assert.equal(elfInterpreter(elf('/lib/ld64.so.1', { bigEndian: true })), '/lib/ld64.so.1')
  assert.equal(elfInterpreter(elf('/lib/ld-musl-x86_64.so.1')), '/lib/ld-musl-x86_64.so.1')
  assert.equal(elfInterpreter(elf(null)), null, 'a static binary')
  assert.equal(elfInterpreter(Buffer.from('#!/bin/sh\necho hi\n'.padEnd(80))), null, 'a script')
  assert.equal(elfInterpreter(elf('/lib64/ld-linux-x86-64.so.2').subarray(0, 100)), null, 'cut before the string')
  assert.equal(elfInterpreter(Buffer.alloc(0)), null)
})

test('glibcBuildOnMusl: only a glibc loader, only on a musl Linux host', () => {
  const glibcLoaders = [
    '/lib64/ld-linux-x86-64.so.2', '/lib/ld-linux-aarch64.so.1', '/lib/ld-linux.so.2', '/lib/ld-linux-armhf.so.3',
    '/lib64/ld64.so.2', '/lib/ld64.so.1', '/lib/ld-linux-riscv64-lp64d.so.1',
  ]
  for (const loader of glibcLoaders) assert.equal(glibcBuildOnMusl(loader, true, 'linux'), true, loader)
  assert.equal(glibcBuildOnMusl('/lib/ld-musl-x86_64.so.1', true, 'linux'), false, 'a musl build on musl')
  assert.equal(glibcBuildOnMusl('/lib64/ld-linux-x86-64.so.2', false, 'linux'), false, 'a glibc host')
  assert.equal(glibcBuildOnMusl('/lib64/ld-linux-x86-64.so.2', true, 'android'), false, 'not Linux')
  assert.equal(glibcBuildOnMusl(null, true, 'linux'), false, 'static, or not ELF')
})

test('binaryNeedsGlibcHere: the Node running this test is never flagged, on whatever libc this host has', { skip: process.platform !== 'linux' && 'Linux only' }, () => {
  // Node runs here, so its own loader matches this host's libc: a check that flagged it would refuse every engine.
  const fd = openSync(process.execPath, 'r')
  const head = Buffer.alloc(8192)
  const n = readSync(fd, head, 0, head.length, 0)
  closeSync(fd)
  const interp = elfInterpreter(head.subarray(0, n))
  if (interp) assert.match(interp, isMusl() ? /ld-musl-/ : /ld-linux|ld64|ld\.so/)
  assert.equal(binaryNeedsGlibcHere(process.execPath), false)
  assert.equal(binaryNeedsGlibcHere('/no/such/file'), false)
  assert.equal(binaryNeedsGlibcHere(process.execPath, 'darwin'), false)
})

test('binaryNeedsGlibcHere reads the engine file: a glibc build is flagged on a musl host, a musl build never', () => {
  const dir = tmpDir('glibc-on-musl')
  const glibcBin = join(dir, 'llama-server-glibc')
  const muslBin = join(dir, 'llama-server-musl')
  writeFileSync(glibcBin, elf('/lib64/ld-linux-x86-64.so.2'))
  writeFileSync(muslBin, elf('/lib/ld-musl-x86_64.so.1'))
  assert.equal(binaryNeedsGlibcHere(glibcBin, 'linux', true), true)
  assert.equal(binaryNeedsGlibcHere(muslBin, 'linux', true), false, 'a source build made on Alpine')
  assert.equal(binaryNeedsGlibcHere(glibcBin, 'linux', false), false, 'a glibc host')
  assert.equal(binaryNeedsGlibcHere(glibcBin, 'android', true), false)
})

test('muslHost: an Alpine system only, never a glibc distribution, whatever libc this Node has', () => {
  assert.equal(muslHost(UBUNTU), false)
  assert.equal(muslHost(ROCKY), false)
  assert.equal(muslHost(''), false, 'no os-release')
  // On Alpine it follows this Node's own libc, which is musl there.
  assert.equal(muslHost('NAME="Alpine Linux"\nID=alpine\n'), isMusl())
})

test('a glibc build on musl: no package advice, the chain stops, and the exit message says why', () => {
  const d = { missingLibraries: ['libgomp.so.1'], tooOld: [], needsGlibc: true as const }
  assert.equal(describeHostProblem(d, 'alpine', true), MUSL_MESSAGE)
  assert.doesNotMatch(MUSL_MESSAGE, /libgomp/, 'never the library install that cannot help')
  assert.match(MUSL_MESSAGE, /apk add build-base cmake git linux-headers/, 'the source build it suggests, as checked on Alpine')
  assert.match(MUSL_MESSAGE, /gcompat included/)
  assert.equal(blocksEveryBuild({ missingLibraries: [], tooOld: [], needsGlibc: true }), true)
  assert.deepEqual(mergeDiagnoses({ missingLibraries: [], tooOld: [] }, d), d)
  assert.deepEqual(
    mergeDiagnoses({ missingLibraries: [], tooOld: [] }, { missingLibraries: [], tooOld: [] }),
    { missingLibraries: [], tooOld: [] },
    'absent when false',
  )

  const ALPINE = 'NAME="Alpine Linux"\nID=alpine\n'
  // What #388 printed for the gcompat case: an install that cannot help. The engine's binary decides.
  assert.match(hostFailureMessage(MUSL_GCOMPAT, ALPINE, 'linux', () => false) ?? '', /apk add libgomp/)
  assert.equal(hostFailureMessage(MUSL_GCOMPAT, ALPINE, 'linux', () => true), MUSL_MESSAGE)
  assert.equal(hostFailureMessage(MUSL_GCOMPAT_LIBS_INSTALLED, ALPINE, 'linux', () => true), MUSL_MESSAGE, 'only glibc symbols left')
  assert.equal(hostFailureMessage(MUSL_GCOMPAT_LIBS_INSTALLED, ALPINE, 'linux', () => false), null, 'a musl build: not ours to explain')
  // The binary is read only when the log shows a loader failure.
  let asked = 0
  assert.equal(hostFailureMessage('error: model file not found', ALPINE, 'linux', () => (asked++, true)), null)
  assert.equal(asked, 0)
})

test('hostIsMuslForBuild: every official Linux archive is refused before download on a musl host, any tag', () => {
  const ubuntuCpu = { id: 'cpu' as const, label: 'CPU', assets: ['llama-b12345-bin-ubuntu-x64.tar.gz'] }
  const refused = hostIsMuslForBuild(ubuntuCpu, true, 'linux')
  assert.equal(refused?.code, 'probe_needs_glibc')
  assert.deepEqual(refused?.details, { missingLibraries: [], tooOld: [], needsGlibc: true })
  assert.equal(refused?.message, MUSL_MESSAGE)
  assert.equal(hostIsMuslForBuild(ubuntuCpu, false, 'linux'), null, 'glibc, or a host it cannot read')
  assert.equal(hostIsMuslForBuild(ubuntuCpu, true, 'android'), null, 'not Linux')
  const androidCpu = { id: 'cpu' as const, label: 'CPU', assets: ['llama-android-arm64.tar.gz'] }
  assert.equal(hostIsMuslForBuild(androidCpu, true, 'linux'), null, 'not an official ubuntu archive')
})

test('versionLess compares dotted numbers as numbers', () => {
  assert.equal(versionLess('2.31', '2.34'), true)
  assert.equal(versionLess('2.4', '2.34'), true)
  assert.equal(versionLess('2.34', '2.34'), false)
  assert.equal(versionLess('2.39', '2.34'), false)
  assert.equal(versionLess('3', '2.34'), false)
})

// A real loader, not a stand-in: a copy of `ls` that needs one of its libraries under a new name, with that library
// placed beside it, the way a zip install or a source build keeps its own libraries (no RUNPATH pointing there).
test('diagnoseEngineDir: a library kept beside the binary is found, as the launch finds it', { skip: process.platform !== 'linux' && 'the Linux loader' }, async (t) => {
  const ls = '/bin/ls'
  const needed = /^\s*(lib[a-z]+\.so\.\d+) => (\/\S+)/m.exec(execFileSync('ldd', [ls], { encoding: 'utf8' }))
  if (!needed) return t.skip('this ls links no library ldd resolves to a path')
  const [, name, path] = needed
  // Same length, so the binary's string table keeps its layout: libselinux.so.1 becomes libselinuy.so.1.
  const renamed = name.replace(/([a-z])(\.so)/, (_m: string, c: string, so: string) => `${c === 'y' ? 'z' : 'y'}${so}`)
  const bytes = readFileSync(ls)
  const at = bytes.indexOf(Buffer.from(`${name}\0`))
  if (at < 0 || bytes.indexOf(Buffer.from(`${name}\0`), at + 1) >= 0) return t.skip('the library name is not in ls exactly once')
  bytes.write(renamed, at, 'latin1')
  const dir = tmpDir('tllm-ldd-')
  const bin = join(dir, 'llama-server')
  writeFileSync(bin, bytes, { mode: 0o755 })
  copyFileSync(path, join(dir, renamed))
  // Without the binary's folder on the library path, ldd called this library "not found" and the user was told to
  // install it.
  const d = await diagnoseEngineDir(bin)
  assert.ok(!d?.missingLibraries.includes(renamed), `${renamed} beside the binary was reported missing: ${JSON.stringify(d)}`)
})
