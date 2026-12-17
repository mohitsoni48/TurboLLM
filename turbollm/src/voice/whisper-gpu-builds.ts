// Which GPU build of whisper-server a machine can get, as data: one row per build that has run on real hardware of its
// kind (ADR-503; ADR-239 and ADR-432: no row for a build nobody has run). The CPU build stays beside it as the fallback
// (whisper-binary.ts installs both).
//
// PURE: no I/O.
import type { SttGpuBackend } from '../contract/voice'
import type { GpuVendor } from '../sysinfo/sysinfo'
import { WHISPER_BUILD, WHISPER_REPO } from './whisper-binary'

export interface GpuBuild {
  backend: SttGpuBackend
  /** 'upstream': whisper.cpp's own release at WHISPER_BUILD; 'turbollm': a build TurboLLM publishes itself. */
  source: 'upstream' | 'turbollm'
  asset: { name: string; sha256: string; sizeBytes: number }
  /** For 'turbollm' only: the release tag on the TurboLLM repository, e.g. `whisper-b5454-r1`. */
  releaseTag?: string
}

export interface GpuBuildRow {
  platform: NodeJS.Platform
  arch: string
  vendors: readonly GpuVendor[]
  build: GpuBuild
}

const TURBOLLM_REPO = 'mohitsoni48/TurboLLM'

/** Rows in priority order: the first whose platform, arch and vendor match the machine's primary GPU wins. */
export const GPU_BUILDS: readonly GpuBuildRow[] = [
  {
    // Spike S-W1 (2026-12-13): ran on an RTX 5070 Ti (compute capability 12.0) through the driver's PTX JIT.
    platform: 'win32', arch: 'x64', vendors: ['nvidia'],
    build: {
      backend: 'cuda',
      source: 'upstream',
      asset: {
        name: 'whisper-bin-win-cuda-12.4.0-x64.zip',
        sha256: 'afef0b881c500958921c3f5523b50e59ee2ec9b6f5cbd25b324c51ed308a957a',
        sizeBytes: 684913404,
      },
    },
  },
]

/** The GPU build for this machine, or null when there is none to install. */
export function gpuBuildFor(platform: NodeJS.Platform, arch: string, vendor: GpuVendor): GpuBuild | null {
  const row = GPU_BUILDS.find((r) => r.platform === platform && r.arch === arch && r.vendors.includes(vendor))
  return row?.build ?? null
}

export function gpuBuildUrl(build: GpuBuild): string {
  return build.source === 'upstream'
    ? `https://github.com/${WHISPER_REPO}/releases/download/${WHISPER_BUILD}/${build.asset.name}`
    : `https://github.com/${TURBOLLM_REPO}/releases/download/${build.releaseTag}/${build.asset.name}`
}
