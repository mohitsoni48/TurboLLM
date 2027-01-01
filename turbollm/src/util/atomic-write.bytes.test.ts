// TSUP-C-033.1 (contract:tsup-atomic-bytes, steps 1 and 3): the atomic writer takes bytes. Each byte file reads back
// identical by length and SHA-256; a failed rename leaves no temp file and the target unchanged. The writer's input
// type is checked through the type checker's programmatic interface, because node's writeFileSync already accepts
// bytes at run time and only the declared type tells whether the writer is meant to take them.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { tmpDir } from '../test-support/tmp'
import { writeFileAtomicSync } from './atomic-write'

const MIB = 1024 * 1024
const NOT_TEXT = Uint8Array.of(0xff, 0xfe, 0x00, 0x80)

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Seeded pseudo-random bytes (xorshift32), so the 1 MiB case is the same every run. */
function seededBytes(length: number, seed = 0x2545f491): Uint8Array {
  const bytes = new Uint8Array(length)
  let state = seed
  for (let i = 0; i < length; i++) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    bytes[i] = state & 0xff
  }
  return bytes
}

function assertReadsBack(file: string, written: Uint8Array): void {
  const stored = readFileSync(file)
  assert.equal(stored.length, written.length)
  assert.equal(sha256(stored), sha256(written))
}

/** Type-checks `source` as if it were a file beside atomic-write.ts, with tsconfig.json's options. */
function typeErrorsOf(source: string): string[] {
  const utilDir = dirname(fileURLToPath(import.meta.url))
  const configPath = resolve(utilDir, '../../tsconfig.json')
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config, ts.sys, dirname(configPath))
  const probePath = join(utilDir, 'tsup-atomic-bytes-probe.ts')
  const host = ts.createCompilerHost(config.options)
  const readFile = host.readFile.bind(host)
  const fileExists = host.fileExists.bind(host)
  const getSourceFile = host.getSourceFile.bind(host)
  host.readFile = (path) => (path === probePath ? source : readFile(path))
  host.fileExists = (path) => path === probePath || fileExists(path)
  host.getSourceFile = (path, language, ...rest) =>
    path === probePath ? ts.createSourceFile(path, source, language) : getSourceFile(path, language, ...rest)
  const program = ts.createProgram([probePath], { ...config.options, noUnusedLocals: false }, host)
  return ts
    .getPreEmitDiagnostics(program, program.getSourceFile(probePath))
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
}

test('TSUP-C-033.1 the writer declares bytes as well as text in its input type', () => {
  const errors = typeErrorsOf(
    [
      "import { writeFileAtomicSync } from './atomic-write'",
      "writeFileAtomicSync('/tmp/x', new Uint8Array([1, 2, 3]))",
      "writeFileAtomicSync('/tmp/y', 'text still allowed')",
    ].join('\n'),
  )
  assert.deepEqual(errors, [])
})

const BYTE_CASES: { name: string; bytes: Uint8Array }[] = [
  { name: 'empty bytes', bytes: new Uint8Array(0) },
  { name: 'bytes that are not valid text (ff fe 00 80)', bytes: NOT_TEXT },
  { name: '1 MiB of seeded pseudo-random bytes', bytes: seededBytes(MIB) },
]

for (const { name, bytes } of BYTE_CASES) {
  test(`TSUP-C-033.1 ${name} read back identical by length and SHA-256`, () => {
    const dir = tmpDir('tsup-atomic-bytes-')
    const file = join(dir, 'model.bin')
    writeFileAtomicSync(file, bytes)
    assertReadsBack(file, bytes)
    assert.deepEqual(readdirSync(dir), ['model.bin'])
  })
}

test('TSUP-C-033.1 bytes over an existing file replace it exactly', () => {
  const dir = tmpDir('tsup-atomic-bytes-')
  const file = join(dir, 'model.bin')
  writeFileAtomicSync(file, seededBytes(4096, 7))
  writeFileAtomicSync(file, NOT_TEXT)
  assertReadsBack(file, NOT_TEXT)
  assert.deepEqual(readdirSync(dir), ['model.bin'])
})

test('TSUP-C-033.1 a failed rename while writing bytes throws, leaves no temp file and the target unchanged', () => {
  const dir = tmpDir('tsup-atomic-bytes-')
  const target = join(dir, 'is-a-directory')
  mkdirSync(target)
  writeFileSync(join(target, 'inside.txt'), 'kept')
  assert.throws(() => writeFileAtomicSync(target, NOT_TEXT))
  assert.deepEqual(readdirSync(dir), ['is-a-directory'])
  assert.deepEqual(readdirSync(target), ['inside.txt'])
})
