// Why an engine binary cannot start on a Linux host (host-deps.ts). GLIBC_MISSING and the `=> not found` lines of LDD
// are as printed on a clean Ubuntu 24.04 server image (Canonical's AWS image) running the llama.cpp b9608 builds
// TurboLLM downloads; TOO_OLD and MUSL follow the formats glibc's and musl's loaders print for those cases.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  blocksEveryBuild, describeHostProblem, diagnoseEngineDir, distroFamily, hostFailureMessage, installCommand,
  mergeDiagnoses, parseLoaderOutput, versionLess,
} from './host-deps'
import { tmpDir } from '../test-support/tmp'
import { LLAMA_BUILD, LLAMA_BUILD_LINUX_MIN_GLIBC, hostTooOldForBuild } from './download'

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
