// What whisper-server said about its device, kept as its output goes on. Pure: no process, no port.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keepDeviceLines, parseWhisperDevice } from './whisper-server'

/** whisper.cpp b5454's CUDA build starting on the RTX 5070 Ti (spike S-W1, verbatim), with the model-load lines that
 *  come between CUDA's own adapter line and whisper's verdict. */
const CUDA_START = [
  'ggml_cuda_init: found 1 CUDA devices (Total VRAM: 16275 MiB):',
  '  Device 0: NVIDIA GeForce RTX 5070 Ti, compute capability 12.0, VMM: yes, VRAM: 16275 MiB',
  'load_backend: loaded CUDA backend from C:\\whisper\\server-gpu\\Release\\ggml-cuda.dll',
  'load_backend: loaded CPU backend from C:\\whisper\\server-gpu\\Release\\ggml-cpu-alderlake.dll',
  'whisper_init_with_params_no_state: use gpu    = 1',
  'whisper_init_with_params_no_state: gpu_device = 0',
  'whisper_init_with_params_no_state: backends   = 2',
  ...Array.from({ length: 26 }, (_, i) => `whisper_model_load: n_text_layer  = ${i}`),
  'whisper_model_load:        CUDA0 total size =   147.37 MB',
  'whisper_backend_init_gpu: device 0: CUDA0 (type: 1)',
  'whisper_backend_init_gpu: found GPU device 0: CUDA0 (type: 1, cnt: 0)',
  'whisper_backend_init_gpu: using CUDA0 backend',
]

/** What it prints after it is ready: its init-state lines, then lines for each request. */
const LATER_OUTPUT = Array.from({ length: 45 }, (_, i) => `whisper_print_timings:   total time = ${i}.00 ms`)

test('the device verdict outlives the output after it: the adapter name and the memory kind stay once printed', () => {
  let kept: string[] = []
  const verdicts: string[] = []
  for (const line of [...CUDA_START, ...LATER_OUTPUT]) {
    kept = keepDeviceLines(kept, [line])
    const device = parseWhisperDevice(kept)
    if (device) verdicts.push(`${device.name}|${device.memory}`)
  }
  assert.deepEqual([...new Set(verdicts)], ['NVIDIA GeForce RTX 5070 Ti|dedicated'])
  assert.equal(verdicts.length, LATER_OUTPUT.length + 1)
})

test('only the lines that say which device are kept, at most 40 of them', () => {
  const kept = keepDeviceLines([], [...CUDA_START, ...LATER_OUTPUT])
  assert.deepEqual(kept, [CUDA_START[1], ...CUDA_START.slice(-3).filter((l) => !l.includes('found GPU'))])
  const many = Array.from({ length: 50 }, (_, i) => `whisper_backend_init_gpu: device ${i}: CUDA${i} (type: 1)`)
  assert.equal(keepDeviceLines([], many).length, 40)
})
