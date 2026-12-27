import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ProvisionState, startRuntimeEnv } from './provision-state'

test('startCount counts every start, so a caller can tell whether a run began', () => {
  const state = new ProvisionState()
  const before = state.startCount()
  state.start('github-release', 'user_update')
  state.fail('boom')
  state.start('github-release', 'user_update')
  assert.equal(state.startCount(), before + 2)
})

// The web banner keys a dismissed failure to the run's start time: a retry can fail the same way between two of its
// 2 s /status polls, and with nothing else to tell the two failures apart it stayed hidden.
test('each run carries its own startedAt, kept on its failure and cleared when it ends', (t) => {
  const state = new ProvisionState()
  assert.equal(state.get().startedAt, 0)
  t.mock.method(Date, 'now', () => 1000)
  state.start('vllm', 'runtime_env')
  assert.equal(state.get().startedAt, 1000)
  state.fail('Could not install vLLM: pip failed')
  assert.equal(state.get().startedAt, 1000, 'the failure names its run')
  t.mock.method(Date, 'now', () => 1500)
  state.start('vllm', 'runtime_env')
  state.fail('Could not install vLLM: pip failed')
  assert.deepEqual([state.get().error, state.get().startedAt], ['Could not install vLLM: pip failed', 1500], 'the same failure, another run')
  state.start('vllm', 'runtime_env')
  state.done()
  assert.equal(state.get().startedAt, 0)
})

// The web banner offers Retry only for a failed install or first-run seed: repeating a failed update as an install would
// select the build already on disk. A run whose kind is not known says nothing, so the banner offers no Retry.
test('a failure says whether a seed, an install or an update failed', () => {
  const state = new ProvisionState()
  const runKindAfterFailing = (start: () => void) => {
    start()
    state.fail('boom')
    return state.get().runKind
  }
  assert.equal(runKindAfterFailing(() => state.start('cuda', 'seed')), 'seed')
  assert.equal(runKindAfterFailing(() => state.start('cuda')), 'install')
  assert.equal(runKindAfterFailing(() => state.start('cuda', 'user_update')), 'update')
  assert.equal(runKindAfterFailing(() => state.start('cuda', 'auto_update')), 'update')
  assert.equal(runKindAfterFailing(() => state.start('vllm', 'runtime_env')), undefined, 'runtime_env covers installs and updates')
  assert.equal(runKindAfterFailing(() => startRuntimeEnv(state, 'vllm', false)), 'install')
  assert.equal(runKindAfterFailing(() => startRuntimeEnv(state, 'vllm', true)), 'update')
  state.start('cuda')
  state.done()
  assert.equal(state.get().runKind, undefined)
})

test('an engine that turns out to be installed clears the failure it answers, and no other', () => {
  const heard: string[] = []
  const state = new ProvisionState((key) => heard.push(key))
  const settled: boolean[] = []
  state.onSettled = (ok) => settled.push(ok)
  const phaseAfter = (backend: string, trigger: Parameters<ProvisionState['start']>[1], installed: string) => {
    state.start(backend, trigger)
    state.fail('boom')
    heard.length = 0
    state.clearFailureOf(installed)
    return state.get().phase
  }
  assert.equal(phaseAfter('cuda', 'user_install', 'cuda'), 'idle')
  assert.ok(heard.includes('status'), 'open pages are told')
  assert.equal(phaseAfter('cpu', 'seed', 'cuda'), 'idle', 'a failed seed names its last fallback, and any build answers it')
  assert.equal(phaseAfter('vllm', 'user_install', 'cuda'), 'error', 'another engine\'s failure')
  assert.equal(phaseAfter('cuda', 'user_update', 'cuda'), 'error', 'a failed update is not answered by the old build')
  assert.deepEqual(settled, [false, false, false, false], 'clearing reports no install')

  state.start('cuda')
  state.clearFailureOf('cuda')
  assert.equal(state.get().active, true, 'a run under way is left alone')
})

// A backend download runs for minutes with nothing else telling an open page it moved: the state announces the
// run's start, its end, and each progress milestone (a phase, an archive, a tenth of the download), not every chunk.
test('an offered engine reads as a seed the user can retry, and is no failed run', () => {
  const state = new ProvisionState()
  let settled = 0
  state.onSettled = () => { settled++ }

  state.offer('No engine yet')

  const { active, phase, runKind, error } = state.get()
  assert.deepEqual({ active, phase, runKind, error }, { active: false, phase: 'error', runKind: 'seed', error: 'No engine yet' })
  assert.equal(settled, 0, 'declining is not an install that failed')
  state.clearFailureOf('cpu')
  assert.equal(state.get().phase, 'idle')
})

test('announces status at start, at each progress milestone, and when the run settles', () => {
  const heard: string[] = []
  const state = new ProvisionState((key) => heard.push(key))
  state.start('cuda')
  assert.deepEqual(heard.splice(0), ['status', 'engines'])

  state.progress('downloading', 0.01)
  state.progress('downloading', 0.05)
  assert.deepEqual(heard.splice(0), [], 'within the same tenth')
  state.progress('downloading', 0.12)
  assert.deepEqual(heard.splice(0), ['status'])
  state.progress('downloading', 0.02, 2, 2)
  assert.deepEqual(heard.splice(0), ['status'], 'the next archive')
  state.progress('extracting', -1, 2, 2)
  assert.deepEqual(heard.splice(0), ['status'], 'the next phase')

  state.done()
  assert.deepEqual(heard.splice(0), ['status', 'engines'])
  state.start('cuda')
  heard.length = 0
  state.fail('boom')
  assert.deepEqual(heard.splice(0), ['status', 'engines'])
})
