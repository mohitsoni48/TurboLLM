import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tetheredExecFile } from '../util/tether'
import { checkBuildPrereqs, type BuildPrereqs } from './build-prereqs'
import { buildNodeReuseEnv } from './build-runner'

export const MOSHI_COMMIT = 'f1fabbd14a506076d4d0a9755811598220ee9e13'

export const PERSONAPLEX_LICENSE_REQUIRED =
  'Installing moshi.cpp needs you to accept the NVIDIA Open Model License that PersonaPlex is released under. ' +
  'Install it from Engines, where the licence is shown, or send {"acceptModelLicense": true} once you have read it.'
const run = tetheredExecFile({ kind: 'provision' })
const native = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../../native/moshi/' : './moshi/', import.meta.url))
const filename = process.platform === 'win32' ? 'moshi-worker.exe' : 'moshi-worker'
export const moshiBin = (root: string) => join(root, 'moshi', MOSHI_COMMIT, filename)
/** The supervisor runs from the app's own copy, so an app update that changes it takes effect without a rebuild. */
export const moshiServerScript = join(native, 'server.mjs')

/** The supervisor's command: `node server.mjs <port> <model> <worker> <device>` (see native/moshi/server.mjs). */
export function moshiServerCommand(workerBin: string, modelPath: string, port: number): { cmd: string; args: string[] } {
  let device = 'CPU'
  try { device = readFileSync(join(dirname(workerBin), 'device'), 'utf8').trim() || 'CPU' } catch { /* built before the device file: CPU */ }
  return { cmd: process.execPath, args: [moshiServerScript, String(port), modelPath, workerBin, device] }
}

async function cmakePath(): Promise<string> {
  if (process.platform === 'win32') {
    const vswhere = join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
    if (existsSync(vswhere)) {
      const { stdout } = await run(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.CMake.Project', '-find', 'Common7\\IDE\\CommonExtensions\\Microsoft\\CMake\\CMake\\bin\\cmake.exe'])
      const bundled = stdout.trim().split(/\r?\n/)[0]
      if (bundled && existsSync(bundled)) return bundled
    }
  }
  return 'cmake'
}

/** The build tools moshi.cpp needs that this host lacks, named for the user: CMake (unless Visual Studio
 *  bundles one) and a C++ compiler (MSVC on Windows, gcc or clang elsewhere). Empty when the build can start. */
export function missingMoshiTools(prereqs: BuildPrereqs, bundledCmake: boolean): string[] {
  if (!prereqs.supported) return []
  const missing = (id: string) => prereqs.tools.some(t => t.id === id && !t.found)
  const names: string[] = []
  if (!bundledCmake && missing('cmake')) names.push('CMake 3.24 or newer')
  if (missing('msvc')) names.push('Visual Studio Build Tools with the C++ workload')
  if (missing('gcc')) names.push('a C++ compiler (gcc or clang)')
  return names
}

export async function installMoshi(root: string, nvidia: boolean, signal: AbortSignal): Promise<string> {
  const bin = moshiBin(root)
  if (existsSync(bin)) return bin
  const parent = dirname(dirname(bin))
  await mkdir(parent, { recursive: true })
  const stage = await mkdtemp(join(parent, '.compile-'))
  try {
    const cmake = await cmakePath()
    const absent = missingMoshiTools(await checkBuildPrereqs(), cmake !== 'cmake')
    if (absent.length) throw new Error(`moshi.cpp is built from source and needs ${absent.join(' and ')}. Install ${absent.length > 1 ? 'them' : 'it'}, then install moshi.cpp again.`)
    let cuda = false
    if (nvidia) {
      try { await run('nvcc', ['--version'], { signal }); cuda = true } catch { signal.throwIfAborted() }
    }
    const build = join(stage, 'build')
    const opts = { signal, env: { ...process.env, ...buildNodeReuseEnv(process.platform) }, maxBuffer: 32 * 1024 * 1024 }
    async function compile(withCuda: boolean) {
      await run(cmake, ['-S', native, '-B', build, '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_BUILD_RPATH_USE_ORIGIN=ON', '-DGGML_CUDA=' + (withCuda ? 'ON' : 'OFF')], opts)
      await run(cmake, ['--build', build, '--config', 'Release', '--target', 'moshi-worker', '--parallel', '4'], opts)
    }
    try { await compile(cuda) } catch (error) {
      if (!cuda || signal.aborted) throw error
      console.warn('moshi.cpp CUDA build failed; retrying the pinned source build for CPU:', String(error).slice(-1200))
      cuda = false
      await compile(false)
    }
    const out = [join(build, 'bin', 'Release'), join(build, 'bin')].find(p => existsSync(join(p, filename)))
    if (!out) throw new Error('CMake did not produce moshi-worker')
    await writeFile(join(out, 'device'), cuda ? 'CUDA0' : 'CPU')
    signal.throwIfAborted()
    await rename(out, dirname(bin))
    return bin
  } finally { await rm(stage, { recursive: true, force: true }) }
}
