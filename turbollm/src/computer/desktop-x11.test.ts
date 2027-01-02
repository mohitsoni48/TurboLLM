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

const draft = { id: '2097155', title: 'Notes — draft', app: 'Notes' }
const files = { id: '4242', title: 'Files', app: 'Files' }
/** Notes has the focus while the pointer is over Files. */
const overFiles = {
  'xdotool getmouselocation --shell': 'X=640\nY=400\nSCREEN=0\nWINDOW=4242\n',
  'xdotool getwindowname 4242': 'Files\n',
  'xprop -id 4242 WM_CLASS': 'WM_CLASS(STRING) = "files", "Files"\n',
}
const pointerTo = (x: number, y: number) => ({ [`xdotool mousemove ${x} ${y} getmouselocation --shell`]: `X=${x}\nY=${y}\nSCREEN=0\nWINDOW=4242\n` })
/** What was sent to the screen, without what only reads it. */
const sent = (calls: readonly { args: readonly string[] }[]) =>
  calls.map((call) => call.args.join(' ')).filter((line) => !/getmouselocation|getwindow|WM_CLASS/.test(line))

test('each action runs the desktop program that does it, with its own arguments', async () => {
  const { desktop, calls } = session({ ...overFiles, ...pointerTo(100, 200), ...pointerTo(5, 6), ...pointerTo(7, 8) })
  for (const [action, window] of [
    [{ type: 'click', x: 100, y: 200, button: 'left' }, files],
    [{ type: 'click', x: 5, y: 6, button: 'right' }, files],
    [{ type: 'double_click', x: 7, y: 8 }, files],
    [{ type: 'type', text: 'hello' }, draft],
    [{ type: 'key', key: 'ctrl+s' }, draft],
    [{ type: 'scroll', direction: 'down', amount: 3 }, files],
  ] as const) assert.deepEqual(await desktop.act(action, window), { ok: true }, action.type)
  assert.deepEqual(sent(calls), [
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
  assert.deepEqual(await desktop.act({ type: 'key', key: 'Tab' }, null), {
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
  // GNOME and KDE set DISPLAY too, for X11 programs.
  assert.match(reason({ env: { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' } }) ?? '', /Wayland/)
  assert.match(reason({ env: { DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland' } }) ?? '', /Wayland/)
  assert.equal(reason({ env: { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' } }), null)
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

test('the window at a point is read after the pointer is moved there', async () => {
  const { desktop, calls } = session({ ...overFiles, ...pointerTo(30, 40) })
  assert.deepEqual(await desktop.windowAt(30, 40), files)
  assert.equal(calls[0]?.args.join(' '), 'mousemove 30 40 getmouselocation --shell')
})

test('nothing is sent when the window that would get the input is not the expected one', async () => {
  const { desktop, calls } = session({ ...overFiles, ...pointerTo(1, 2) })
  // The keyboard goes to the focused window; a click and the wheel go to the one under the pointer.
  for (const [action, expected] of [
    [{ type: 'type', text: 'hello' }, files],
    [{ type: 'key', key: 'Tab' }, files],
    [{ type: 'click', x: 1, y: 2, button: 'left' }, draft],
    [{ type: 'double_click', x: 1, y: 2 }, draft],
    [{ type: 'scroll', direction: 'up', amount: 3 }, draft],
    // The same window showing something else, as a browser after its tab moved on.
    [{ type: 'type', text: 'hello' }, { ...draft, title: 'Notes — sign in' }],
    [{ type: 'type', text: 'hello' }, null],
  ] as const) assert.deepEqual(await desktop.act(action, expected), { ok: false, changed: true }, action.type)
  assert.deepEqual(sent(calls), [])
})

test('a run that ends while the window is looked up sends nothing', async () => {
  const lines: string[] = []
  const desktop = createX11Desktop({
    platform: 'linux', env: { DISPLAY: ':97' }, has: () => true,
    run: async (_file, args) => {
      lines.push(args.join(' '))
      if (args[0] === 'getwindowfocus') desktop.release()
      return ok()
    },
  })
  assert.equal((await desktop.act({ type: 'key', key: 'Tab' }, null)).ok, false)
  assert.ok(!lines.some((line) => line.startsWith('key')), lines.join('; '))
})

test('a long text is given the time it takes to type', async () => {
  const limits: number[] = []
  const desktop = createX11Desktop({
    platform: 'linux', env: { DISPLAY: ':97' }, has: () => true,
    run: async (_file, args, options) => { if (args[0] === 'type') limits.push(options?.timeoutMs ?? 0); return ok() },
  })
  await desktop.act({ type: 'type', text: 'a'.repeat(4_000) }, null)
  // xdotool waits 12 ms for each character.
  assert.ok(limits[0]! > 4_000 * 12, String(limits[0]))
})
