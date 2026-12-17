import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT = fileURLToPath(new URL('./fetch-engine-source.sh', import.meta.url))
let root
let upstream
let commit
let patchesDir

const git = (cwd, ...args) => {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return args[0] === 'diff' ? result.stdout : result.stdout.trim()
}

before(() => {
  root = mkdtempSync(join(tmpdir(), 'engine-source-'))
  upstream = join(root, 'upstream')
  patchesDir = join(root, 'patches')
  mkdirSync(upstream)
  mkdirSync(patchesDir)
  git(upstream, 'init', '-q')
  writeFileSync(join(upstream, 'file.txt'), 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n')
  git(upstream, 'add', '.')
  git(upstream, 'commit', '-q', '-m', 'base')
  commit = git(upstream, 'rev-parse', 'HEAD')
  writeFileSync(join(upstream, 'file.txt'), 'A\nb\nc\nd\ne\nf\ng\nh\ni\nj\n')
  writeFileSync(join(patchesDir, '0001-two.patch'), git(upstream, 'diff'))
  git(upstream, 'checkout', '-q', '--', 'file.txt')
  writeFileSync(join(upstream, 'file.txt'), 'a\nb\nc\nd\ne\nf\ng\nh\ni\nJ\n')
  writeFileSync(join(patchesDir, '0002-three.patch'), git(upstream, 'diff'))
  git(upstream, 'checkout', '-q', '--', 'file.txt')
  writeFileSync(join(patchesDir, '0003-bad.patch'), '--- a/file.txt\n+++ b/file.txt\n@@ -1,1 +1,1 @@\n-nothing like it\n+x\n')
})

after(() => rmSync(root, { recursive: true, force: true }))

function pinWith(name, patches, commitValue = commit) {
  const path = join(root, name)
  writeFileSync(path, JSON.stringify({ repo: 'mohitsoni48/TurboLLM-Android-Llama', commit: commitValue, patches }))
  return path
}

function run(pin, dest) {
  return spawnSync('bash', [SCRIPT, pin, dest, patchesDir, pathToFileURL(upstream).href], { encoding: 'utf8' })
}

test('fetches the pinned commit and applies the patches in list order', () => {
  const dest = join(root, 'ok')
  const result = run(pinWith('ok.json', ['0001-two.patch', '0002-three.patch']), dest)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(join(dest, 'file.txt'), 'utf8'), 'A\nb\nc\nd\ne\nf\ng\nh\ni\nJ\n')
  assert.equal(git(dest, 'rev-parse', 'HEAD'), commit)
})

test('a patch that does not apply fails and names the patch', () => {
  const result = run(pinWith('bad.json', ['0001-two.patch', '0003-bad.patch']), join(root, 'bad'))
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /0003-bad\.patch/)
})

test('a missing patch file fails and names it', () => {
  const result = run(pinWith('missing.json', ['9999-nope.patch']), join(root, 'missing'))
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /9999-nope\.patch/)
})

test('an empty patch list and a missing patch list both fetch the bare commit', () => {
  for (const [name, patches] of [['empty', []], ['absent', undefined]]) {
    const dest = join(root, `none-${name}`)
    const result = run(pinWith(`none-${name}.json`, patches), dest)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(join(dest, 'file.txt'), 'utf8'), 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n')
  }
})

test('without a url argument the clone source is https://github.com/<pin repo>.git', () => {
  const dest = join(root, 'by-repo')
  const pin = join(root, 'by-repo.json')
  writeFileSync(pin, JSON.stringify({ repo: 'mohitsoni48/TurboLLM-Android-Llama', commit, patches: [] }))
  const env = {
    ...process.env,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${pathToFileURL(upstream).href}.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/mohitsoni48/TurboLLM-Android-Llama.git',
  }
  const result = spawnSync('bash', [SCRIPT, pin, dest, patchesDir], { encoding: 'utf8', env })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(git(dest, 'rev-parse', 'HEAD'), commit)
})

test('a pin without a commit is refused', () => {
  const result = run(pinWith('null.json', [], null), join(root, 'null'))
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /commit/)
})
