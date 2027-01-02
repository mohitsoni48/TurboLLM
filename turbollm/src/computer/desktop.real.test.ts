// The real Linux screen: a private X server of this test's own, a real program on it, real pointer, keyboard, capture
// and hotkey. Nothing here touches the screen the person running the tests is using, and every part is skipped with a
// reason on a machine that cannot run it.
import assert from 'node:assert/strict'
import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { call, deferred, finish, type ModelReply } from '../test-support/tests/computer-fakes'
import { createHarness } from '../test-support/tests/computer-harness'
import { type CommandResult, onPath } from './desktop-commands'
import { createX11Desktop } from './desktop-x11'

const TIMEOUT_MS = 20_000

const missing = (): string | false => {
  if (process.platform !== 'linux') return 'the screen is controlled on Linux X11 only'
  for (const program of ['Xvfb', 'xdotool', 'scrot', 'zenity', 'xdpyinfo']) {
    if (!onPath(program)) return `${program} is not installed`
  }
  return false
}

/** What the test's own X server is used with: the session running the tests may be a Wayland one. */
function screenEnv(display: string): NodeJS.ProcessEnv {
  const { WAYLAND_DISPLAY: _socket, XDG_SESSION_TYPE: _type, ...env } = process.env
  return { ...env, DISPLAY: display }
}

function runOn(display: string, file: string, args: readonly string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: 15_000, env: screenEnv(display) }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }))
      else resolve({ stdout, stderr })
    })
  })
}

/** A private X server, on a display number this test finds free by starting one there. */
async function privateScreen(t: TestContext): Promise<{ display: string; desktop: ReturnType<typeof createX11Desktop> }> {
  for (let attempt = 0, number = 100 + (process.pid % 400); attempt < 8; attempt++, number++) {
    const display = `:${number}`
    const server = spawn('Xvfb', [display, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], { stdio: 'ignore' })
    t.after(() => { server.kill('SIGKILL') })
    for (const end = Date.now() + TIMEOUT_MS; Date.now() < end;) {
      try {
        await runOn(display, 'xdpyinfo', [])
        const env = screenEnv(display)
        return {
          display,
          desktop: createX11Desktop({ platform: 'linux', env, has: (file) => onPath(file), run: (file, args) => runOn(display, file, args) }),
        }
      } catch {
        await sleep(100)
      }
    }
    server.kill('SIGKILL')
  }
  throw new Error('no free X display')
}

/** A real program to type into: its entry has the focus, and Return prints what it holds and exits. */
async function openEntry(t: TestContext, display: string, title: string): Promise<{ id: string; text: () => string; exited: () => boolean }> {
  const child: ChildProcess = spawn('zenity', ['--entry', `--title=${title}`, '--text=Type here'], {
    env: screenEnv(display), stdio: ['ignore', 'pipe', 'ignore'],
  })
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
  let said = ''
  let ended = false
  child.stdout?.on('data', (chunk: Buffer) => { said += chunk.toString('utf8') })
  child.on('exit', () => { ended = true })
  for (const end = Date.now() + TIMEOUT_MS; Date.now() < end; await sleep(100)) {
    const found = await runOn(display, 'xdotool', ['search', '--name', title]).catch(() => null)
    const id = found?.stdout.trim().split('\n')[0]
    if (id) {
      await sleep(300)
      return { id, text: () => said.trim(), exited: () => ended }
    }
  }
  throw new Error('the test program never opened its window')
}

test('the screen is captured as a PNG the size of the display', { skip: missing() }, async (t) => {
  const { desktop } = await privateScreen(t)
  const png = Buffer.from(await desktop.screenshot())
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal(png.subarray(12, 16).toString('latin1'), 'IHDR')
  assert.equal(png.readUInt32BE(16), 1280)
  assert.equal(png.readUInt32BE(20), 800)
})

test('the pointer really moves where an action puts it, and a click is accepted', { skip: missing() }, async (t) => {
  const { display, desktop } = await privateScreen(t)
  // The same warp the click uses, read back by the same program in one go: this X server has no window manager, so
  // it puts the pointer back when the client that moved it exits.
  const moved = await runOn(display, 'xdotool', ['mousemove', '--sync', '30', '40', 'getmouselocation', '--shell'])
  assert.match(moved.stdout, /X=30\n/)
  assert.match(moved.stdout, /Y=40\n/)
  const window = await desktop.windowAt(300, 210)
  assert.deepEqual(await desktop.act({ type: 'click', x: 300, y: 210, button: 'left' }, window), { ok: true })
  assert.deepEqual(await desktop.act({ type: 'double_click', x: 300, y: 210 }, window), { ok: true })
})

