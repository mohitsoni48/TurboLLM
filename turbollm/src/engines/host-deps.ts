// Why an engine binary cannot start on this Linux host, said in words the user can act on.
//
// The official llama.cpp Linux builds TurboLLM downloads link a few system libraries that minimal server and cloud
// images do not ship (GNU OpenMP's libgomp.so.1 first of all, and libvulkan.so.1 for the Vulkan build), and they need
// a glibc and libstdc++ newer than some still-supported distros carry. On such a host the dynamic loader refuses before
// the program runs, which the probe reported as "Could not run the binary" with the loader's last line appended, and
// the first-run seed then downloaded the next build in its chain, which needs the same library and fails the same way.
// Two things make a loader failure hard to act on: the message is buried, and the loader stops at the FIRST missing
// library, so a user who installs it meets the next one on the next try. This module reads the loader's own message,
// and, where `ldd` exists, asks it about the binary AND every shared library beside it (llama.cpp loads its CPU and GPU
// backends with dlopen after starting, so their needs never appear in the binary's own failure), so every problem is
// reported at once, with the install command for this distribution.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isMusl, tetheredExecFile } from '../util/tether'
import { nativeEngineEnv } from './native-env'
// Root needs no `sudo`, and a plain `ubuntu` container, which runs as root, has none.
import { runningAsRoot } from './build-prereqs'

export interface HostDiagnosis {
  /** Shared libraries the loader cannot find (e.g. `libgomp.so.1`), first-seen order, no repeats. */
  missingLibraries: string[]
  /** Library versions this host is too old for (e.g. `GLIBC_2.34`, `GLIBCXX_3.4.30`), first-seen order, no repeats. */
  tooOld: string[]
  /** The binary is built for glibc and this host's C library is musl (Alpine): no package makes it run, gcompat
   *  included, so the libraries above are not worth installing. Absent when false. */
  needsGlibc?: true
}

