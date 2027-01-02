// The Windows screen, without Windows: what it asks PowerShell to do, and how it reads what comes back.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WIN32_HOTKEY_SCRIPT } from './desktop-hotkey'
import {
  createWin32Desktop, OBSERVE_SCRIPT, parseObservation, powershellFor, powershellName, SCREENSHOT_SCRIPT, sendKeysKey,
  sendKeysText,
  type Win32DesktopOptions, windowAtScript,
} from './desktop-win32'

test('text is typed as itself, with the characters SendKeys reads as instructions braced', () => {
  assert.equal(sendKeysText('hello'), 'hello')
  assert.equal(sendKeysText('50% + 5 = 55'), '50{%} {+} 5 = 55')
  assert.equal(sendKeysText('{braces} [brackets] (parens) ^caret~'), '{{}braces{}} {[}brackets{]} {(}parens{)} {^}caret{~}')
  assert.equal(sendKeysText('one\ntwo\r\nthree'), 'one{ENTER}two{ENTER}three')
})

test('a key is pressed in the Windows form, and one with no form is refused', () => {
  assert.equal(sendKeysKey('Return'), '{ENTER}')
  assert.equal(sendKeysKey('ctrl+s'), '^s')
  assert.equal(sendKeysKey('ctrl+shift+S'), '^+S')
  assert.equal(sendKeysKey('ctrl++'), null)
  assert.equal(sendKeysKey('alt+Tab'), '%{TAB}')
  assert.equal(sendKeysKey('F5'), '{F5}')
  assert.equal(sendKeysKey('Page_Up'), '{PGUP}')
  assert.equal(sendKeysKey('ctrl+alt+e'), '^%e')
  assert.equal(sendKeysKey('hyper+q'), null)
  assert.equal(sendKeysKey('ctrl+'), null)
})

