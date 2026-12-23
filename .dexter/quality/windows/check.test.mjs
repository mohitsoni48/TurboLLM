import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { lintFiles, ROOT } from './lint.mjs'
import { customFindings } from './rules.mjs'

const rulesIn = (text, path = 'turbollm/src/a.ts') => customFindings(path, text).map((finding) => finding.rule)

// The examples are strings handed to the parser; nothing here opens a port or starts a process.
const CUSTOM = {
  'tllm/unsanctioned-port': {
    fail: ["const u = 'http://127.0.0.1:9222/json'", 'server.listen(5173)', 'const o = { port: 8080 }', 'const u = `ws://localhost:3000/${path}`'],
    pass: ["const u = 'http://127.0.0.1:6996'", 'server.listen(0)', 'const o = { port: 6997 }', 'server.listen(port)'],
  },
  'tllm/platform-extension': {
    fail: ["spawn('chrome.exe')", "const s = 'run.cmd'", 'const p = `${dir}/msedge.exe`'],
    pass: ["const b = process.platform === 'win32' ? 'chrome.exe' : 'chrome'", "if (isWindows) { run('a.cmd') }", "function windowsCandidates() { return ['msedge.exe'] }", "const WINDOWS_BROWSERS = ['chrome.exe']", "const paths = { win32: ['chrome.exe'] }"],
  },
  'tllm/drive-letter': {
    fail: ["const p = 'C:\\\\Program Files'", "const p = 'D:/models'"],
    pass: ["const p = join(process.env.ProgramFiles ?? '', 'Google')", "const u = 'https://example.com'"],
  },
  'tllm/browser-protection': {
    fail: ["args.push('--no-sandbox')", "args.push('--remote-debugging-port=0')"],
    pass: ["args.push('--no-first-run')"],
  },
  'tllm/url-pathname': {
    fail: ["const p = new URL('./x', import.meta.url).pathname"],
    pass: ["const p = fileURLToPath(new URL('./x', import.meta.url))", 'const p = new URL(request.url).pathname'],
  },
  'tllm/mutable-global': {
    fail: ['let current: string | undefined', 'export var runs = 0'],
    pass: ['const runs = new Map()', 'function f() { let x = 1; return x }'],
  },
  'tllm/no-suppression': {
    fail: ['// @ts-ignore', '// biome-ignore lint/x: why', '/* eslint-disable */', '// @ts-expect-error'],
    pass: ['// this explains why'],
  },
  'tllm/file-too-long': {
    fail: ['const a = 1\n'.repeat(601)],
    pass: ['const a = 1\n'.repeat(600)],
  },
}

for (const [rule, { fail, pass }] of Object.entries(CUSTOM)) {
  test(rule, () => {
    for (const text of fail) assert.ok(rulesIn(text).includes(rule), `should report: ${text.slice(0, 80)}`)
    for (const text of pass) assert.ok(!rulesIn(text).includes(rule), `should accept: ${text.slice(0, 80)}`)
  })
}

test('test files are held only to the suppression rule', () => {
  assert.deepEqual(rulesIn("let u = 'http://127.0.0.1:9222'", 'turbollm/src/a.test.ts'), [])
  assert.deepEqual(rulesIn('// @ts-ignore', 'turbollm/src/a.test.ts'), ['tllm/no-suppression'])
})

const longBody = Array.from({ length: 82 }, (_, i) => `  const v${i} = ${i}\n  use(v${i})`).join('\n')
const deeplyNested = `export function f(a: number) {${'if (a) { for (;a;) {'.repeat(4)}a--${'}}'.repeat(4)}}\n`

// The Biome rules this profile turns on beyond (or relies on from) the recommended set: [rule, fails, passes, extension].
const BIOME = [
  ['lint/style/noRestrictedImports', "import p from 'puppeteer'\np()\n", "import p from 'puppeteer-core'\np()\n"],
  ['lint/suspicious/noEmptyBlockStatements', 'export function f() { try { g() } catch {} }\n', 'export function f() { try { g() } catch (e) { report(e) } }\n'],
  ['lint/suspicious/noConsole', "console.log('x')\n", "console.error('x')\n"],
  ['lint/nursery/noFloatingPromises', 'async function g() {}\nexport function f() { g() }\n', 'async function g() {}\nexport async function f() { await g() }\n'],
  ['lint/nursery/noMisusedPromises', 'async function g() { return true }\nexport function f() { if (g()) return 1\n return 2 }\n', 'async function g() { return true }\nexport async function f() { if (await g()) return 1\n return 2 }\n'],
  ['lint/complexity/noExcessiveLinesPerFunction', `export function f() {\n${longBody}\n}\n`, 'export function f() { return 1 }\n'],
  ['lint/complexity/noExcessiveCognitiveComplexity', deeplyNested, 'export function f(a: number) { return a }\n'],
  ['lint/security/noDangerouslySetInnerHtml', 'export const A = (h: string) => <div dangerouslySetInnerHTML={{ __html: h }} />\n', 'export const A = (h: string) => <div>{h}</div>\n', 'tsx'],
  ['lint/correctness/useHookAtTopLevel', "import { useState } from 'react'\nexport function A(x: boolean) { if (x) { useState(0) } return null }\n", "import { useState } from 'react'\nexport function A() { useState(0)\n return null }\n", 'tsx'],
  ['lint/correctness/useExhaustiveDependencies', "import { useEffect } from 'react'\nexport function A({ x }: { x: number }) { useEffect(() => { use(x) }, [])\n return null }\n", "import { useEffect } from 'react'\nexport function A({ x }: { x: number }) { useEffect(() => { use(x) }, [x])\n return null }\n", 'tsx'],
]

const dir = mkdtempSync(join(tmpdir(), 'tllm-quality-'))
after(() => rmSync(dir, { recursive: true, force: true }))

test('Biome rules fire on the failing example and not on the passing one', () => {
  copyFileSync(join(ROOT, 'turbollm/biome.dexter.jsonc'), join(dir, 'biome.dexter.jsonc'))
  const files = BIOME.flatMap(([, fail, pass, extension = 'ts'], index) => {
    writeFileSync(join(dir, `fail${index}.${extension}`), fail)
    writeFileSync(join(dir, `pass${index}.${extension}`), pass)
    return [`fail${index}.${extension}`, `pass${index}.${extension}`]
  })
  const found = new Set(lintFiles(files, dir).map((finding) => `${finding.path.replace(/\.tsx?$/, '')} ${finding.rule}`))
  BIOME.forEach(([rule], index) => {
    assert.ok(found.has(`fail${index} ${rule}`), `${rule} should fire`)
    assert.ok(!found.has(`pass${index} ${rule}`), `${rule} should stay quiet`)
  })
})