const LIB = '([A-Za-z0-9_.+-]+\\.so(?:\\.[0-9]+)*)'
const MISSING_PATTERNS = [
  // glibc's loader at run time: "<bin>: error while loading shared libraries: libgomp.so.1: cannot open shared object file"
  new RegExp(`${LIB}: cannot open shared object file`, 'g'),
  // musl's loader (Alpine): "Error loading shared library libgomp.so.1: No such file or directory (needed by <bin>)"
  new RegExp(`Error loading shared library ${LIB}`, 'g'),
  // ldd: "\tlibgomp.so.1 => not found"
  new RegExp(`^\\s*${LIB} => not found`, 'gm'),
]
// "<lib>: version `GLIBC_2.34' not found (required by <bin>)", the same at run time and from ldd.
const TOO_OLD = /version [`'‘]((?:GLIBC|GLIBCXX|CXXABI)_[0-9.]+)['’] not found/g

/** PURE: the loader problems named in `text` (a probe's output, an engine log tail, or ldd's report), or null when it
 *  names none, so a binary that failed for any other reason keeps its old message. */
export function parseLoaderOutput(text: string): HostDiagnosis | null {
  const missing = new Set<string>()
  for (const re of MISSING_PATTERNS) for (const m of text.matchAll(re)) missing.add(m[1])
  const tooOld = new Set<string>()
  for (const m of text.matchAll(TOO_OLD)) tooOld.add(m[1])
  return missing.size || tooOld.size ? { missingLibraries: [...missing], tooOld: [...tooOld] } : null
}

/** PURE: two diagnoses as one, first-seen order kept. */
export function mergeDiagnoses(a: HostDiagnosis, b: HostDiagnosis | null): HostDiagnosis {
  if (!b) return a
  return {
    missingLibraries: [...new Set([...a.missingLibraries, ...b.missingLibraries])],
    tooOld: [...new Set([...a.tooOld, ...b.tooOld])],
    ...(a.needsGlibc || b.needsGlibc ? { needsGlibc: true as const } : {}),
  }
}

/** PURE: the program interpreter an ELF executable asks for (its PT_INTERP, e.g. `/lib64/ld-linux-x86-64.so.2`), or
 *  null when `head` is not an ELF file or names none (a static binary). `head` is the file's start; the interpreter
 *  string sits in the first few KB of every build this reads, and anything past `head` reads as absent. */
export function elfInterpreter(head: Buffer): string | null {
  if (head.length < 52 || head.readUInt32BE(0) !== 0x7f454c46) return null
  const is64 = head[4] === 2
  const le = head[5] !== 2
  const u16 = (o: number) => (le ? head.readUInt16LE(o) : head.readUInt16BE(o))
  const u32 = (o: number) => (le ? head.readUInt32LE(o) : head.readUInt32BE(o))
  const word = (o: number) => (is64 ? Number(le ? head.readBigUInt64LE(o) : head.readBigUInt64BE(o)) : u32(o))
  if (is64 && head.length < 64) return null
  const phoff = word(is64 ? 0x20 : 0x1c)
  const phentsize = u16(is64 ? 0x36 : 0x2a)
  const phnum = Math.min(u16(is64 ? 0x38 : 0x2c), 256)
  for (let i = 0; i < phnum; i++) {
    const ph = phoff + i * phentsize
    if (ph + (is64 ? 0x28 : 0x14) > head.length) return null
    if (u32(ph) !== 3) continue // PT_INTERP
    const offset = word(ph + (is64 ? 0x08 : 0x04))
    const size = word(ph + (is64 ? 0x20 : 0x10))
    if (size < 2 || size > 256 || offset + size > head.length) return null
    return head.toString('latin1', offset, offset + size).replace(/\0+$/, '')
  }
  return null
}

/** glibc's dynamic loader under each architecture's name (x86-64, i386, arm64, armhf, ppc64le, s390x, riscv64).
 *  musl's is `ld-musl-<arch>.so.1`, which this never matches. */
const GLIBC_INTERPRETER = /\/(?:ld-linux[^/]*\.so\.\d+|ld64\.so\.[12]|ld\.so\.1)$/

/** PURE: whether a binary asking for `interpreter` is a glibc build running on a musl host (`hostIsMusl`: see
 *  muslHost). */
export function glibcBuildOnMusl(interpreter: string | null, hostIsMusl: boolean, platform: NodeJS.Platform): boolean {
  return platform === 'linux' && hostIsMusl && !!interpreter && GLIBC_INTERPRETER.test(interpreter)
}

/** Whether this is a musl system: this Node runs on musl (util/tether.ts isMusl, positive evidence from its own
 *  mappings) AND the distribution is Alpine. Node's libc alone is not enough: a musl build of Node on a glibc
 *  distribution would otherwise refuse official builds that run there. Other musl distributions keep the old
 *  behaviour, which errs toward trying. */
export function muslHost(osRelease = readOsRelease()): boolean {
  return isMusl() && distroFamily(osRelease) === 'alpine'
}

/** Whether `bin` is a glibc build on this musl host. Reads the first 8 KB of the file; false when it can't. */
export function binaryNeedsGlibcHere(bin: string, platform: NodeJS.Platform = process.platform, hostIsMusl?: boolean): boolean {
  if (platform !== 'linux') return false
  let head: Buffer
  try {
    const fd = openSync(bin, 'r')
    try {
      head = Buffer.alloc(8192)
      head = head.subarray(0, readSync(fd, head, 0, head.length, 0))
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
  return glibcBuildOnMusl(elfInterpreter(head), hostIsMusl ?? muslHost(), platform)
}

// Tied to the daemon like the probe itself (util/tether.ts).
const lddExecFile = tetheredExecFile({ kind: 'probe' })
/** The most all of a folder's ldd calls may take together. ldd answers in milliseconds; this only bounds a hung one. */
const LDD_BUDGET_MS = 20_000
const SHARED_LIB = /\.so(?:\.[0-9]+)*$/

/** Ask `ldd` about `bin` and every shared library in its folder; null where ldd is absent (some Alpine images) or
 *  says nothing useful, so the caller keeps what the loader's own message gave. ldd runs the loader on these files
 *  but not their code; and they are the binary the probe has just tried to run. Linux only. */
export async function diagnoseEngineDir(bin: string): Promise<HostDiagnosis | null> {
  if (process.platform !== 'linux') return null
  const dir = dirname(bin)
  let files: string[]
  try {
    files = [bin, ...readdirSync(dir).filter((f) => SHARED_LIB.test(f)).sort().map((f) => join(dir, f))].slice(0, 80)
  } catch {
    return null
  }
  // The library path the engine is launched and probed with (native-env.ts): without it, ldd reports the libraries a
  // zip install or a source build keeps beside the binary as "not found", and the user is told to install them.
  const env = nativeEngineEnv(bin)
  // One budget for the whole folder, not only per file: the probe can run inside an HTTP request.
  const deadline = Date.now() + LDD_BUDGET_MS
  let all: HostDiagnosis | null = null
  for (const f of files) {
    const left = deadline - Date.now()
    if (left <= 0) break
    const out = await lddExecFile('ldd', [f], { cwd: dir, env, timeout: Math.min(10_000, left), windowsHide: true, maxBuffer: 1024 * 1024 }).then(
      ({ stdout, stderr }) => (stdout || '') + (stderr || ''),
      (e: Error & { code?: string; stdout?: string; stderr?: string }) => (e.code === 'ENOENT' ? null : (e.stdout || '') + (e.stderr || '')),
    )
    if (out === null) return all // no ldd on this system
    const d = parseLoaderOutput(out)
    if (d) all = all ? mergeDiagnoses(all, d) : d
  }
  return all
}

/** Libraries every official llama.cpp Linux build needs, whatever its backend: when one is missing (or the C/C++
 *  runtime is too old) the next build in a fallback chain fails the same way, so trying it only costs a download.
 *  Anything else (libcuda, libvulkan, ROCm, oneAPI, or a library this list does not know) is specific to one
 *  backend, and falling back to another, as before, is still the right move. */
const NEEDED_BY_EVERY_BUILD = /^lib(?:gomp|ssl|crypto|stdc\+\+|gcc_s|m|c|pthread|dl)\.so/

/** PURE: true when this problem stops every llama.cpp build, not just this backend's. */
export function blocksEveryBuild(d: HostDiagnosis): boolean {
  return !!d.needsGlibc || d.tooOld.length > 0 || d.missingLibraries.some((l) => NEEDED_BY_EVERY_BUILD.test(l))
}

export type DistroFamily = 'debian' | 'fedora' | 'arch' | 'alpine' | 'suse'

/** PURE: the package family of an /etc/os-release, from ID then ID_LIKE (Rocky's ID_LIKE="rhel centos fedora",
 *  Mint's ID_LIKE="ubuntu debian"), or null for one this does not know. */
export function distroFamily(osRelease: string): DistroFamily | null {
  const field = (k: string) => (new RegExp(`^${k}=["']?([^"'\\n]*)["']?\\s*$`, 'm').exec(osRelease)?.[1] ?? '').toLowerCase()
  const ids = [field('ID'), ...field('ID_LIKE').split(/\s+/)].filter(Boolean)
  for (const id of ids) {
    if (id === 'debian' || id === 'ubuntu') return 'debian'
    if (id === 'fedora' || id === 'rhel' || id === 'centos') return 'fedora'
    if (id === 'arch') return 'arch'
    if (id === 'alpine') return 'alpine'
    if (id === 'suse' || id.startsWith('opensuse') || id === 'sles') return 'suse'
  }
  return null
}

/** The host's /etc/os-release text, '' when unreadable (Termux, containers without one). */
export function readOsRelease(): string {
  for (const p of ['/etc/os-release', '/usr/lib/os-release']) {
    try {
      if (existsSync(p)) return readFileSync(p, 'utf8')
    } catch {
      /* next */
    }
  }
  return ''
}

/** The package that provides a library, per family: only libraries an official llama.cpp build is known to need and
 *  whose package name is unambiguous. OpenSSL 3 is left out on purpose: its package name differs between releases of
 *  the same distribution (Ubuntu 24.04's libssl3t64), so the library is named and the command is not guessed. */
const PACKAGES: Record<string, Record<DistroFamily, string>> = {
  'libgomp.so.1': { debian: 'libgomp1', fedora: 'libgomp', arch: 'gcc-libs', alpine: 'libgomp', suse: 'libgomp1' },
  'libvulkan.so.1': { debian: 'libvulkan1', fedora: 'vulkan-loader', arch: 'vulkan-icd-loader', alpine: 'vulkan-loader', suse: 'libvulkan1' },
  'libstdc++.so.6': { debian: 'libstdc++6', fedora: 'libstdc++', arch: 'gcc-libs', alpine: 'libstdc++', suse: 'libstdc++6' },
}
/** The install step per family, and the package-list refresh it needs first where the manager won't do it itself. A
 *  fresh Debian/Ubuntu container has no apt lists, so `apt-get install` alone fails there with "Unable to locate
 *  package" (as prereqInstallCommands in build-prereqs.ts). A fresh Arch container has no package database at all, so
 *  `pacman -S` fails there too; this is a command the user reads and runs, so it is the full upgrade Arch supports
 *  (-Syu), not the partial upgrade -Sy that Arch warns against. build-prereqs.ts keeps -Sy on purpose: TurboLLM runs
 *  that one itself, unattended, and -Syu there would upgrade the whole system from one click. dnf, zypper and apk fetch
 *  their indexes on their own. Each command checked in a fresh container of its family on 2026-12-23. */
const INSTALL: Record<DistroFamily, { refresh?: string; install: string }> = {
  debian: { refresh: 'apt-get update', install: 'apt-get install' },
  fedora: { install: 'dnf install' },
  arch: { install: 'pacman -Syu' },
  alpine: { install: 'apk add' },
  suse: { install: 'zypper install' },
}

/** Libraries the GPU driver installs, not a package a build needs: the NVIDIA driver's CUDA and NVML libraries. On a
 *  machine with the driver they are there; when one is missing, either the driver is, or a container was started
 *  without the GPU passed in. */
const DRIVER_LIBRARY = /^lib(?:cuda|nvidia-[a-z-]+)\.so/

/** For a glibc build on a musl host (glibcBuildOnMusl). Checked in an Alpine container with the official b9608 build
 *  (2026-12-23): without gcompat the loader is missing outright; with it, and with the libgomp and libstdc++ the
 *  loader then names, glibc-only symbols (`__res_init`, `__fprintf_chk`, ...) still stop it. The source build it
 *  suggests was checked there too: b9608 built with those packages and cmake, and its llama-server ran. The guided
 *  build (the Engines page) is not suggested: build-prereqs.ts offers no apk install, and it was not run there. */
export const MUSL_MESSAGE =
  "This engine is built for glibc, and Alpine Linux uses musl, so it can't start here. No package install fixes" +
  ' that, gcompat included. Either build llama.cpp from source on this machine (install the tools with' +
  ' apk add build-base cmake git linux-headers, build it with cmake, then add the llama-server it makes with' +
  ' "Add engine" on the Engines page), or run TurboLLM on a glibc-based system (in Docker, an image such as' +
  ' node:22-slim instead of node:22-alpine; TurboLLM then names any library still missing there).'

/** PURE: the one command line that installs the libraries this table knows, for this family (refreshing the package
 *  lists first where that's needed); null when it knows none. Each step starts with `sudo` unless running as root. */
export function installCommand(libs: string[], family: DistroFamily | null, asRoot = runningAsRoot()): string | null {
  if (!family) return null
  const pkgs = [...new Set(libs.map((l) => PACKAGES[l]?.[family]).filter((p): p is string => !!p))]
  if (!pkgs.length) return null
  const sudo = asRoot ? '' : 'sudo '
  const { refresh, install } = INSTALL[family]
  return `${refresh ? `${sudo}${refresh} && ` : ''}${sudo}${install} ${pkgs.join(' ')}`
}

/** PURE: what to tell the user. Names every missing library and the command for this distribution, says what to do
 *  after installing it, and for a host that is too old says so plainly: no package fixes that, a newer release or a
 *  source build does. */
export function describeHostProblem(d: HostDiagnosis, family: DistroFamily | null, asRoot = runningAsRoot()): string {
  // Installing the libraries the loader named would not help, and an install command would say it does.
  if (d.needsGlibc) return MUSL_MESSAGE
  const parts: string[] = []
  const driver = d.missingLibraries.filter((l) => DRIVER_LIBRARY.test(l))
  const packaged = d.missingLibraries.filter((l) => !DRIVER_LIBRARY.test(l))
  if (packaged.length) {
    const libs = packaged.join(', ')
    const cmd = installCommand(packaged, family, asRoot)
    const unknown = cmd ? packaged.filter((l) => !PACKAGES[l]) : []
    parts.push(
      `This engine can't start: this system is missing ${libs}.` +
        (cmd
          ? ` Install it with: ${cmd}${unknown.length ? ` (and the package that provides ${unknown.join(', ')})` : ''}.`
          : ' Install the package that provides it with your distribution\'s package manager.') +
        ' Then restart TurboLLM, or install the engine again from the Engines page.',
    )
  }
  if (driver.length) {
    parts.push(
      `This is an NVIDIA (CUDA) build, and ${driver.join(', ')} comes with the NVIDIA driver, which this system does not` +
        ' have. Install the NVIDIA driver; in a container, start it with the GPU passed in (Docker: --gpus all, with the' +
        ' NVIDIA Container Toolkit). Or install the Vulkan or CPU build from the Engines page.',
    )
  }
  if (d.tooOld.length) {
    parts.push(
      `This engine build needs newer system libraries than this Linux has (${d.tooOld.join(', ')}). No package install` +
        ' fixes that: use a newer Linux release, or build llama.cpp from source from the Engines page.',
    )
  }
  return parts.join(' ')
}

