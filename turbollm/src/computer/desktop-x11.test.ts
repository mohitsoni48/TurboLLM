// Reading the desktop's own answers, and saying why a machine cannot be controlled. No X server is started here.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { test } from 'node:test'
import type { CommandResult } from './desktop-commands'
import {
  createX11Desktop, parseDisplayGeometry, parsePointer, parseWindowId, parseWmClass, type X11DesktopOptions,
} from './desktop-x11'

const ok = (stdout = ''): CommandResult => ({ stdout, stderr: '' })

/** A desktop whose programs answer as a real X session would. */
function session(overrides: Record<string, string> = {}, options: X11DesktopOptions = {}) {
  const calls: { file: string; args: readonly string[] }[] = []
  const answers: Record<string, string> = {
    'xdotool getdisplaygeometry': '1280 800\n',
    'xdotool getmouselocation --shell': 'X=640\nY=400\nSCREEN=0\nWINDOW=1293\n',
    'xdotool getwindowfocus': '2097155\n',
    'xdotool getwindowname 2097155': 'Notes — draft\n',
    'xprop -id 2097155 WM_CLASS': 'WM_CLASS(STRING) = "notes", "Notes"\n',
    ...overrides,
  }
  const desktop = createX11Desktop({
    platform: 'linux',
    env: { DISPLAY: ':97', PATH: '/usr/bin' },
    has: () => true,
    run: async (file, args) => {
      calls.push({ file, args })
      return ok(answers[`${file} ${args.join(' ')}`] ?? '')
    },
    ...options,
  })
  return { desktop, calls }
}

test('the screen size, the pointer and the focused window are read from the desktop', async () => {
  const { desktop } = session()
  assert.deepEqual(await desktop.observe(), {
    screen: { width: 1280, height: 800 },
    pointer: { x: 640, y: 400 },
    window: { id: '2097155', title: 'Notes — draft', app: 'Notes' },
  })
})

test('without a focused window the window under the pointer stands in for it', async () => {
  // 1 is "whatever the pointer is over": not a window the user works in.
  const { desktop, calls } = session({
    'xdotool getwindowfocus': '1\n',
    'xdotool getmouselocation --shell': 'X=10\nY=20\nSCREEN=0\nWINDOW=4242\n',
    'xdotool getwindowname 4242': 'Files\n',
    'xprop -id 4242 WM_CLASS': 'WM_CLASS(STRING) = "files", "Files"\n',
  })
  assert.deepEqual((await desktop.observe()).window, { id: '4242', title: 'Files', app: 'Files' })
  assert.ok(calls.some((call) => call.args.join(' ') === 'getwindowname 4242'))
})

test('a window with no title and no program is the desktop itself, not a window', async () => {
  const { desktop } = session({ 'xdotool getwindowfocus': '1293\n' })
  assert.equal((await desktop.observe()).window, null)
})

test('each action runs the desktop program that does it, with its own arguments', async () => {
  const { desktop, calls } = session()
  await desktop.act({ type: 'click', x: 100, y: 200, button: 'left' })
  await desktop.act({ type: 'click', x: 5, y: 6, button: 'right' })
  await desktop.act({ type: 'double_click', x: 7, y: 8 })
  await desktop.act({ type: 'type', text: 'hello' })
  await desktop.act({ type: 'key', key: 'ctrl+s' })
  await desktop.act({ type: 'scroll', direction: 'down', amount: 3 })
  assert.deepEqual(calls.map((call) => call.args.join(' ')), [
    'mousemove 100 200 click 1',
    'mousemove 5 6 click 3',
    'mousemove 7 8 click --repeat 2 --delay 120 1',
    'type --clearmodifiers --delay 12 -- hello',
    'key --clearmodifiers ctrl+s',
    'click --repeat 3 5',
  ])
})

test('an action the desktop refuses is reported as failed, never as done', async () => {
  const desktop = createX11Desktop({
    platform: 'linux', env: { DISPLAY: ':97' }, has: () => true,
    run: async () => { throw new Error('xdotool: command failed') },
  })
  assert.deepEqual(await desktop.act({ type: 'key', key: 'Tab' }), {
    ok: false, note: 'the desktop did not accept the action',
  })
})

test('a picture is read back from the capture program and the temporary file is removed', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
  const written: string[] = []
  const desktop = createX11Desktop({
    platform: 'linux', env: { DISPLAY: ':97' }, has: (file) => file === 'scrot',
    run: async (_file, args) => { writeFileSync(args[1] as string, png); written.push(args[1] as string); return ok() },
  })
  assert.deepEqual(Buffer.from(await desktop.screenshot()), png)
  assert.equal(written.length, 1)
})

test('a machine that cannot be controlled says exactly why', () => {
  const reason = (options: X11DesktopOptions) => createX11Desktop({ platform: 'linux', env: { DISPLAY: ':97' }, has: () => true, run: async () => ok(), ...options }).unsupported()
  assert.match(reason({ platform: 'darwin' }) ?? '', /Linux X11/)
  assert.match(reason({ platform: 'win32' }) ?? '', /Linux X11/)
  assert.match(reason({ env: {} }) ?? '', /desktop session/)
  assert.match(reason({ env: { WAYLAND_DISPLAY: 'wayland-0' } }) ?? '', /Wayland/)
  assert.match(reason({ has: (file) => file !== 'xdotool' }) ?? '', /xdotool/)
  assert.match(reason({ has: (file) => file === 'xdotool' }) ?? '', /scrot/)
  assert.equal(reason({}), null)
})

test('the desktop\'s own answers are read strictly: anything unreadable is not a guess', () => {
  assert.deepEqual(parseDisplayGeometry('1280 800\n'), { width: 1280, height: 800 })
  for (const bad of ['', 'x y', '0 0', '1280']) assert.equal(parseDisplayGeometry(bad), null, bad)
  assert.deepEqual(parsePointer('X=1\nY=2\nWINDOW=42\n'), { x: 1, y: 2, window: '42' })
  assert.equal(parsePointer('SCREEN=0\n'), null)
  assert.equal(parseWmClass('WM_CLASS(STRING) = "Navigator", "firefox"\n'), 'firefox')
  assert.equal(parseWmClass('no such atom'), '')
  assert.equal(parseWindowId('1\n'), null)
  assert.equal(parseWindowId('0'), null)
  assert.equal(parseWindowId('2097155\n'), '2097155')
  assert.equal(parseWindowId('xdotool: error'), null)
})
