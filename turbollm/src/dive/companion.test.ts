import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpDir } from '../test-support/tmp'
import { DiveCompanion, findDiveProgram, startDiveProgram, type DiveView } from './companion'

/** Behaves as the program does on its two pipes: says its state, does what it is asked, leaves at the end of input. */
const STAND_IN = `
const fs = require('node:fs')
const s = { shortcut: 'Ctrl+Shift+Space', mode: 'show_me', do_it_agreed: false, pace: 'balanced' }
const tell = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const state = () => tell({ tell: 'state', settings: s, shortcut_problem: null, working: false })
process.stdout.write('some library says hello\\n')
state()
fs.appendFileSync(process.env.LOG, 'start ' + process.env.TURBO_DIVE_URL + ' ' + process.env.TURBO_DIVE_DATA + '\\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {
  fs.appendFileSync(process.env.LOG, l + '\\n')
  const a = JSON.parse(l)
  if (a.do === 'pace') { s.pace = a.pace; state() }
  if (a.do === 'open') tell({ tell: 'open_page', page: 'models' })
  if (a.do === 'shortcut') tell({ tell: 'problem', text: 'Another program already uses it.' })
  if (a.do === 'stop') { console.error('first line\\nit fell over'); process.exit(3) }
}).on('close', () => process.exit(0))
`

function bench(over: { program?: () => string | null } = {}) {
  const dir = tmpDir('tllm-dive-')
  const log = join(dir, 'log.txt')
  const opened: string[] = []
  const children: ChildProcess[] = []
  const dive = new DiveCompanion({
    dataDir: () => dir,
    openPage: (p) => opened.push(p),
    program: over.program ?? (() => 'turbo-dive'),
    start: (_, env) => {
      const child = spawn(process.execPath, ['-e', STAND_IN], { env: { ...env, LOG: log }, stdio: 'pipe' })
      children.push(child)
      return child
    },
  })
  const until = async (good: (v: DiveView) => boolean) => {
    for (let i = 0; i < 1000; i++) {
      if (good(dive.view())) return
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.fail(`waited in vain: ${JSON.stringify(dive.view())}`)
  }
  return { dir, dive, opened, children, until, heard: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []) }
}

test('it starts once the daemon listens, says its settings, and leaves when it is turned off', async () => {
  const b = bench()
  await b.dive.turn(true)
  assert.equal(b.children.length, 0, 'there is no address to give it yet')
  b.dive.listensAt('http://127.0.0.1:7001')
  await b.until((v) => v.settings !== null)
  assert.deepEqual(b.dive.view(), { running: true, problem: null, settings: { shortcut: 'Ctrl+Shift+Space', mode: 'show_me', do_it_agreed: false, pace: 'balanced' }, shortcutProblem: null, working: false })
  await b.until(() => b.heard().length === 1)
  assert.equal(b.heard()[0], `start http://127.0.0.1:7001 ${b.dir}`)
  await b.dive.turn(true)
  assert.equal(b.children.length, 1, 'one is enough')

  await b.dive.turn(false)
  assert.equal(b.children[0].exitCode, 0, 'it left by itself')
  assert.deepEqual(b.dive.view(), { running: false, problem: null, settings: null, shortcutProblem: null, working: false })
  assert.equal(b.dive.ask({ do: 'open' }), false)
})

test('what it is asked reaches it, and what it tells is kept or carried out', async () => {
  const b = bench()
  b.dive.listensAt('http://127.0.0.1:7001')
  await b.dive.turn(true)
  await b.until((v) => v.settings !== null)
  assert.equal(b.dive.ask({ do: 'pace', pace: 'fast' }), true)
  await b.until((v) => v.settings?.pace === 'fast')
  b.dive.ask({ do: 'open' })
  await b.until(() => b.opened.length === 1)
  assert.deepEqual(b.opened, ['/models'])
  b.dive.ask({ do: 'shortcut', keys: 'Ctrl+C' })
  await b.until((v) => v.problem === 'Another program already uses it.')
  b.dive.listensAt('http://127.0.0.1:7002')
  await b.until(() => b.heard().at(-1) === '{"do":"address","url":"http://127.0.0.1:7002"}')
  await b.dive.turn(false)
})

