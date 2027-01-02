// The real Windows screen: a window of this test's own, real pointer, keyboard, capture and hotkey. It takes the
// mouse and keyboard of the person at the machine for a few seconds, so it runs only when asked for:
//   TURBOLLM_REAL_SCREEN=1 npx tsx --test --test-concurrency=1 src/computer/desktop-win32.real.test.ts
// Input is sent only while the test's window has the focus.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { call, finish } from '../test-support/tests/computer-fakes'
import { createHarness } from '../test-support/tests/computer-harness'
import { tmpDir } from '../test-support/tmp'
import type { Desktop, DesktopAction } from './desktop'
import { createWin32Desktop } from './desktop-win32'

const skip = process.platform !== 'win32'
  ? 'Windows only'
  : process.env.TURBOLLM_REAL_SCREEN !== '1' && 'set TURBOLLM_REAL_SCREEN=1: it takes over the mouse and keyboard'

/** The same screen, but nothing is sent unless the test's window has the focus at that moment. */
const onlyInto = (desktop: Desktop, title: string): Desktop => ({
  ...desktop,
  act: async (action, expected) => (await desktop.observe()).window?.title === title
    ? desktop.act(action, expected)
    : { ok: false, note: 'the test window lost the focus' },
})

/** A top-most window with one text field, which writes what reaches it to a file. */
const WINDOW_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -Name D -Namespace W -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int how); [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(long point);'
[void][W.D]::SetProcessDpiAwarenessContext([IntPtr](-4))
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object Windows.Forms.Form
$form.Text = $env:TURBOLLM_TEST_TITLE
$form.TopMost = $true
$form.StartPosition = 'Manual'
$form.Location = New-Object Drawing.Point 120, 120
$form.Size = New-Object Drawing.Size 900, 500
$box = New-Object Windows.Forms.TextBox
$box.Multiline = $true
$box.AcceptsReturn = $true
$box.Dock = 'Fill'
$form.Controls.Add($box)
$script:wheel = 0
function Save-State {
  $screen = [Windows.Forms.SystemInformation]::VirtualScreen
  $point = $box.PointToScreen((New-Object Drawing.Point ([int]($box.Width / 2)), ([int]($box.Height / 2))))
  # Whether a click on that point would reach this window: nothing is clicked until it would.
  $hit = [W.D]::WindowFromPoint(([long]$point.X -band 0xffffffffL) -bor ([long]$point.Y -shl 32)) -eq $box.Handle
  $state = @{ hit = $hit; text = $box.Text; wheel = $script:wheel; x = $point.X - $screen.Left; y = $point.Y - $screen.Top; width = $screen.Width; height = $screen.Height }
  try { [IO.File]::WriteAllText($env:TURBOLLM_TEST_STATE, ($state | ConvertTo-Json -Compress)) } catch {}
}
$box.Add_TextChanged({ Save-State })
$box.Add_MouseWheel({ param($s, $e) $script:wheel += $e.Delta; Save-State })
$form.Add_Shown({ [void][W.D]::ShowWindow($form.Handle, 5); $form.Activate(); $box.Focus(); Save-State })
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 200
$script:ticks = 0
$timer.Add_Tick({ Save-State; $script:ticks++; if ($script:ticks -gt 600) { $form.Close() } })
$timer.Start()
[void]$form.ShowDialog()
`

interface State {
  hit: boolean
  text: string
  wheel: number
  x: number
  y: number
  width: number
  height: number
}

async function until<T>(read: () => T | null | Promise<T | null>, what: string): Promise<T> {
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(100)) {
    const value = await read()
    if (value !== null) return value
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function openWindow(t: TestContext, desktop: Desktop, label: string) {
  // The non-ASCII part checks that a window's name survives the trip from PowerShell.
  const title = `TurboLLM ${label} é 中 ${process.pid}`
  const file = join(tmpDir('turbollm-screen-test-'), 'window.json')
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOW_SCRIPT, 'utf16le').toString('base64')], {
    env: { ...process.env, TURBOLLM_TEST_TITLE: title, TURBOLLM_TEST_STATE: file }, stdio: 'ignore', windowsHide: true,
  })
  t.after(() => { child.kill() })
  const state = (): State | null => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as State
    } catch {
      return null
    }
  }
  const shown = await until(() => (state()?.hit ? state() : null), 'the test window to be on top')
  // A click on its middle reaches it and gives it the focus.
  const under = await desktop.windowAt(shown.x, shown.y)
  assert.equal(under?.title, title, 'the window at the point is the form, not the text box in it')
  assert.deepEqual(await desktop.act({ type: 'click', x: shown.x, y: shown.y, button: 'left' }, under), { ok: true })
  const focused = async () => {
    const { window } = await desktop.observe()
    assert.equal(window?.title, title, 'the test window does not have the focus: nothing more is sent')
    return window
  }
  await focused()
  return {
    title,
    shown,
    state: () => state() as State,
    async act(action: DesktopAction) {
      assert.deepEqual(await desktop.act(action, await focused()), { ok: true }, action.type)
    },
    /** The same action, judged for a window with another title. */
    async misdirect(action: DesktopAction) {
      const window = await focused()
      assert.ok(window)
      assert.deepEqual(await desktop.act(action, { ...window, title: 'Notes' }), { ok: false, changed: true }, action.type)
    },
    reaches: (check: (now: State) => boolean, what: string) => until(() => {
      const now = state()
      return now && check(now) ? now : null
    }, what).catch((e: Error) => { throw new Error(`${e.message}; the window holds ${JSON.stringify(state())}`) }),
  }
}

test('capture, pointer, typing, keys and the wheel reach a real window', { skip, timeout: 90_000 }, async (t) => {
  const desktop = createWin32Desktop()
  const window = await openWindow(t, desktop, 'input')
  const { screen, pointer } = await desktop.observe()
  assert.deepEqual(screen, { width: window.shown.width, height: window.shown.height }, 'the whole screen, in real pixels')
  assert.deepEqual(pointer, { x: window.shown.x, y: window.shown.y }, 'the pointer is where the click was asked for')
  const png = Buffer.from(await desktop.screenshot())
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [screen.width, screen.height], 'the picture is not cropped')
  const text = 'it\'s \u2018quoted\u2019 é 中 $env:PATH (1+2) {x} 100% ^~[]'
  await window.act({ type: 'type', text })
  await window.reaches((now) => now.text === text, 'the typed text, exactly')
  await window.misdirect({ type: 'type', text: 'not for you' })
  await window.misdirect({ type: 'key', key: 'x' })
  await window.misdirect({ type: 'scroll', direction: 'down', amount: 2 })
  await window.act({ type: 'key', key: 'Return' })
  await window.reaches((now) => now.text === `${text}\r\n`, 'Return, and nothing that was meant for another window')
  await window.act({ type: 'scroll', direction: 'down', amount: 2 })
  await window.reaches((now) => now.wheel === -240, 'the wheel going down')
  await window.act({ type: 'scroll', direction: 'up', amount: 2 })
  await window.reaches((now) => now.wheel === 0, 'the wheel going up')
})

test('a whole task runs on the real screen: it types, asks before Return, and the window gets the text', { skip, timeout: 120_000 }, async (t) => {
  const desktop = createWin32Desktop()
  const window = await openWindow(t, desktop, 'run')
  const guarded = onlyInto(desktop, window.title)
  const h = await createHarness({ vision: true, ports: () => ({ desktop: guarded, desktopAvailable: () => true }) })
  h.model.script = [call('screen_type', { text: 'from the agent' }), call('screen_key', { key: 'Return' }), finish('typed it')]
  const started = await h.api('POST', '/runs', { task: 'Type into the window', target: 'screen' })
  assert.equal(started.status, 201, started.text)
  const id = started.body.id as string
  // A run left open would keep the hotkey and could still be typing.
  t.after(async () => { await h.api('POST', `/runs/${id}/stop`) })
  const request = await h.pending(id)
  assert.deepEqual(request.risks, ['form'])
  await h.answer(id, request.id, 'allow')
  const run = await h.state(id, 'finished')
  assert.deepEqual(run.steps.map((step) => step.result), ['done', 'done'])
  await window.reaches((now) => now.text === 'from the agent\r\n', 'the agent\'s text')
})

test('the system-wide hotkey is held by Windows and reports the press', { skip, timeout: 60_000 }, async (t) => {
  const desktop = createWin32Desktop()
  const window = await openWindow(t, desktop, 'hotkey')
  let pressed = 0
  assert.equal(await desktop.watchStop(() => { pressed++ }), 'registered')
  t.after(() => desktop.release())
  await window.act({ type: 'key', key: 'ctrl+alt+shift+Escape' })
  await until(() => (pressed > 0 ? pressed : null), 'the hotkey')
  assert.equal(pressed, 1)
})
