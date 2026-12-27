import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { engineAcceptsFormat, engineModelAlias, engineRejectsAudioModel, ENGINE_MODEL_ALIAS, manualLoadRefusal, modelIncompatibility, refusedOnEveryEngine } from './compat'
import type { JevInfo } from '../models/jev'
import { vllmServerCommand, vllmServeBlocker, classifyVllmBlocker } from './vllm'
import { UvloopPreflight } from './py-engine-blocker'
import { mlxServerCommand, mlxSamplingArgs } from './mlx'
import { mlxVlmServerCommand } from './mlx-vlm'

test('engineAcceptsFormat: gguf for llama.cpp forks, mlx for python engines', () => {
  assert.equal(engineAcceptsFormat({ kind: 'llama-server' }, 'gguf'), true)
  assert.equal(engineAcceptsFormat({ kind: 'llama-server' }, 'mlx'), false)
  assert.equal(engineAcceptsFormat({ kind: 'mlx' }, 'mlx'), true)
  assert.equal(engineAcceptsFormat({ kind: 'mlx' }, 'gguf'), false)
  assert.equal(engineAcceptsFormat({ kind: 'vllm' }, 'mlx'), true)
  assert.equal(engineAcceptsFormat({ kind: 'vllm' }, 'gguf'), false)
  assert.equal(engineAcceptsFormat({ kind: 'mlx-vlm' }, 'mlx'), true)
  assert.equal(engineAcceptsFormat({ kind: 'mlx-vlm' }, 'gguf'), false)
})

test('engineAcceptsFormat: koboldcpp + llamafile are GGUF engines (Phase 4)', () => {
  assert.equal(engineAcceptsFormat({ kind: 'koboldcpp' }, 'gguf'), true)
  assert.equal(engineAcceptsFormat({ kind: 'koboldcpp' }, 'mlx'), false)
  assert.equal(engineAcceptsFormat({ kind: 'llamafile' }, 'gguf'), true)
  assert.equal(engineAcceptsFormat({ kind: 'llamafile' }, 'mlx'), false)
})

// A load the user asks for by hand is started on the selected engine whatever the model's format, audio tower or Jev
// vLLM requirement, and fails with that engine's own error; only a Laya model, which never loads on the selected engine,
// is refused for want of the Laya engine. The automatic loads keep modelIncompatibility's refusal.
test('manualLoadRefusal: only a Laya model with no Laya engine is refused', () => {
  const base = { format: 'gguf' as const, audio: false, jev: undefined, laya: undefined }
  assert.equal(manualLoadRefusal({ kind: 'koboldcpp' }, { ...base, format: 'litertlm' }), null)
  assert.equal(manualLoadRefusal({ kind: 'vllm' }, base), null)
  assert.equal(manualLoadRefusal({ kind: 'llama-server' }, { ...base, format: 'mlx', jev: {} as JevInfo }), null)
  assert.equal(manualLoadRefusal({ kind: 'rapid-mlx' }, { ...base, format: 'mlx', audio: true }), null)
  assert.equal(manualLoadRefusal({ kind: 'llama-server' }, { ...base, arch: 'ggmlc' }), null)
  const laya = { ...base, format: 'mlx' as const, laya: {} as NonNullable<Parameters<typeof manualLoadRefusal>[1]['laya']> }
  assert.equal(manualLoadRefusal({ kind: 'llama-server' }, laya)?.code, 'needs_laya')
  assert.equal(manualLoadRefusal({ kind: 'laya' }, laya), null)
  // The automatic loads' rule is unchanged.
  assert.equal(modelIncompatibility({ kind: 'koboldcpp' }, { ...base, format: 'litertlm' })?.code, 'format')
})

// Regression: Rapid-MLX's bundled mlx_vlm double-transposes gemma4's audio-tower conv
// weights (confirmed live, reproduced even on the latest available mlx-vlm 0.6.4) — not
// a missing file, not fixable by re-downloading. mlx-vlm itself is excluded too — Rapid-MLX
// vendors the same mlx_vlm sanitizer code, so the bug is upstream in mlx-vlm, not something
// Rapid-MLX introduced (verified by reading the installed mlx-vlm package source; not yet
// reproduced live against plain mlx-vlm — see mlx-vlm.ts's docblock). Plain MLX never
// attempts VLM/audio loading and is unaffected; vision-only models (no audio tower) are
// not excluded either.
test('engineRejectsAudioModel: true for rapid-mlx and mlx-vlm only', () => {
  assert.equal(engineRejectsAudioModel('rapid-mlx'), true)
  assert.equal(engineRejectsAudioModel('mlx-vlm'), true)
  assert.equal(engineRejectsAudioModel('mlx'), false)
  assert.equal(engineRejectsAudioModel('vllm'), false)
  assert.equal(engineRejectsAudioModel('llama-server'), false)
})