test('typing and Return reach the program that has the focus', { skip: missing() }, async (t) => {
  const { display, desktop } = await privateScreen(t)
  const entry = await openEntry(t, display, 'TurboLLM Screen Typing')
  // This X server has no window manager, so the focus is set by hand; on a real desktop the window manager does it.
  await runOn(display, 'xdotool', ['windowfocus', entry.id])
  const { window } = await desktop.observe()
  assert.equal(window?.title, 'TurboLLM Screen Typing')
  assert.ok(window)
  // What was judged for another window is not typed into this one.
  assert.deepEqual(await desktop.act({ type: 'type', text: 'not for you' }, { ...window, title: 'Notes' }), { ok: false, changed: true })
  assert.deepEqual(await desktop.act({ type: 'type', text: 'hello screen' }, window), { ok: true })
  assert.deepEqual(await desktop.act({ type: 'key', key: 'Return' }, window), { ok: true })
  for (const end = Date.now() + TIMEOUT_MS; Date.now() < end && !entry.exited(); await sleep(100));
  assert.equal(entry.text(), 'hello screen')
})

test('the system-wide hotkey is held by the desktop and reports the press', { skip: missing() }, async (t) => {
  const { display, desktop } = await privateScreen(t)
  let pressed = 0
  assert.equal(await desktop.watchStop(() => { pressed++ }), 'registered')
  t.after(() => desktop.release())
  await runOn(display, 'xdotool', ['key', 'ctrl+alt+shift+Escape'])
  for (const end = Date.now() + TIMEOUT_MS; Date.now() < end && pressed === 0; await sleep(50));
  assert.equal(pressed, 1)
})

for (const lock of ['Num_Lock', 'Caps_Lock']) {
  test(`the hotkey is heard with ${lock} on`, { skip: missing() }, async (t) => {
    const { display, desktop } = await privateScreen(t)
    await runOn(display, 'xdotool', ['key', lock])
    let pressed = 0
    assert.equal(await desktop.watchStop(() => { pressed++ }), 'registered')
    t.after(() => desktop.release())
    await runOn(display, 'xdotool', ['key', 'ctrl+alt+shift+Escape'])
    for (const end = Date.now() + TIMEOUT_MS; Date.now() < end && pressed === 0; await sleep(50));
    assert.equal(pressed, 1)
  })
}

test('a whole task runs on the real screen: it types, asks before Return, and the program gets the text', { skip: missing() }, async (t) => {
  const { display, desktop } = await privateScreen(t)
  const entry = await openEntry(t, display, 'TurboLLM Screen Run')
  const h = await createHarness({ vision: true, ports: () => ({ desktop, desktopAvailable: () => true }) })
  h.model.script = [call('screen_type', { text: 'from the agent' }), call('screen_key', { key: 'Return' }), finish('typed it')]
  const started = await h.api('POST', '/runs', { task: 'Type into the window', target: 'screen' })
  assert.equal(started.status, 201, started.text)
  const id = started.body.id as string
  const request = await h.pending(id)
  assert.deepEqual(request.risks, ['form'])
  await h.answer(id, request.id, 'allow')
  const run = await h.state(id, 'finished')
  assert.equal(run.answer, 'typed it')
  assert.deepEqual(run.steps.map((step) => step.result), ['done', 'done'])
  for (const step of run.steps) {
    const picture = await h.api('GET', `/runs/${id}/pictures/${step.picture}`)
    assert.equal(picture.status, 200)
  }
  for (const end = Date.now() + TIMEOUT_MS; Date.now() < end && !entry.exited(); await sleep(100));
  assert.equal(entry.text(), 'from the agent')
})

test('the hotkey ends a running task from anywhere', { skip: missing() }, async (t) => {
  const { display, desktop } = await privateScreen(t)
  const h = await createHarness({ vision: true, ports: () => ({ desktop, desktopAvailable: () => true }) })
  const waiting = deferred<ModelReply>()
  h.model.script = [waiting]
  const started = await h.api('POST', '/runs', { task: 'Wait', target: 'screen' })
  const id = started.body.id as string
  await sleep(200)
  await runOn(display, 'xdotool', ['key', 'ctrl+alt+shift+Escape'])
  const run = await h.state(id, 'stopped')
  assert.equal(run.state, 'stopped')
  waiting.resolve(finish())
})