test('when it ends by itself the reason is shown, and it can be started again', async () => {
  const b = bench()
  b.dive.listensAt('http://127.0.0.1:7001')
  await b.dive.turn(true)
  await b.until((v) => v.settings !== null)
  b.dive.ask({ do: 'stop' })
  await b.until((v) => !v.running)
  assert.equal(b.dive.view().problem, 'Turbo Dive ended by itself (code 3). it fell over')
  await b.dive.turn(true)
  await b.until((v) => v.settings !== null)
  assert.equal(b.dive.view().problem, null)
  // Off and on again in one go: the second waits for the first to have left.
  const off = b.dive.turn(false)
  const on = b.dive.turn(true)
  await Promise.all([off, on])
  await b.until((v) => v.settings !== null)
  assert.equal(b.children.filter((c) => c.exitCode === null).length, 1)
  await b.dive.turn(false)
})

test('without its program it says so, and nothing is started', async () => {
  const b = bench({ program: () => null })
  b.dive.listensAt('http://127.0.0.1:7001')
  await b.dive.turn(true)
  assert.match(b.dive.view().problem ?? '', /npm run build:dive/)
  assert.equal(b.children.length, 0)
})

test('the history is the newest first, and can be cleared while the program does not run', () => {
  const b = bench()
  assert.deepEqual(b.dive.history(), [])
  const row = (at: number, target: string | null) => ({ at, step: { mode: 'do_it', action: 'click', target, window: 'Notepad', result: 'done', sure: null, clocks: {} } })
  mkdirSync(b.dir, { recursive: true })
  writeFileSync(join(b.dir, 'history.json'), JSON.stringify([row(1, 'File'), row(1, 'Save')]))
  assert.deepEqual(b.dive.history().map((s) => s.target), ['Save', 'File'])
  assert.deepEqual(Object.keys(b.dive.history()[0]), ['at', 'mode', 'action', 'target', 'window', 'result'])
  b.dive.clearHistory()
  assert.equal(existsSync(join(b.dir, 'history.json')), false)
  writeFileSync(join(b.dir, 'history.json'), '{ damaged')
  assert.deepEqual(b.dive.history(), [])
})

test('on Windows the user\'s programs that it opened outlive TurboLLM: no tether, no hidden window', () => {
  const seen: { file: string; args: string[]; options: SpawnOptions }[] = []
  startDiveProgram('C:\\t\\turbo-dive.exe', { A: '1' }, 'win32', (file, args, options) => {
    seen.push({ file, args, options })
    return {} as ChildProcess
  })
  assert.deepEqual(seen, [{ file: 'C:\\t\\turbo-dive.exe', args: [], options: { env: { A: '1' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: false } }])
})

test('the program is looked for where it was told to be, beside the daemon, then in the source tree', () => {
  const at = (env: NodeJS.ProcessEnv, there: (p: string) => boolean, here = join('/x', 'node_modules', 'turbollm', 'dist')) => findDiveProgram(env, here, there)
  assert.equal(at({ TURBOLLM_DIVE_PATH: '/my/dive' }, () => true), '/my/dive')
  assert.equal(at({ TURBOLLM_DIVE_PATH: '/gone' }, () => false), null, 'and nothing else is run instead')
  assert.match(at({}, () => true) ?? '', /native.turbo-dive/)
  assert.equal(at({}, (p) => p.includes('release')), null, 'never from node_modules/dive, which is somebody else\'s')
  assert.match(at({}, (p) => p.includes('release'), join('/repo', 'turbollm', 'src', 'dive')) ?? '', /turbollm.dive.target.release.turbo-dive/)
  assert.equal(at({}, () => false), null)
})