const OPENJEV: JevInfo = {
  labels: ['contradiction', 'entailment', 'neutral'],
  nliTemplate: 'Premise: {premise}\nHypothesis: {hypothesis}',
  architecture: 'Qwen3_5ForSequenceClassification',
  verified: true,
}
const JEV_ENTRY = { format: 'mlx', audio: false, jev: OPENJEV } as const
const PLAIN_GGUF = { format: 'gguf', audio: false } as const
const PLAIN_MLX = { format: 'mlx', audio: false } as const
const AUDIO_MLX = { format: 'mlx', audio: true } as const
// The refusal messages name the selected engine and what it cannot run, and no other engine: they said which engine
// to activate or switch to, advice the owner's rule forbids (a model loads only on the engine the user selected).
const NEEDS_VLLM_MESSAGES: Record<string, string> = {
  'llama-server': "llama.cpp can't run this Jev model.",
  mlx: "MLX can't run this Jev model.",
  'rapid-mlx': "Rapid-MLX can't run this Jev model.",
  'mlx-vlm': "MLX-VLM can't run this Jev model.",
  koboldcpp: "KoboldCpp can't run this Jev model.",
}

for (const [engineKind, message] of Object.entries(NEEDS_VLLM_MESSAGES)) {
  test(`modelIncompatibility: a Jev model on ${engineKind} needs vLLM`, () => {
    assert.deepEqual(modelIncompatibility({ kind: engineKind }, JEV_ENTRY), {
      code: 'needs_vllm',
      label: 'Needs vLLM (Linux or WSL2)',
      message,
    })
  })
}

test('modelIncompatibility: a Jev model on vLLM is loadable', () => {
  assert.equal(modelIncompatibility({ kind: 'vllm' }, JEV_ENTRY), null)
})

test('modelIncompatibility: a GGUF model on vLLM is a format mismatch that needs llama.cpp', () => {
  assert.deepEqual(modelIncompatibility({ kind: 'vllm' }, PLAIN_GGUF), {
    code: 'format',
    label: 'needs llama.cpp',
    message: "vLLM can't run this GGUF model.",
  })
})

// SGLang serves the same HF safetensors directories as vLLM. It used to fall through to the
// llama.cpp GGUF default: every safetensors model was refused on it, and a GGUF was launched
// with llama.cpp flags that sglang.launch_server rejects, so nothing could load.
test('modelIncompatibility: SGLang loads safetensors models and refuses GGUF with its own message', () => {
  assert.equal(modelIncompatibility({ kind: 'sglang' }, PLAIN_MLX), null)
  assert.deepEqual(modelIncompatibility({ kind: 'sglang' }, PLAIN_GGUF), {
    code: 'format',
    label: 'needs llama.cpp',
    message: "SGLang can't run this GGUF model.",
  })
})

test('modelIncompatibility: a safetensors model on llama.cpp is a format mismatch that needs MLX or vLLM', () => {
  assert.deepEqual(modelIncompatibility({ kind: 'llama-server' }, PLAIN_MLX), {
    code: 'format',
    label: 'needs MLX or vLLM',
    message: "llama.cpp can't run this safetensors model.",
  })
})

