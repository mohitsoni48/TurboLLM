import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { decideBeforeBuild, decideUpload, patchSetHash, releaseName } from './engine-release-name.mjs'

const COMMIT = '9dcf84e5ae2718947188b539aab8b9c2b15d3ba1'
const sha = (data) => createHash('sha256').update(data).digest('hex')

test('the patch hash is the first 8 hex of sha256 over the concatenated patch contents in list order', () => {
  const a = Buffer.from('patch a\n')
  const b = Buffer.from('patch b\n')
  assert.equal(patchSetHash([a, b]), sha(Buffer.concat([a, b])).slice(0, 8))
})

test('the patch order changes the hash', () => {
  const a = Buffer.from('aa')
  const b = Buffer.from('bb')
  assert.notEqual(patchSetHash([a, b]), patchSetHash([b, a]))
})

test('an edited patch changes the release name', () => {
  const before = releaseName({ kind: 'vulkan', commit: COMMIT, patches: [Buffer.from('one')] })
  const after = releaseName({ kind: 'vulkan', commit: COMMIT, patches: [Buffer.from('two')] })
  assert.notEqual(before, after)
})

test('a pin with an empty or missing patch list names the release with the empty-set hash', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { main } = await import('./engine-release-name.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'release-name-'))
  try {
    const expected = `android-engine-${COMMIT.slice(0, 12)}-p${sha('').slice(0, 8)}`
    for (const [file, pin] of [['empty.json', { commit: COMMIT, patches: [] }], ['missing.json', { commit: COMMIT }]]) {
      writeFileSync(join(dir, file), JSON.stringify(pin))
      const lines = []
      main(['name', '--pin', join(dir, file), '--patches-dir', join(dir, 'no-such-dir'), '--kind', 'vulkan'], (line) => lines.push(line))
      assert.deepEqual(lines, [expected], file)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the Vulkan engine release name is android-engine-<sha12>-p<hash8>', () => {
  const patches = [Buffer.from('x')]
  assert.equal(releaseName({ kind: 'vulkan', commit: COMMIT, patches }), `android-engine-9dcf84e5ae27-p${sha('x').slice(0, 8)}`)
})

test('the CPU engine release name is android-cpu-engine-<sha12>-p<hash8>', () => {
  const patches = [Buffer.from('x')]
  assert.equal(releaseName({ kind: 'cpu', commit: COMMIT, patches }), `android-cpu-engine-9dcf84e5ae27-p${sha('x').slice(0, 8)}`)
})

test('an empty patch list still gives a deterministic name', () => {
  assert.equal(releaseName({ kind: 'cpu', commit: COMMIT, patches: [] }), `android-cpu-engine-9dcf84e5ae27-p${sha('').slice(0, 8)}`)
})

test('a bad kind or commit is refused', () => {
  assert.throws(() => releaseName({ kind: 'gpu', commit: COMMIT, patches: [] }), /kind/)
  assert.throws(() => releaseName({ kind: 'cpu', commit: 'abc', patches: [] }), /commit/)
  assert.throws(() => releaseName({ kind: 'cpu', commit: null, patches: [] }), /commit/)
})

const HEX_A = 'a'.repeat(64)
const HEX_B = 'b'.repeat(64)

test('before the build: an asset equal to the pin means skip', () => {
  assert.equal(decideBeforeBuild({ pinSha256: HEX_A, existingSha256: HEX_A }).action, 'skip')
})

test('before the build: an asset that differs from a non-null pin is refused, never overwritten', () => {
  const decision = decideBeforeBuild({ pinSha256: HEX_A, existingSha256: HEX_B })
  assert.equal(decision.action, 'refuse')
  assert.match(decision.message, /clobber|overwrit/i)
})

test('before the build: a non-null pin with no asset builds', () => {
  assert.equal(decideBeforeBuild({ pinSha256: HEX_A, existingSha256: null }).action, 'build')
})

test('before the build: a null pin builds, with or without an existing asset', () => {
  assert.equal(decideBeforeBuild({ pinSha256: null, existingSha256: null }).action, 'build')
  assert.equal(decideBeforeBuild({ pinSha256: null, existingSha256: HEX_B }).action, 'build')
})

test('the sha comparison ignores case', () => {
  assert.equal(decideBeforeBuild({ pinSha256: HEX_A.toUpperCase(), existingSha256: HEX_A }).action, 'skip')
})

test('after the build: a result that differs from a non-null pin is not uploaded', () => {
  assert.equal(decideUpload({ pinSha256: HEX_A, builtSha256: HEX_B }).action, 'refuse')
  assert.equal(decideUpload({ pinSha256: HEX_A, builtSha256: HEX_A }).action, 'upload')
  assert.equal(decideUpload({ pinSha256: null, builtSha256: HEX_B }).action, 'upload')
})
