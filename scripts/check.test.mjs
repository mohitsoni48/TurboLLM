// Run: node --test scripts/check.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { affectedDaemonTests, changedAreas, childEnv, planChecks, pushToCheck } from './check.mjs';

const names = (checks) => checks.map((check) => check.name);

test('a daemon source change maps to the daemon area only', () => {
  assert.deepEqual([...changedAreas(['turbollm/src/chat/folder-files/folder-file-service.ts'])], ['daemon']);
});

test('each top-level part of the repo maps to its own area', () => {
  const areas = changedAreas([
    'turbollm/web/src/App.tsx',
    'turbollm/core/src/lib.rs',
    'android/composeApp/build.gradle.kts',
    '.github/workflows/ci.yml',
    'scripts/release.mjs',
    'clients/ts/src/index.ts',
    'wrapper/main.js',
  ]);
  assert.deepEqual([...areas].sort(), ['android', 'client', 'core', 'scripts', 'web', 'workflows', 'wrapper']);
});

test('Markdown never selects a check', () => {
  assert.equal(changedAreas(['android/README.md', 'turbollm/src/notes.md', 'README.md']).size, 0);
});

test('the core scripts and ci-tests are workflow checks; Android scripts are script checks', () => {
  assert.deepEqual([...changedAreas(['turbollm/core/scripts/targets.mjs'])], ['workflows']);
  assert.deepEqual([...changedAreas(['turbollm/ci-tests/android-workflows.test.ts'])], ['workflows']);
  assert.deepEqual([...changedAreas(['android/scripts/verify-release-bundle.mjs'])].sort(), ['android', 'scripts']);
});

test('a changed source file runs the test files beside it, and a changed test file runs itself', () => {
  const tracked = [
    'turbollm/src/code/git.ts',
    'turbollm/src/code/git.test.ts',
    'turbollm/src/code/git.tether.test.ts',
    'turbollm/src/code/gitignore.test.ts',
    'turbollm/src/auth.lanauth-composed.test.ts',
  ];
  const changed = ['turbollm/src/code/git.ts', 'turbollm/src/auth.lanauth-composed.test.ts'];

  assert.deepEqual(affectedDaemonTests(changed, tracked), [
    'src/code/git.test.ts',
    'src/code/git.tether.test.ts',
    'src/auth.lanauth-composed.test.ts',
  ]);
});

test('a deleted test file is not run', () => {
  const changed = ['turbollm/src/old.test.ts', 'turbollm/src/kept.test.ts'];

  assert.deepEqual(affectedDaemonTests(changed, ['turbollm/src/kept.test.ts']), ['src/kept.test.ts']);
});

test('a slow test file gets the long timeout CI gives it', () => {
  const checks = planChecks({
    changedFiles: ['turbollm/src/cli.keeper.test.ts'],
    trackedFiles: ['turbollm/src/cli.keeper.test.ts'],
    full: false,
  });

  assert.match(checks.at(-1).command, /--test-timeout=600000 src\/cli\.keeper\.test\.ts/);
});

// A pre-push hook run from a linked worktree gets GIT_DIR: a test that runs git in a temp folder would then act on the
// real repository (its config, its branch, its remote).
test('checks run without the variables that point git at the repository being pushed', () => {
  const env = childEnv({ GIT_DIR: '/r/.git/worktrees/x', GIT_WORK_TREE: '/w', GIT_INDEX_FILE: 'i', GIT_PREFIX: 'p', PATH: '/bin' });

  assert.deepEqual(env, { PATH: '/bin' });
});

test('the hook checks a branch push of HEAD, and skips deletes, tags and other branches', () => {
  const zero = '0'.repeat(40);
  const head = 'a'.repeat(40);
  const other = 'b'.repeat(40);

  assert.equal(pushToCheck(`refs/heads/x ${head} refs/heads/x ${zero}\n`, head).check, true);
  assert.equal(pushToCheck(`(delete) ${zero} refs/heads/x ${other}\n`, head).check, false);
  assert.equal(pushToCheck(`refs/tags/v1.0.0 ${head} refs/tags/v1.0.0 ${zero}\n`, head).check, false);
  const elsewhere = pushToCheck(`refs/heads/y ${other} refs/heads/y ${zero}\n`, head);
  assert.equal(elsewhere.check, false);
  assert.match(elsewhere.reason, /refs\/heads\/y is not checked out/);
});

test('a daemon change runs typecheck, lint and only the affected unit tests', () => {
  const checks = planChecks({
    changedFiles: ['turbollm/src/code/git.ts'],
    trackedFiles: ['turbollm/src/code/git.ts', 'turbollm/src/code/git.test.ts'],
    full: false,
  });

  assert.deepEqual(names(checks), ['daemon: typecheck', 'daemon: lint', 'daemon: affected unit tests']);
  assert.match(checks[2].command, /src\/code\/git\.test\.ts/);
});

test('a web change typechecks the app and the Playwright specs', () => {
  const checks = planChecks({ changedFiles: ['turbollm/web/e2e/fixtures/models-mocks.ts'], trackedFiles: [], full: false });

  assert.deepEqual(names(checks), ['web: typecheck', 'web: e2e typecheck', 'web: unit tests']);
  assert.equal(checks[1].command, 'npx tsc -p e2e');
});

test('--full runs every area and the whole daemon unit suite', () => {
  const checks = planChecks({ changedFiles: [], trackedFiles: [], full: true });

  assert.ok(names(checks).includes('daemon: unit tests'));
  for (const area of ['daemon', 'web', 'core', 'android', 'workflows', 'scripts', 'client', 'wrapper']) {
    assert.ok(checks.some((check) => check.name.startsWith(`${area}:`)), `no ${area} check`);
  }
});

test('a lockfile change is installed with the npm 10 CI uses', () => {
  const checks = planChecks({ changedFiles: ['turbollm/package-lock.json'], trackedFiles: [], full: false });

  assert.ok(checks.some((check) => check.command.includes('npm@10.9.9 ci --dry-run --ignore-scripts')));
});

test('an Android change checks the Gradle wrapper is executable before the Kotlin tests', () => {
  const checks = planChecks({ changedFiles: ['android/composeApp/src/Foo.kt'], trackedFiles: [], full: false });

  assert.deepEqual(names(checks), ['android: gradlew is executable', 'android: Kotlin unit tests']);
  assert.equal(checks[1].requires, 'java');
});

test('core checks need cargo, and the advisory check is not among them', () => {
  const checks = planChecks({ changedFiles: ['turbollm/core/src/lib.rs'], trackedFiles: [], full: false });

  assert.ok(checks.every((check) => check.requires === 'cargo' || check.requires === 'cargo-deny'));
  assert.ok(checks.some((check) => check.command === 'cargo deny check bans licenses sources'));
  assert.ok(!checks.some((check) => check.command.includes('advisories')));
});

test('no change plans no checks', () => {
  assert.deepEqual(planChecks({ changedFiles: [], trackedFiles: [], full: false }), []);
});