test('modelIncompatibility: the format messages name the selected engine and the format for every engine kind', () => {
  const messageFor = (engineKind: string, entry: typeof PLAIN_GGUF | typeof PLAIN_MLX) =>
    modelIncompatibility({ kind: engineKind }, entry)?.message
  assert.equal(messageFor('mlx', PLAIN_GGUF), "MLX can't run this GGUF model.")
  assert.equal(messageFor('rapid-mlx', PLAIN_GGUF), "Rapid-MLX can't run this GGUF model.")
  assert.equal(messageFor('mlx-vlm', PLAIN_GGUF), "MLX-VLM can't run this GGUF model.")
  assert.equal(messageFor('koboldcpp', PLAIN_MLX), "KoboldCpp can't run this safetensors model.")
  assert.equal(messageFor('llamafile', PLAIN_MLX), "llamafile can't run this safetensors model.")
  assert.equal(messageFor('some-new-kind', PLAIN_MLX), "The selected engine can't run this safetensors model.")
  for (const kind of ['llama-server', 'llamafile', 'koboldcpp', 'mlx', 'rapid-mlx', 'mlx-vlm', 'vllm', 'sglang', 'litert-lm']) {
    for (const entry of [PLAIN_GGUF, PLAIN_MLX, { format: 'litertlm', audio: false } as const]) {
      const message = modelIncompatibility({ kind: kind }, entry)?.message ?? ''
      assert.doesNotMatch(message, /activate|switch|pick|instead|another engine/i, `${kind} ${entry.format}: ${message}`)
    }
  }
})

test('modelIncompatibility: an audio-tower model on Rapid-MLX fails, and needs MLX or vLLM', () => {
  assert.deepEqual(modelIncompatibility({ kind: 'rapid-mlx' }, AUDIO_MLX), {
    code: 'audio',
    label: 'needs MLX or vLLM',
    message:
      'Rapid-MLX cannot load models with an audio tower — the audio encoder fails due to an upstream mlx-vlm bug in the sanitizer for these architectures.',
  })
})

test('modelIncompatibility: an audio-tower model on MLX-VLM is expected to fail', () => {
  assert.deepEqual(modelIncompatibility({ kind: 'mlx-vlm' }, AUDIO_MLX), {
    code: 'audio',
    label: 'needs MLX or vLLM',
    message:
      'MLX-VLM cannot load models with an audio tower — the audio encoder is expected to fail due to an upstream mlx-vlm bug in the sanitizer for these architectures.',
  })
})

test('modelIncompatibility: an audio-tower model on plain MLX is loadable', () => {
  assert.equal(modelIncompatibility({ kind: 'mlx' }, AUDIO_MLX), null)
})

test('modelIncompatibility: needs vLLM wins over a format mismatch for a Jev model', () => {
  assert.equal(modelIncompatibility({ kind: 'llama-server' }, { ...JEV_ENTRY, audio: true })?.code, 'needs_vllm')
})

test('engineModelAlias: fixed alias for mlx/vllm, null (keep caller value) for llama.cpp', () => {
  // mlx-lm / vLLM serve under a fixed name and 404 on TurboLLM's internal key.
  assert.equal(engineModelAlias('mlx'), ENGINE_MODEL_ALIAS)
  assert.equal(engineModelAlias('vllm'), ENGINE_MODEL_ALIAS)
  // llama.cpp ignores the request model field — keep whatever the caller sent.
  assert.equal(engineModelAlias('llama-server'), null)
  assert.equal(engineModelAlias(''), null)
})

test('engineModelAlias: null for koboldcpp + llamafile (they ignore the model field)', () => {
  // Both serve the single loaded model and ignore the request model field, like llama.cpp.
  assert.equal(engineModelAlias('koboldcpp'), null)
  assert.equal(engineModelAlias('llamafile'), null)
})

// mlx-vlm is a third shape, distinct from both the above: mlx_vlm.server resolves the
// request body's `model` field as a REAL, load-bearing model path/repo id on every request
// (passed straight to get_cached_model) — not a fixed serving alias like mlx-lm/vLLM, and
// not ignored like llama.cpp/koboldcpp/llamafile. Callers must thread through the real
// currently-loaded model path (Manager.currentOpts()?.modelPath), not TurboLLM's internal key.
test('engineModelAlias: mlx-vlm echoes the real model path through, not a fixed alias', () => {
  assert.equal(engineModelAlias('mlx-vlm', '/models/qwen2-vl-7b-mlx'), '/models/qwen2-vl-7b-mlx')
  // No path available (e.g. engine not running) — caller falls back to its own default.
  assert.equal(engineModelAlias('mlx-vlm'), null)
  assert.equal(engineModelAlias('mlx-vlm', null), null)
  assert.equal(engineModelAlias('mlx-vlm', undefined), null)
})

test('vllmServerCommand serves under the shared default_model alias', () => {
  const { args } = vllmServerCommand('py', '/models/some dir', 8000, '127.0.0.1')
  const i = args.indexOf('--served-model-name')
  assert.notEqual(i, -1)
  assert.equal(args[i + 1], ENGINE_MODEL_ALIAS)
})

