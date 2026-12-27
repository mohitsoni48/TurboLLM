import test from 'node:test'
import assert from 'node:assert/strict'
import { hostPathScrubber, pathForms } from './host-paths'

// Paths no machine has, so pathForms finds nothing to resolve and checks only the forms it builds.
const WIN_HOME = 'C:\\Users\\Dév Ashish-test-0x51'
const WIN_SANDBOX = `${WIN_HOME}\\.turbollm\\runtimes\\sandbox`
const winScrub = hostPathScrubber([{ path: WIN_SANDBOX, as: '<sandbox>' }, { path: WIN_HOME, as: '~' }], 'win32')

test('host paths (Windows): every form a run may print is replaced, the sandbox folder before the home folder around it', () => {
  const cases: Array<[string, string]> = [
    [`Deno.execPath(): ${WIN_SANDBOX}\\deno-2.9.6\\deno.exe`, 'Deno.execPath(): <sandbox>\\deno-2.9.6\\deno.exe'],
    [`cwd ${WIN_SANDBOX}`, 'cwd <sandbox>'],
    [`args ${WIN_SANDBOX.replace(/\\/g, '/')}/pyodide-0.29.5`, 'args <sandbox>/pyodide-0.29.5'],
    [`repr '${WIN_SANDBOX.replace(/\\/g, '\\\\')}\\\\deno'`, "repr '<sandbox>\\\\deno'"],
    [`at file:///${WIN_SANDBOX.replace(/\\/g, '/')}/pyodide-0.29.5/pyodide.asm.js:9:1`, 'at <sandbox>/pyodide-0.29.5/pyodide.asm.js:9:1'],
    [`at ${encodeURI(`file:///${WIN_SANDBOX.replace(/\\/g, '/')}`)}/pyodide.asm.js`, 'at <sandbox>/pyodide.asm.js'],
    [`npm put it in ${WIN_HOME}\\AppData\\Local\\npm-cache`, 'npm put it in ~\\AppData\\Local\\npm-cache'],
    [`lower case: ${WIN_SANDBOX.toLowerCase()}\\x`, 'lower case: <sandbox>\\x'],
    [`at the end of a sentence: ${WIN_HOME}.`, 'at the end of a sentence: ~.'],
  ]
  for (const [text, want] of cases) assert.equal(winScrub(text), want, text)
})

test('host paths (Windows): a longer folder name that only starts the same is left alone', () => {
  assert.equal(winScrub(`${WIN_HOME}2\\x`), `${WIN_HOME}2\\x`)
})

test('host paths (Linux, macOS): replaced as given, and case is kept apart', () => {
  const scrub = hostPathScrubber([{ path: '/home/dev-0x51/.turbollm/runtimes/sandbox/', as: '<sandbox>' }, { path: '/home/dev-0x51', as: '~' }], 'linux')
  assert.equal(scrub('/home/dev-0x51/.turbollm/runtimes/sandbox/deno-2.9.6/deno'), '<sandbox>/deno-2.9.6/deno')
  assert.equal(scrub('file:///home/dev-0x51/.turbollm/runtimes/sandbox/pyodide.asm.js'), '<sandbox>/pyodide.asm.js')
  assert.equal(scrub('/home/dev-0x51/notes and /home/dev-0x51'), '~/notes and ~')
  assert.equal(scrub('/home/dev-0x51x/notes'), '/home/dev-0x51x/notes')
  assert.equal(scrub('/HOME/DEV-0X51/notes'), '/HOME/DEV-0X51/notes')
})

test('host paths: a file URL percent-encodes an account name with spaces or accents, and that form is replaced too', () => {
  const forms = pathForms(WIN_HOME, 'win32')
  assert.ok(forms.includes('file:///C:/Users/D%C3%A9v%20Ashish-test-0x51'), forms.join('\n'))
  assert.equal(winScrub('file:///C:/Users/D%C3%A9v%20Ashish-test-0x51/x'), '~/x')
})

test('host paths: text with none of them, and a folder one level from the top, are left as they are', () => {
  assert.equal(winScrub('print(2) -> 2'), 'print(2) -> 2')
  assert.equal(hostPathScrubber([{ path: '/', as: '~' }], 'linux')('/etc/hosts'), '/etc/hosts')
  // A container's HOME: /tmp is a folder inside the sandbox too, and what code there prints about it is its own.
  assert.equal(hostPathScrubber([{ path: '/tmp', as: '~' }, { path: '/root', as: '~' }], 'linux')('saved /tmp/out.csv in /root'), 'saved /tmp/out.csv in /root')
  assert.equal(hostPathScrubber([{ path: 'C:\\', as: '~' }], 'win32')('C:\\x and c:/y'), 'C:\\x and c:/y')
})

test('host paths: a path that only ends with the folder is left alone, one that starts with it after a slash is not', () => {
  const scrub = hostPathScrubber([{ path: '/home/dev-0x51', as: '~' }], 'linux')
  assert.equal(scrub('/data/home/dev-0x51/x'), '/data/home/dev-0x51/x')
  assert.equal(scrub('x/home/dev-0x51'), 'x/home/dev-0x51')
  assert.equal(scrub('"/home/dev-0x51/x" (/home/dev-0x51)'), '"~/x" (~)')
  assert.equal(winScrub(`\\\\?\\${WIN_HOME}\\x`), '\\\\?\\~\\x')
})

test('host paths (Windows): an account name whose lower case is longer (Turkish İ) is replaced in either case', () => {
  const scrub = hostPathScrubber([{ path: 'C:\\Users\\İsmail-test-0x51', as: '~' }], 'win32')
  assert.equal(scrub('at C:\\Users\\İsmail-test-0x51\\x'), 'at ~\\x')
  assert.equal(scrub('at c:/users/i̇smail-test-0x51/x'), 'at ~/x')
  assert.equal(scrub('at C:\\Users\\İsmail-test-0x51x\\x'), 'at C:\\Users\\İsmail-test-0x51x\\x')
})

test('host paths: a runtime that cannot parse \\p{...} (nodejs-mobile) still hides the paths', (t) => {
  const RealRegExp = globalThis.RegExp
  t.after(() => { globalThis.RegExp = RealRegExp })
  globalThis.RegExp = class extends RealRegExp {
    constructor(pattern: string | RegExp, flags?: string) {
      if (String(pattern).includes('\\p{')) throw new SyntaxError('Invalid property name')
      super(pattern, flags)
    }
  } as RegExpConstructor
  const scrub = hostPathScrubber([{ path: '/home/dev', as: '~' }], 'linux')
  assert.equal(scrub('at /home/dev/a.py, not /home/devops'), 'at ~/a.py, not /home/devops')
})
