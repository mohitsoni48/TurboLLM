import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WHISPER_BUILD } from './whisper-binary'
import { GPU_BUILDS, gpuBuildFor, gpuBuildUrl, type GpuBuild } from './whisper-gpu-builds'

const CUDA_12_4: GpuBuild = {
  backend: 'cuda',
  source: 'upstream',
  asset: {
    name: 'whisper-bin-win-cuda-12.4.0-x64.zip',
    sha256: 'afef0b881c500958921c3f5523b50e59ee2ec9b6f5cbd25b324c51ed308a957a',
    sizeBytes: 684913404,
  },
}

test('the table has one GPU build: whisper.cpp\'s CUDA 12.4 build for Windows x64 with an NVIDIA card (spike S-W1)', () => {
  assert.deepEqual(GPU_BUILDS, [{ platform: 'win32', arch: 'x64', vendors: ['nvidia'], build: CUDA_12_4 }])
})

test('an upstream build downloads from the whisper.cpp release the CPU build is pinned to', () => {
  assert.equal(gpuBuildUrl(CUDA_12_4), `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_BUILD}/whisper-bin-win-cuda-12.4.0-x64.zip`)
})

test('a TurboLLM-built build downloads from its own release on the TurboLLM repository', () => {
  const ours: GpuBuild = { ...CUDA_12_4, source: 'turbollm', releaseTag: 'whisper-b5454-r1' }
  assert.equal(gpuBuildUrl(ours), 'https://github.com/mohitsoni48/TurboLLM/releases/download/whisper-b5454-r1/whisper-bin-win-cuda-12.4.0-x64.zip')
})

test('gpuBuildFor offers the CUDA build only on Windows x64 with an NVIDIA card', () => {
  assert.deepEqual(gpuBuildFor('win32', 'x64', 'nvidia'), CUDA_12_4)
  for (const vendor of ['amd', 'intel', 'apple', 'arm', 'qualcomm', 'unknown'] as const) {
    assert.equal(gpuBuildFor('win32', 'x64', vendor), null, vendor)
  }
  for (const [platform, arch] of [['linux', 'x64'], ['darwin', 'arm64'], ['android', 'arm64'], ['win32', 'arm64']] as const) {
    assert.equal(gpuBuildFor(platform, arch, 'nvidia'), null, `${platform}-${arch}`)
  }
})
