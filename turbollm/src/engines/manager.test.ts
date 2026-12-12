import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { detectPyLoadFailure, exitHostFailureMessage, pyEngineEnv } from './manager'
import { tmpDir } from '../test-support/tmp'

// llamafile's shell fallback (an Actually Portable Executable that execve refuses with ENOEXEC) is the tether's own
// wrapper now: util/tether.test.ts "a file with no shebang runs through sh, as llamafile needs", and
// manager.tether.test.ts loads a shebang-less stand-in through a real Manager.

// Readiness runs the Python load-failure check for vLLM and SGLang too: the banner must name the
// engine that failed and its package, not always MLX / mlx-lm.
test('detectPyLoadFailure: the message names the engine and package that failed to load the model', () => {
  const traceback = [
    'Traceback (most recent call last):',
    '  File "/venv/lib/python3.12/site-packages/x/loader.py", line 10, in load_model',
    'ValueError: unsupported architecture Foo',
  ]
  const vllm = detectPyLoadFailure('vllm', traceback) ?? ''
  assert.match(vllm, /^vLLM could not load this model — ValueError: unsupported architecture Foo /)
  assert.match(vllm, /installed vllm version/)
  assert.doesNotMatch(vllm, /MLX|mlx-lm/)
  assert.match(detectPyLoadFailure('sglang', traceback) ?? '', /^SGLang could not load .* installed sglang version/)
  assert.match(detectPyLoadFailure('mlx', traceback) ?? '', /^MLX could not load .* installed mlx-lm version/)
})

// The child env is what actually reaches the spawned engine, so the vLLM model-runner choice
// (vllm.ts `vllmModelRunnerEnv`) is verified here, at the point where it is merged in.

function withDaemonEnv(vars: Record<string, string | undefined>, run: () => void): void {
  const saved = Object.fromEntries(Object.keys(vars).map((name) => [name, process.env[name]]))
  assignDaemonEnv(vars)
  try {
    run()
  } finally {
    assignDaemonEnv(saved)
  }
}

function assignDaemonEnv(vars: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

function freshDataDir(t: TestContext): string {
  const dataDir = tmpDir('turbollm-pyenv-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  return dataDir
}

function venvPythonIn(dataDir: string): string {
  return join(dataDir, 'engines', 'vllm', 'venv', 'bin', 'python')
}

const ON_WSL = { WSL_DISTRO_NAME: 'Ubuntu-24.04', VLLM_USE_V2_MODEL_RUNNER: undefined }

test('pyEngineEnv: a vLLM child spawned on WSL runs the V1 model runner', (t) => {
  const dataDir = freshDataDir(t)
  withDaemonEnv(ON_WSL, () => {
    assert.equal(pyEngineEnv('vllm', dataDir, venvPythonIn(dataDir))?.VLLM_USE_V2_MODEL_RUNNER, '0')
  })
})

test('pyEngineEnv: the runner the user set on the daemon passes through to the vLLM child untouched', (t) => {
  const dataDir = freshDataDir(t)
  withDaemonEnv({ ...ON_WSL, VLLM_USE_V2_MODEL_RUNNER: '1' }, () => {
    assert.equal(pyEngineEnv('vllm', dataDir, venvPythonIn(dataDir))?.VLLM_USE_V2_MODEL_RUNNER, '1')
  })
})

test('pyEngineEnv: SGLang children on WSL never get the vLLM runner override', (t) => {
  const dataDir = freshDataDir(t)
  withDaemonEnv(ON_WSL, () => {
    assert.equal(pyEngineEnv('sglang', dataDir, venvPythonIn(dataDir))?.VLLM_USE_V2_MODEL_RUNNER, undefined)
  })
})

// The missing-library message is for the loader refusing a native binary at start (host-deps.ts). The same words come
// from Python's import error, where the library belongs to the engine's venv, so a Python engine keeps its own message.
test('exitHostFailureMessage: only a native engine that exits while still starting is told to install a library', () => {
  const loaderTail = ['llama-server: error while loading shared libraries: libgomp.so.1: cannot open shared object file: No such file or directory']
  const pyTail = ['ImportError: libcudart.so.12: cannot open shared object file: No such file or directory']
  assert.equal(exitHostFailureMessage({ kind: 'vllm', binPath: '/venv/bin/python' }, true, pyTail), null)
  assert.equal(exitHostFailureMessage({ kind: 'sglang', binPath: '/venv/bin/python' }, true, pyTail), null)
  // An engine that was running when it exited was not refused by the loader.
  assert.equal(exitHostFailureMessage({ kind: 'llama-server', binPath: '/e/llama-server' }, false, loaderTail), null)
  if (process.platform === 'linux') {
    assert.match(exitHostFailureMessage({ kind: 'llama-server', binPath: '/e/llama-server' }, true, loaderTail) ?? '', /missing libgomp\.so\.1/)
  }
})