/** What to tell the user when an engine's output (its log tail after it exited at start) shows the loader refused it,
 *  or null when it shows something else. Synchronous, for the engine manager's exit handler. Linux only: elsewhere a
 *  log can echo such a line without it being this host's problem. `needsGlibc` says whether the engine is a glibc
 *  build on this musl host (binaryNeedsGlibcHere); it is asked only when the log shows a loader failure. */
export function hostFailureMessage(
  text: string,
  osRelease = readOsRelease(),
  platform: NodeJS.Platform = process.platform,
  needsGlibc: () => boolean = () => false,
): string | null {
  if (platform !== 'linux') return null
  const d = parseLoaderOutput(text)
  // A glibc build on musl with gcompat: the loader names libraries, and then glibc-only symbols it can't find.
  if ((d || MUSL_RELOCATION.test(text)) && needsGlibc()) return MUSL_MESSAGE
  return d ? describeHostProblem(d, distroFamily(osRelease)) : null
}

/** musl's loader on a symbol a glibc build needs: "Error relocating <file>: __fprintf_chk: symbol not found". */
const MUSL_RELOCATION = /^Error relocating .+: symbol not found$/m

let glibcVersion: string | null | undefined

/** The host's glibc version (e.g. "2.39"), or null on musl or off Linux. The same source native/load.ts reads to pick
 *  the native core: Node's process report, which costs no child process. That runs at startup; this runs when a
 *  backend is installed, with clients connected, and a full report looks up every socket's endpoints by reverse DNS on
 *  the event loop (see isMusl in util/tether.ts). So the report leaves the network out, and the answer is kept: the
 *  glibc a process runs on can't change under it. */
export function glibcVersionRuntime(): string | null {
  if (process.platform !== 'linux') return null
  if (glibcVersion !== undefined) return glibcVersion
  const reporter = process.report as NodeJS.ProcessReport & { excludeNetwork: boolean } // Node 20.13+; older @types/node lacks it
  const excluded = reporter.excludeNetwork
  reporter.excludeNetwork = true
  try {
    const report = reporter.getReport() as unknown as { header: { glibcVersionRuntime?: string } }
    glibcVersion = report.header.glibcVersionRuntime ?? null
  } finally {
    reporter.excludeNetwork = excluded
  }
  return glibcVersion
}

/** PURE: dotted-number comparison (2.4 < 2.34). */
export function versionLess(a: string, b: string): boolean {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d < 0
  }
  return false
}