test('classifyVllmBlocker: Windows reports an unsupported platform (ADR-080)', () => {
  assert.match(classifyVllmBlocker('win32', new Error('boom')), /vLLM cannot run on Windows/)
})

test('classifyVllmBlocker: macOS reports a broken environment — uvloop ships macOS wheels, but vLLM is not first-class there', () => {
  const msg = classifyVllmBlocker('darwin', new Error('ModuleNotFoundError: no module named uvloop'))
  assert.doesNotMatch(msg, /cannot run on/i)
  // The catalog calls vLLM on macOS experimental: only uvloop's own support may be asserted.
  assert.doesNotMatch(msg, /macOS is a supported platform/i)
  assert.match(msg, /uvloop itself supports macOS/)
  assert.match(msg, /reinstall/i)
})

test('classifyVllmBlocker: an unverified platform is never claimed as supported', () => {
  const msg = classifyVllmBlocker('freebsd', new Error('ModuleNotFoundError: no module named uvloop'))
  assert.doesNotMatch(msg, /supported platform/i)
  assert.match(msg, /unverified/i)
  assert.match(msg, /reinstall/i)
})

test('classifyVllmBlocker: Linux reports a broken environment, never "no Linux build" (regression)', () => {
  // uvloop ships real manylinux wheels — a Linux import failure is an environment problem
  // (broken/incomplete venv), never a platform limitation. Conflating the two previously
  // told Linux users to switch engines or run under WSL2 for a fixable local install issue.
  const msg = classifyVllmBlocker('linux', new Error('ModuleNotFoundError: no module named uvloop'))
  assert.doesNotMatch(msg, /cannot run on/i)
  assert.match(msg, /reinstall/i)
})

test('classifyVllmBlocker: a missing interpreter (ENOENT) is a broken install, not an unsupported platform', () => {
  const enoent = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
  assert.match(classifyVllmBlocker('linux', enoent), /interpreter not found/i)
})

test('classifyVllmBlocker: CRLF stderr yields a clean last line, with no stray carriage return', () => {
  const stderr = 'Traceback (most recent call last):\r\n  File "<string>", line 1\r\n    ImportError: libcuda.so.1  \r\n\r\n'
  const msg = classifyVllmBlocker('linux', Object.assign(new Error('exit 1'), { stderr }))
  assert.match(msg, /uvloop failed to import: ImportError: libcuda\.so\.1\)/)
  assert.doesNotMatch(msg, /\r/)
})

test('classifyVllmBlocker: a huge stderr line is capped so it cannot bloat the UI message', () => {
  const stderr = `ImportError: ${'x'.repeat(5000)}`
  const msg = classifyVllmBlocker('linux', Object.assign(new Error('exit 1'), { stderr }))
  const detail = msg.slice(msg.indexOf('uvloop failed to import: '), msg.indexOf(')'))
  assert.ok(detail.length < 300, `detail was ${detail.length} chars`)
  assert.match(msg, /…\)/)
})

test('classifyVllmBlocker: the home directory is redacted out of the detail', () => {
  const home = homedir()
  const slashed = home.split('\\').join('/')
  const backslashed = home.split('/').join('\\')
  const stderr = `ImportError: ${slashed}/.turbollm/engines/vllm and ${backslashed}\\venv`
  const msg = classifyVllmBlocker('linux', Object.assign(new Error('exit 1'), { stderr }))
  assert.ok(!msg.includes(slashed), 'forward-slash home leaked')
  assert.ok(!msg.includes(backslashed), 'backslash home leaked')
  assert.match(msg, /~/)
})

// The home directory is injected, so none of these touch process.env (which every test in the
// process shares).
function brokenImport(home: () => string, stderr: string): string {
  return new UvloopPreflight('vLLM', home).classify('linux', Object.assign(new Error('exit 1'), { stderr }))
}

test('UvloopPreflight: a container with HOME=/ does not have every slash rewritten to ~', () => {
  const msg = brokenImport(() => '/', 'ImportError: /usr/lib/x86_64-linux-gnu/libcuda.so.1: cannot open shared object file')
  assert.match(msg, /\/usr\/lib\/x86_64-linux-gnu\/libcuda\.so\.1/)
})

