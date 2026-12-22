import { existsSync, statSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { GpuVendor } from '../sysinfo/sysinfo'
import { downloadFile, extractArchive, type ProvisionProgress } from './download'
import { driverMaxCuda, nvidiaComputeCaps } from './nvidia-smi'
import { tetheredExecFile } from '../util/tether'

// Strata 0.2.30: Control 0.1.79 (0.1.77 on Mac) and the engine packages its signed feed lists. Every URL and SHA-256 below is
// copied from strata-feed.json of that release (SHA-256 7f8df825587ae65998cfa433cae0bdcaecb000b2e0d87020d2781e29f1d14bcf), so the
// download is pinned here, and Strata checks each package's own signature and file manifest again when it installs it.
export const STRATA_VERSION = 'v0.2.30'
const RELEASES = 'https://github.com/Niko1221/Strata/releases/download/'
const extract = tetheredExecFile({ kind: 'extract' })
const probe = tetheredExecFile({ kind: 'probe' })
const provision = tetheredExecFile({ kind: 'provision' })
const adapter = fileURLToPath(new URL('./strata-run.py', import.meta.url))
/** Written last by a finished install; a version folder without it is a broken install and is replaced. */
const COMPLETE = '.turbollm-complete'

export interface StrataAsset { name: string; url: string; digest: string; dir: 'control' | 'package' | 'feed' }
type Pin = readonly [release: string, name: string, sha256: string]

// Windows and Linux Control are listed in the feed's control.packages. The macOS Control is not (Strata ships the Mac build of a
// release a few days later, and v0.2.30's feed lists no Mac Control yet), so its pin comes from the release's install-manifest.txt
// and was checked against the downloaded asset. Its engine packages below are in the feed like every other platform's.
const CONTROL: Record<string, Pin> = {
  'windows-x86_64': ['v0.2.30', 'strata-control-0.1.79-windows-x86_64.zip', '4030f65db047f78a5eb07c308122b5744243692dd8a9a1df17ef3735d90ea4a5'],
  'linux-x86_64': ['v0.2.30', 'strata-control-0.1.79-linux-x86_64.tar.gz', 'f64712d2f998e2bbc224d7958eeff73ce8992126d00ec9a64d43a5da8b424997'],
  'macos-arm64': ['v0.2.30', 'strata-control-0.1.77-macos-arm64.tar.gz', '0bc5d71cad5a5a1ec324878bb16538413d9d5725e549c46a070baafdb90f7566'],
}

// The Strata engine and the engine of each model shape (Hy4-Flash, Inkling-2, Ling-3.2, the Qwen4 tiers), per platform and build.
const ENGINES: Record<string, readonly Pin[]> = {
  'linux-x86_64/cuda13': [
    ['v0.2.25', 'strata-engine-0.1.73-linux-x86_64-cuda-cuda13.tar.gz', 'cb26b74a4e62b0f820e600e3dad0d30d33bb69f8de0f2ad3916f9c882cee41a2'],
    ['v0.2.21', 'strata-hy4-0.1.67-linux-x86_64-cuda-cuda13.tar.gz', 'e411b07ef992be79a64a3af66f92cb53ec58115f25f1dc6b591042832e0e1f99'],
    ['v0.2.25', 'strata-inkling-0.1.73-linux-x86_64-cuda-cuda13.tar.gz', '80ada2c5b61606b2e2d655181b4eabada15b63e38989e840ecd59ba26a1107f4'],
    ['v0.2.25', 'strata-ling32-0.1.73-linux-x86_64-cuda-cuda13.tar.gz', '93d58427a23caf3206fa3bfcfed9ef039029ba22e03f15432909fd7402ea9e81'],
    ['v0.2.30', 'strata-q4-lite-0.1.79-linux-x86_64-cuda-cuda13.tar.gz', '86058b4f6d539ec4996482e623a42451b4be27dc43c04ed0eeecd0d0033b90a6'],
  ],
  'linux-x86_64/cuda12': [
    ['v0.2.25', 'strata-engine-0.1.73-linux-x86_64-cuda-cuda12.tar.gz', 'cd273b6d354f6e0cc96fe71fde543b5b18e484b7e407b964c2151d6b76de9676'],
    ['v0.2.21', 'strata-hy4-0.1.67-linux-x86_64-cuda-cuda12.tar.gz', '4e69521a14e9a5845b319b8b16b9fdd14a26875837b0814e6ea5f07f8ba5ee1f'],
    ['v0.2.25', 'strata-inkling-0.1.73-linux-x86_64-cuda-cuda12.tar.gz', '3253833b3302480619dea38feefcd236f2cfe2b1bbb3edbae242330b59e1df93'],
    ['v0.2.25', 'strata-ling32-0.1.73-linux-x86_64-cuda-cuda12.tar.gz', '6ae3a614bc9461cf29122ba243ae85b83bf86fcdfe8975e69e24f2ef7cda8883'],
    ['v0.2.30', 'strata-q4-lite-0.1.79-linux-x86_64-cuda-cuda12.tar.gz', '20ccd6096ab17da3182ec3f11cdf57eeecf38ecaada5b8a672a61bd06f6da1ed'],
  ],
  'windows-x86_64/cuda13': [
    ['v0.2.25', 'strata-engine-0.1.73-windows-x86_64-cuda-cuda13.tar.gz', '565f9ef08481ea807edc19f9ea6f9b30356758089c0eb2bf6265e84c3379b186'],
    ['v0.2.21', 'strata-hy4-0.1.67-windows-x86_64-cuda-cuda13.tar.gz', '716de060a5ea64892375de0d40854f430b1aa013f9d305c98077be55779ff511'],
    ['v0.2.25', 'strata-inkling-0.1.73-windows-x86_64-cuda-cuda13.tar.gz', 'e60431ab33d5bdb13f2380392cd8412097e3ba80a3aca1aaae61acb1e4db9b8e'],
    ['v0.2.25', 'strata-ling32-0.1.73-windows-x86_64-cuda-cuda13.tar.gz', '4f69e6be41e4fde8099e11c6b949f4dec406b1d995e30419e503b1c8fb8c2111'],
    ['v0.2.30', 'strata-q4-lite-0.1.79-windows-x86_64-cuda-cuda13.tar.gz', 'b0c3e95ac45bc3dd25aa7139e426fb53cc9fbbe9b3ca7d05f73c95d927d90425'],
  ],
  'windows-x86_64/cuda12': [
    ['v0.2.25', 'strata-engine-0.1.73-windows-x86_64-cuda-cuda12.tar.gz', '0283ac99a37ba8e8bae245d0a7a2934aac5358c604b42ef97fa8825261280944'],
    ['v0.2.21', 'strata-hy4-0.1.67-windows-x86_64-cuda-cuda12.tar.gz', '27ce2ff9d01397237078de40a1c88003eef242f4afceab5b74c0e99fd70fed65'],
    ['v0.2.25', 'strata-inkling-0.1.73-windows-x86_64-cuda-cuda12.tar.gz', '239e74bf821e579799da8c64b2677fec7a8b88d6e2c41873e0e6de6ccfab59c7'],
    ['v0.2.25', 'strata-ling32-0.1.73-windows-x86_64-cuda-cuda12.tar.gz', 'd4da71d1fa13745b2d37b289d422610ab454294c058ba81024032885f9602588'],
    ['v0.2.30', 'strata-q4-lite-0.1.79-windows-x86_64-cuda-cuda12.tar.gz', '54c7c99d548f90021e8a748838bc98f1cebdd483348ece4e32679f1a0b9915d5'],
  ],
  'macos-arm64/metal': [
    ['v0.2.25', 'strata-engine-0.1.73-macos-arm64-metal.tar.gz', '16dd2e3ab8881bdfb321d6eb444fbd8904e66ca1043a7b37bd4b8e106d2c4f14'],
    ['v0.2.21', 'strata-hy4-0.1.67-macos-arm64-metal.tar.gz', '000492ed6826b945a6f56c1470a3fb130cd3baeb5ad600475b950cd00892743f'],
    ['v0.2.25', 'strata-inkling-0.1.73-macos-arm64-metal.tar.gz', '7329a34219d9557ba54ea1342b647e29ae6179691ddd4fde2aeb57aba0ad9cd7'],
    ['v0.2.25', 'strata-ling32-0.1.73-macos-arm64-metal.tar.gz', '9764884075bce55426fd7741b2556040994a256d9b0d82b44893512464a42f97'],
    ['v0.2.29', 'strata-q4-lite-0.1.77-macos-arm64-metal.tar.gz', '16438884c4b57e53494457bb6ab0bf825bfd81db132d725e9383519efca408ab'],
  ],
}

/** The release's signed feed itself, kept in the install. Strata's setup reads a feed when it prepares a model and installs any newer
 *  engine it lists, so without this a load would fetch whatever the live feed says (Inkling 0.1.83, 467 MB, over the pinned 0.1.73
 *  on Kaggle). Pointed at this copy (STRATA_UPDATE_FEED in strata-run.py), it finds the pinned engines current and downloads nothing. */
const FEED: readonly Pin[] = [
  ['v0.2.30', 'strata-feed.json', '7f8df825587ae65998cfa433cae0bdcaecb000b2e0d87020d2781e29f1d14bcf'],
  ['v0.2.30', 'strata-feed.json.sig', '0f72e1b772b8c3b6dc42dea029e864e1c5af56afc14aa8f2eb1dee675f9702eb'],
]

const TARGETS: Record<string, string> = { 'win32-x64': 'windows-x86_64', 'linux-x64': 'linux-x86_64', 'darwin-arm64': 'macos-arm64' }

/** The CUDA build for this card and driver. CUDA 13 needs a 580+ driver (CUDA 13.0) and compute capability 7.5 or newer; the CUDA 12
 *  build needs a 575+ driver (CUDA 12.9) and also runs Pascal and Volta. An unknown driver gets the CUDA 12 build. */
export function strataCudaBuild(cuda: string | null, caps: number[]): { build: 'cuda12' | 'cuda13' } | { refusal: string } {
  const version = cuda ? Number.parseFloat(cuda) : null
  if (caps.some(cc => cc < 6)) return { refusal: 'Strata needs an NVIDIA GPU with compute capability 6.0 (Pascal) or newer.' }
  if (version !== null && version < 12.9) return { refusal: 'Strata needs NVIDIA driver 575 or newer (CUDA 12.9). Update the GPU driver, then install again.' }
  if (version !== null && version >= 13 && !caps.some(cc => cc < 7.5)) return { build: 'cuda13' }
  return { build: 'cuda12' }
}

/** The pinned Control and engine packages for this host, or null when Strata has no build for it. */
export function strataPackages(vendor: GpuVendor, platform: string = process.platform, arch: string = process.arch, build: 'cuda12' | 'cuda13' = 'cuda13'): StrataAsset[] | null {
  const target = TARGETS[`${platform}-${arch}`]
  if (!target || vendor !== (platform === 'darwin' ? 'apple' : 'nvidia')) return null
  const engines = ENGINES[`${target}/${platform === 'darwin' ? 'metal' : build}`]
  const asset = ([release, name, digest]: Pin, dir: StrataAsset['dir']): StrataAsset => ({ name, url: RELEASES + release + '/' + name, digest, dir })
  return [asset(CONTROL[target], 'control'), ...engines.map(pin => asset(pin, 'package')), ...FEED.map(pin => asset(pin, 'feed'))]
}

export function strataBinPath(root: string) {
  return join(root, 'strata', STRATA_VERSION, 'control', 'strata.py')
}

/** Installed means the last install of this version finished, not merely that strata.py is on disk. */
export function strataInstalled(root: string): boolean {
  return existsSync(join(root, 'strata', STRATA_VERSION, COMPLETE))
}

function python(control: string) {
  return join(control, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
}

/** The install's copy of the release's signed feed (strata-feed.json and its .sig). */
export function strataFeedDir(bin: string) {
  return join(dirname(dirname(bin)), 'feed')
}

/** Strata's own component folder for an install: every engine package goes here through `strata components install-file`. */
export function strataComponentsDir(bin: string) {
  return join(dirname(dirname(bin)), 'components')
}

export interface StrataInstallDeps {
  fetchImpl?: typeof fetch
  /** The packages to install instead of the pinned ones (tests). */
  assets?: StrataAsset[]
  /** The CUDA version the driver supports and the GPUs' compute capabilities (nvidia-smi). */
  gpu?: () => Promise<{ cuda: string | null; caps: number[] }>
  /** Unpacks one archive into a folder. */
  unpack?: (archive: string, dest: string, signal: AbortSignal) => Promise<void>
  /** Runs Strata Control's Python with the given arguments and environment (the package install). */
  control?: (python: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal) => Promise<void>
  platform?: string
  arch?: string
}

async function defaultUnpack(archive: string, dest: string, signal: AbortSignal) {
  const windowsTar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  if (archive.endsWith('.zip') && process.platform === 'win32' && existsSync(windowsTar)) {
    // The control zip contains a complete Python distribution. System bsdtar handles its long paths.
    await extract(windowsTar, ['-xf', archive, '-C', dest], { windowsHide: true, signal })
  } else {
    await extractArchive(archive, dest)
  }
}

async function defaultControl(py: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal) {
  try {
    await provision(py, args, { env, signal, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 30 * 60_000 })
  } catch (error) {
    const out = `${(error as { stdout?: string }).stdout ?? ''}\n${(error as { stderr?: string }).stderr ?? ''}`.trim()
    throw new Error(out.split(/\r?\n/).slice(-6).join('\n') || String(error))
  }
}

export async function installStrata(root: string, vendor: GpuVendor, progress: (p: ProvisionProgress) => void, signal: AbortSignal, deps: StrataInstallDeps = {}) {
  const platform = deps.platform ?? process.platform
  const arch = deps.arch ?? process.arch
  let build: 'cuda12' | 'cuda13' = 'cuda13'
  if (vendor === 'nvidia' && TARGETS[`${platform}-${arch}`]) {
    const gpu = deps.gpu ? await deps.gpu() : await Promise.all([driverMaxCuda(), nvidiaComputeCaps()]).then(([cuda, caps]) => ({ cuda, caps }))
    const pick = strataCudaBuild(gpu.cuda, gpu.caps)
    if ('refusal' in pick) throw new Error(pick.refusal)
    build = pick.build
  }
  const pinned = strataPackages(vendor, platform, arch, build)
  const assets = pinned && (deps.assets ?? pinned)
  if (!assets) throw new Error('Strata needs an NVIDIA GPU on Windows x64 or Linux x64, or an Apple Silicon Mac.')
  const bin = strataBinPath(root)
  const version = dirname(dirname(bin))
  if (strataInstalled(root)) return bin
  // An earlier install that stopped half-way (a closed app, a full disk) leaves a version folder without the marker: start over.
  await rm(version, { recursive: true, force: true })
  await mkdir(version, { recursive: true })
  const unpack = deps.unpack ?? defaultUnpack
  const control = deps.control ?? defaultControl
  const downloads = join(version, '.downloads')
  try {
    await mkdir(downloads)
    for (const [i, asset] of assets.entries()) {
      if (asset.dir === 'feed') await mkdir(strataFeedDir(bin), { recursive: true })
      const archive = join(asset.dir === 'feed' ? strataFeedDir(bin) : downloads, asset.name)
      await downloadFile(asset.url, archive, p => progress({ ...p, part: i + 1, parts: assets.length }), signal, deps.fetchImpl ?? fetch, { expectedSha256: asset.digest })
      signal.throwIfAborted()
      if (asset.dir === 'feed') continue
      if (asset.dir === 'control') {
        await mkdir(join(version, 'control'))
        await unpack(archive, join(version, 'control'), signal)
        if (!existsSync(python(join(version, 'control'))) || !existsSync(bin)) throw new Error('Incomplete Strata release archive.')
      } else {
        // Strata checks the package's signature and every file against its manifest, then test-starts the engine (--version).
        // Not -I: that drops strata.py's own folder from sys.path, and Strata imports its modules from there. -E and -s still keep out
        // PYTHON* variables and the user's site-packages; -X utf8 does what PYTHONUTF8 would.
        const env = { ...process.env, STRATA_COMPONENTS_DIR: strataComponentsDir(bin), PYTHONUTF8: '1', PYTHONNOUSERSITE: '1' }
        await control(python(join(version, 'control')), ['-E', '-s', '-X', 'utf8', '-u', bin, 'components', 'install-file', archive, '--output', 'json'], env, signal)
      }
      await rm(archive, { force: true })
    }
    signal.throwIfAborted()
    await rm(downloads, { recursive: true, force: true })
    await writeFile(join(version, COMPLETE), STRATA_VERSION + '\n')
    return bin
  } catch (error) {
    await rm(version, { recursive: true, force: true })
    throw error
  }
}

export function strataCommand(bin: string, model: string, mode: 'check' | 'serve', port = 0, context = 8192) {
  const control = dirname(bin)
  return { cmd: python(control), args: ['-I', '-u', adapter, mode, control, model, String(port), String(context || 8192)] }
}

type ProbeRunner = (cmd: string, args: string[], opts: { timeout: number; windowsHide: boolean }) => Promise<unknown>

/** The check's verdict per model file, so the route's check and the manager's do not both run it for one load. */
const checked = new Map<string, Promise<void>>()
const CHECK_TIMEOUT_MS = 60_000

/** Asks the installed Strata whether it can run this file. A clear refusal throws with Strata's reason. A timeout, or an answer that
 *  cannot be read, is logged and the load goes on: the engine's own start then says what is wrong. */
export function checkStrataModel(bin: string, model: string): Promise<void> {
  let key = `${bin}\0${model}`
  try { const s = statSync(model); key += `\0${s.size}\0${s.mtimeMs}` } catch { /* the check reports the missing file */ }
  const hit = checked.get(key)
  if (hit) return hit
  const { cmd, args } = strataCommand(bin, model, 'check')
  const result = probeRunner(cmd, args, { timeout: CHECK_TIMEOUT_MS, windowsHide: true }).then(() => undefined, (error: unknown) => {
    const e = error as { stderr?: string; killed?: boolean; signal?: string | null; code?: unknown }
    // A spawn failure (ENOENT, EACCES: the installed Python is missing or cannot run) is no answer about the file: it is a broken install.
    // Only those two: other string codes (ERR_CHILD_PROCESS_STDIO_MAXBUFFER, ABORT_ERR) are not a missing Python.
    if ((e.code === 'ENOENT' || e.code === 'EACCES') && !e.killed) {
      checked.delete(key)
      throw new Error(`Strata's Python could not start (${e.code}). Reinstall Strata from Engines.`)
    }
    const detail = e.stderr?.trim()
    if (e.killed || e.signal || !detail) {
      console.warn(`[strata] the pre-load check ${e.killed || e.signal ? 'timed out' : 'gave no reason'}; loading anyway`)
      return
    }
    checked.delete(key)
    throw new Error(detail)
  })
  checked.set(key, result)
  // Only for a short while: the files, or the installed Strata, can change between loads.
  setTimeout(() => { if (checked.get(key) === result) checked.delete(key) }, 5 * 60_000).unref()
  return result
}

let probeRunner: ProbeRunner = probe
/** For tests: the process the pre-load check runs (the real one when omitted). Also forgets earlier verdicts. */
export function setStrataProbe(run?: ProbeRunner) {
  probeRunner = run ?? probe
  checked.clear()
}