test('each action becomes one PowerShell call that does exactly it', () => {
  const script = (action: Parameters<typeof powershellFor>[0]) => powershellFor(action, null)?.script ?? ''
  const keys = (action: Parameters<typeof powershellFor>[0]) => powershellFor(action, null)?.env?.TURBOLLM_KEYS
  assert.match(script({ type: 'click', x: 10, y: 20, button: 'left' }), /SetCursorPos\(\$b\.Left \+ 10, \$b\.Top \+ 20\).*mouse_event\(2.*mouse_event\(4/s)
  assert.match(script({ type: 'click', x: 1, y: 2, button: 'right' }), /mouse_event\(8.*mouse_event\(16/s)
  assert.match(script({ type: 'double_click', x: 3, y: 4 }), /1\.\.2/)
  assert.equal(keys({ type: 'type', text: "it's" }), "it's")
  assert.equal(keys({ type: 'key', key: 'ctrl+s' }), '^s')
  assert.equal(keys({ type: 'key', key: 'Menu' }), '+{F10}')
  assert.match(script({ type: 'scroll', direction: 'up', amount: 3 }), /1\.\.3.*0x0800,0,0,120/s)
  assert.match(script({ type: 'scroll', direction: 'down', amount: 99 }), /1\.\.20.*-120/s)
  assert.equal(powershellFor({ type: 'key', key: 'hyper+q' }, null), null)
})

test('a screen reading is read strictly, and anything else is not a reading', () => {
  const line = JSON.stringify({ x: 100, y: 200, width: 1920, height: 1080, id: '131234', title: 'Notes', app: 'notepad' })
  assert.deepEqual(parseObservation(line), {
    screen: { width: 1920, height: 1080 }, pointer: { x: 100, y: 200 }, window: { id: '131234', title: 'Notes', app: 'notepad' },
  })
  assert.deepEqual(parseObservation(JSON.stringify({ x: 1, y: 2, width: 800, height: 600, id: '0', title: '', app: '' })), {
    screen: { width: 800, height: 600 }, pointer: { x: 1, y: 2 }, window: null,
  })
  for (const bad of ['', 'not json', '{"x":1}', '{"x":1,"y":2,"width":0,"height":600}']) {
    assert.equal(parseObservation(bad), null, bad)
  }
})

test('the picture is the whole virtual screen, written where the caller asks', () => {
  assert.match(SCREENSHOT_SCRIPT, /CopyFromScreen/)
  assert.match(SCREENSHOT_SCRIPT, /\$env:TURBOLLM_SHOT/)
  assert.match(SCREENSHOT_SCRIPT, /ImageFormat\]::Png/)
})

test('Windows is named for what it cannot do here, and never claims to work elsewhere', () => {
  const reason = (options: Win32DesktopOptions) => createWin32Desktop({ platform: 'win32', has: () => true, run: async () => ({ stdout: '', stderr: '' }), ...options }).unsupported()
  assert.match(reason({ platform: 'linux' }) ?? '', /not Windows/)
  assert.match(reason({ has: () => false }) ?? '', /PowerShell/)
  assert.equal(reason({}), null)
  assert.equal(powershellName((file) => file === 'pwsh.exe'), 'pwsh.exe')
  assert.equal(powershellName(() => false), null)
})

test('the Windows stop hotkey is the same combination, held by the system', () => {
  assert.match(WIN32_HOTKEY_SCRIPT, /RegisterHotKey/)
  assert.match(WIN32_HOTKEY_SCRIPT, /0x1B/)
  assert.match(WIN32_HOTKEY_SCRIPT, /0x0312/)
})

test('nothing a model typed is part of the script or the command line', async () => {
  // PowerShell reads typographic quotes as quotes, and may write a script block to the event log.
  const text = "it's \u2018one\u2019 \u201Atwo\u201B $env:PATH secret-4417"
  const calls: Array<{ args: readonly string[]; env?: NodeJS.ProcessEnv; timeoutMs?: number }> = []
  const desktop = createWin32Desktop({
    platform: 'win32', has: () => true,
    run: async (_file, args, options) => { calls.push({ args, env: options?.env, timeoutMs: options?.timeoutMs }); return { stdout: '', stderr: '' } },
  })
  assert.deepEqual(await desktop.act({ type: 'type', text }, null), { ok: true })
  assert.ok(!calls[0]!.args.join(' ').includes('secret-4417'), calls[0]!.args.join(' '))
  assert.equal(calls[0]!.env?.TURBOLLM_KEYS, sendKeysText(text))
  assert.ok((calls[0]!.timeoutMs ?? 0) >= 30_000, 'seconds are spent compiling before a key is sent')
})

test('ending the run stops an action that is still going, and the next one runs', async () => {
  let hold = true
  const desktop = createWin32Desktop({
    platform: 'win32', has: () => true,
    run: (_file, _args, options) => new Promise((resolve, reject) => {
      if (!hold) return resolve({ stdout: '', stderr: '' })
      options?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    }),
  })
  const acting = desktop.act({ type: 'type', text: 'long' }, null)
  desktop.release()
  assert.equal((await acting).ok, false)
  hold = false
  assert.deepEqual(await desktop.act({ type: 'type', text: 'next' }, null), { ok: true })
})

test('a pointer that could not be moved fails the action before anything is clicked', () => {
  assert.match(powershellFor({ type: 'click', x: 1, y: 2, button: 'left' }, null)?.script ?? '', /if \(-not \[W\.U\]::SetCursorPos\(.*\)\) \{ throw/)
})

test('every script sees real pixels and stops at the first error', () => {
  const scripts = [OBSERVE_SCRIPT, SCREENSHOT_SCRIPT, powershellFor({ type: 'click', x: 1, y: 2, button: 'left' }, null)?.script ?? '']
  for (const script of scripts) {
    assert.match(script, /^\$ErrorActionPreference = 'Stop'/)
    assert.match(script, /SetProcessDpiAwarenessContext\(\[IntPtr\]\(-4\)\)/)
  }
})

test('a point of the picture is moved by where the virtual screen starts, and the pointer is moved back', () => {
  for (const type of ['click', 'double_click'] as const) {
    assert.match(powershellFor({ type, x: 10, y: 20, button: 'left' }, null)?.script ?? '', /SetCursorPos\(\$b\.Left \+ 10, \$b\.Top \+ 20\)/)
  }
  assert.match(OBSERVE_SCRIPT, /x = \$p\.X - \$b\.Left; y = \$p\.Y - \$b\.Top/)
})

test('the wheel amount is signed, so scrolling down is not refused', () => {
  assert.match(powershellFor({ type: 'scroll', direction: 'down', amount: 1 }, null)?.script ?? '', /mouse_event\(uint f, uint dx, uint dy, int d, int e\)/)
})

test('a combination Windows cannot send is refused, not replaced by another one', () => {
  assert.equal(sendKeysKey('super+e'), null)
})

test('a window name is read as Unicode, so the rules judge the name the user sees', () => {
  assert.match(OBSERVE_SCRIPT, /CharSet = CharSet\.Unicode\)\] public static extern int GetWindowText\(/)
})

const notes = { id: '131234', title: "Notes \u2018draft\u2019 $env:PATH", app: 'notepad' }

test('the window is compared in the same script, before anything is sent, and never written into it', () => {
  const sent = { click: /\[W\.U\]::SetCursorPos/, double_click: /\[W\.U\]::SetCursorPos/, type: /SendWait/, key: /SendWait/, scroll: /mouse_event\(0x0800/ }
  const reached = {
    click: /Window-At \(\$b\.Left \+ 3\) \(\$b\.Top \+ 4\)/, double_click: /Window-At \(\$b\.Left \+ 3\)/,
    type: /Read-Window \(\[W\.W\]::GetForegroundWindow/, key: /Read-Window \(\[W\.W\]::GetForegroundWindow/, scroll: /Window-At \(\[System\.Windows\.Forms\.Cursor\]::Position/,
  }
  const actions = [
    { type: 'click', x: 3, y: 4, button: 'left' }, { type: 'double_click', x: 3, y: 4 }, { type: 'type', text: 'hi' },
    { type: 'key', key: 'Tab' }, { type: 'scroll', direction: 'up', amount: 1 },
  ] as const
  for (const action of actions) {
    const call = powershellFor(action, notes)
    const script = call?.script ?? ''
    assert.match(script, reached[action.type], action.type)
    const [stops, sends] = [script.indexOf("'changed'; exit 0"), script.search(sent[action.type])]
    assert.ok(stops > 0 && stops < sends, `${action.type}: compared at ${stops}, sent at ${sends}`)
    assert.ok(!script.includes('draft'), 'a window title is data, not script')
    assert.deepEqual([call?.env?.TURBOLLM_WINDOW_id, call?.env?.TURBOLLM_WINDOW_title, call?.env?.TURBOLLM_WINDOW_app], [notes.id, notes.title, notes.app])
  }
  assert.equal(powershellFor(actions[3], null)?.env?.TURBOLLM_WINDOW_id, '', 'no window is expected by an empty name')
})

test('another window in front is reported as changed, not as done or failed', async () => {
  const answering = (stdout: string) => createWin32Desktop({ platform: 'win32', has: () => true, run: async () => ({ stdout, stderr: '' }) })
  assert.deepEqual(await answering('changed\r\n').act({ type: 'key', key: 'Tab' }, notes), { ok: false, changed: true })
  assert.deepEqual(await answering('').act({ type: 'key', key: 'Tab' }, notes), { ok: true })
})

test('the window at a point is its top-level window, read in real pixels', async () => {
  const scripts: string[] = []
  const desktop = createWin32Desktop({
    platform: 'win32', has: () => true,
    run: async (_file, args) => { scripts.push(args.at(-1) ?? ''); return { stdout: `${JSON.stringify(notes)}\r\n`, stderr: '' } },
  })
  assert.deepEqual(await desktop.windowAt(30, 40), notes)
  assert.deepEqual(scripts, [windowAtScript(30, 40)])
  assert.match(scripts[0]!, /SetProcessDpiAwarenessContext.*GetAncestor\(.*WindowFromPoint\(.*\$b\.Left \+ 30.*\$b\.Top \+ 40/s)
})

test('a long text is given the time it takes to type', async () => {
  const limits: number[] = []
  const desktop = createWin32Desktop({
    platform: 'win32', has: () => true,
    run: async (_file, _args, options) => { limits.push(options?.timeoutMs ?? 0); return { stdout: '', stderr: '' } },
  })
  await desktop.act({ type: 'type', text: 'a' }, null)
  await desktop.act({ type: 'type', text: 'a'.repeat(4_000) }, null)
  assert.ok(limits[1]! - limits[0]! >= 4_000 * 12, limits.join(', '))
})
