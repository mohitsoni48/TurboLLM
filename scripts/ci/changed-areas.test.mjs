// Plain `node --test`, zero dependencies.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { androidChanged, changedFiles, diveChanged } from './changed-areas.mjs';

const YES = [
  'android/app/build.gradle.kts',
  'android/engines/llama-vulkan/pin.json',
  'turbollm/src/server.ts',
  'turbollm/web/src/App.tsx',
  'turbollm/core/Cargo.toml',
  'turbollm/package.json',
  'turbollm/package-lock.json',
  'turbollm/tsup.android.config.ts',
  'turbollm/patches/some.patch',
  '.github/workflows/ci.yml',
  '.github/workflows/android-release.yml',
];
for (const f of YES) {
  test(`androidChanged: ${f} is an Android path`, () => assert.equal(androidChanged([f]), true));
}

const NO = ['android/README.md', 'android/docs/deep/notes.md', 'docs/x.md', 'turbollm/README.md', '.github/workflows/core-build.yml', 'scripts/release.mjs'];
for (const f of NO) {
  test(`androidChanged: ${f} is not an Android path`, () => assert.equal(androidChanged([f]), false));
}

test('androidChanged: one matching file among many is enough; empty list is false', () => {
  assert.equal(androidChanged(['docs/x.md', 'turbollm/web/index.html']), true);
  assert.equal(androidChanged([]), false);
});

test('androidChanged: normalises Windows separators', () => {
  assert.equal(androidChanged(['android\\app\\Main.kt']), true);
});

test('changedFiles: an empty or all-zero base means "everything changed"', () => {
  const never = () => { throw new Error('git must not be called'); };
  assert.equal(changedFiles('', 'abc', never), null);
  assert.equal(changedFiles('0'.repeat(40), 'abc', never), null);
});

test('changedFiles: a failing git diff yields null; success yields the lines', () => {
  assert.equal(changedFiles('a', 'b', () => ({ status: 128, stdout: '' })), null);
  const seen = [];
  const run = (args) => { seen.push(args); return { status: 0, stdout: 'a.txt\nandroid/x.kt\n' }; };
  assert.deepEqual(changedFiles('a', 'b', run), ['a.txt', 'android/x.kt']);
  assert.deepEqual(seen[0], ['diff', '--name-only', 'a', 'b']);
});

test('diveChanged: the program and its workflow, but not its docs or the rest', () => {
  for (const f of ['turbollm/dive/shell/src/bar.rs', 'turbollm/dive/Cargo.lock', 'turbollm\\dive\\ui\\bar.html', '.github/workflows/dive-build.yml']) assert.equal(diveChanged([f]), true, f);
  for (const f of ['turbollm/dive/README.md', 'turbollm/src/dive/companion.ts', 'turbollm/package.json', '.github/workflows/ci.yml', 'docs/x.md']) assert.equal(diveChanged([f]), false, f);
  assert.equal(diveChanged(['docs/x.md', 'turbollm/dive/deny.toml']), true);
  assert.equal(diveChanged([]), false);
});

test('CLI: a zero base prints that everything changed', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./changed-areas.mjs', import.meta.url)), '--base', '0'.repeat(40), '--head', 'HEAD'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'android=true\ndive=true');
});