test('UvloopPreflight: the home directory is redacted whatever case Python spelled it in', () => {
  // A case-insensitive filesystem lets Python print `c:\users\owner` for `C:\Users\Owner`.
  const msg = brokenImport(() => 'C:\\Users\\Owner', 'ImportError: c:\\users\\owner\\venv and C:/USERS/OWNER/.turbollm')
  assert.doesNotMatch(msg, /owner/i)
  assert.match(msg, /~/)
})

test('UvloopPreflight: an unreadable home directory does not crash the error message', () => {
  // os.homedir() throws (uv_os_homedir ENOENT) for a uid with no passwd entry and no HOME.
  const unreadable = () => {
    throw new Error('ENOENT: uv_os_homedir')
  }
  const msg = brokenImport(unreadable, 'ImportError: libcuda.so.1')
  assert.match(msg, /uvloop failed to import: ImportError: libcuda\.so\.1\)/)
})

test('vllmServeBlocker returns a clear message when the runtime cannot serve (ADR-080)', async () => {
  // A bogus interpreter path can't import uvloop → the preflight reports a blocker.
  // Only Windows frames that as an unsupported platform; elsewhere (Linux, macOS) it must
  // NOT claim "cannot run on <plat>" since uvloop ships wheels for both.
  const msg = await vllmServeBlocker(process.platform === 'win32' ? 'C:/no/such/python.exe' : '/no/such/python')
  assert.ok(msg)
  if (process.platform === 'win32') {
    assert.match(msg!, /cannot run on/i)
  } else {
    assert.doesNotMatch(msg!, /cannot run on/i)
  }
})

test('mlxServerCommand passes model/host/port and appends MLX-only extraArgs (no alias flag)', () => {
  const { cmd, args } = mlxServerCommand('py', '/models/x', 8081, '127.0.0.1', ['--temp', '0.7'])
  assert.equal(cmd, 'py')
  assert.deepEqual(args, ['-m', 'mlx_lm', 'server', '--model', '/models/x', '--host', '127.0.0.1', '--port', '8081', '--temp', '0.7'])
  // mlx-lm serves under its built-in default_model alias — we must NOT pass an alias flag.
  assert.equal(args.includes('--model-name'), false)
})

test('mlxSamplingArgs emits only the 4 mlx-lm-supported sampling flags, skipping undefined', () => {
  assert.deepEqual(mlxSamplingArgs(undefined), [])
  assert.deepEqual(mlxSamplingArgs({ temp: 0.7, topP: 0.9 }), ['--temp', '0.7', '--top-p', '0.9'])
  assert.deepEqual(
    mlxSamplingArgs({ temp: 0, topP: 1, topK: 40, minP: 0.05 }),
    ['--temp', '0', '--top-p', '1', '--top-k', '40', '--min-p', '0.05'],
  )
  // Penalties/stop are not launch flags for mlx-lm — ignored here.
  assert.deepEqual(mlxSamplingArgs({ topK: 20 } as { topK: number }), ['--top-k', '20'])
})

test('mlxVlmServerCommand passes model/host/port with no alias or sampling flags (mlx_vlm.server has none)', () => {
  const { cmd, args } = mlxVlmServerCommand('py', '/models/qwen2-vl-7b-mlx', 8082, '127.0.0.1')
  assert.equal(cmd, 'py')
  assert.deepEqual(args, ['-m', 'mlx_vlm.server', '--model', '/models/qwen2-vl-7b-mlx', '--host', '127.0.0.1', '--port', '8082'])
})

// #456: a speculative-decoding draft needs a target model beside it, so no engine loads it on its own.
test('a draft GGUF is refused by a manual and an automatic load on every engine', () => {
  const base = { format: 'gguf' as const, audio: false, jev: undefined, laya: undefined }
  for (const arch of ['dflash', 'eagle3', 'gemma4-assistant']) {
    for (const kind of ['llama-server', 'koboldcpp', 'strata']) {
      const inc = modelIncompatibility({ kind }, { ...base, arch })
      assert.equal(inc?.code, 'draft', `${arch} on ${kind}`)
      assert.equal(inc?.label, 'Draft model')
      assert.equal(manualLoadRefusal({ kind }, { ...base, arch }), inc)
      assert.equal(refusedOnEveryEngine(inc!), true)
    }
  }
  assert.equal(modelIncompatibility({ kind: 'llama-server' }, { ...base, arch: 'qwen3' }), null)
})
