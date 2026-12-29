#!/usr/bin/env node
// Runs the PR checks of ci.yml on this machine, for the parts of the repo this branch changed, so a break shows up
// before the push and not on CI. What it cannot run here (the macOS and Windows tether jobs, the Playwright specs,
// the emulator) stays on CI; everything else is the same command CI runs.
//
//   node scripts/check.mjs                 checks for what changed since origin/main (committed or not)
//   node scripts/check.mjs --full          every area, and the whole daemon unit suite
//   node scripts/check.mjs --list          prints the plan without running it
//   node scripts/check.mjs --base <ref>    diffs against <ref> instead of the merge base with origin/main
//   node scripts/check.mjs --install-hook  runs these checks before every `git push` (skip once: --no-verify)
//   node scripts/check.mjs --pre-push      what the hook runs: the pushed branch's commits only, refs read from stdin
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const HOOK_MARKER = '# turbollm: scripts/check.mjs pre-push hook';
const SLOW_DAEMON_TESTS = /^src\/(cli\.keeper|native\/gguf\.parity|media\/api\/test\/held-streams|media\/test\/gpu-reload-never-dropped|media\/test\/integrity\/msti-delete-vectors|media\/test\/store-register|media\/test\/characterisation\/msti-char-(delete|store))\.test\.ts$/;
const NULL_SHA = /^0+$/;
// The variables git sets for a hook that point every git command at the repository being pushed; a test that runs git
// in a temp folder must not inherit them.
const REPOSITORY_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY'];
const AREA_ORDER = ['daemon', 'web', 'core', 'android', 'workflows', 'scripts', 'client', 'wrapper'];

const AREA_PATHS = {
  daemon: (f) => f.startsWith('turbollm/src/') || f.startsWith('turbollm/patches/') || /^turbollm\/[^/]+$/.test(f),
  web: (f) => f.startsWith('turbollm/web/'),
  core: (f) => f.startsWith('turbollm/core/') && !f.startsWith('turbollm/core/scripts/'),
  android: (f) => f.startsWith('android/'),
  workflows: (f) =>
    f.startsWith('.github/workflows/') || f.startsWith('turbollm/ci-tests/') || f.startsWith('turbollm/core/scripts/'),
  scripts: (f) =>
    f.startsWith('scripts/') || f.startsWith('android/scripts/') || f.startsWith('android/engines/litert-lm-server/'),
  client: (f) => f.startsWith('clients/ts/'),
  wrapper: (f) => f.startsWith('wrapper/'),
};

const PRECONDITIONS = {
  cargo: { met: () => commandExists('cargo --version'), hint: 'install Rust (rustup) to run the core checks' },
  'cargo-deny': { met: () => commandExists('cargo deny --version'), hint: 'cargo install --locked cargo-deny' },
  java: { met: () => commandExists('java -version'), hint: 'install a JDK 17 (as CI) and put java on PATH' },
  'deps:turbollm': { met: () => hasDependencies('turbollm'), hint: 'run npm ci in turbollm/' },
  'deps:web': { met: () => hasDependencies('turbollm/web'), hint: 'run npm ci in turbollm/web/' },
  'deps:client': { met: () => hasDependencies('clients/ts'), hint: 'run npm ci in clients/ts/' },
};

/** The areas of the repo a list of changed paths touches. Markdown touches none. */
export function changedAreas(changedFiles) {
  const areas = new Set();
  for (const file of changedFiles.map(toPosix).filter((f) => !f.endsWith('.md'))) {
    for (const area of AREA_ORDER) if (AREA_PATHS[area](file)) areas.add(area);
  }
  return areas;
}

/** The checks to run, in area order: each has a name, a cwd and a shell command (or a run function). */
export function planChecks({ changedFiles, trackedFiles, full, base = 'origin/main' }) {
  const areas = full ? new Set(AREA_ORDER) : changedAreas(changedFiles);
  const context = { changedFiles: changedFiles.map(toPosix), trackedFiles: trackedFiles.map(toPosix), full, base };
  return AREA_ORDER.filter((area) => areas.has(area)).flatMap((area) => CHECKS_BY_AREA[area](context));
}

/** The environment a check runs in: this one, minus the variables that point git at the repository being pushed. */
export function childEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !REPOSITORY_VARIABLES.includes(name)));
}

/**
 * Whether a pre-push hook should check this push, from the `<local ref> <local sha> <remote ref> <remote sha>` lines git
 * writes on its stdin. Only a branch push of the checked-out commit is checked: the checks run on the working tree, so
 * a push of another branch cannot be, and a delete or a tag (release.mjs pushes both) has nothing new to check.
 */
export function pushToCheck(stdin, headSha) {
  const branchPushes = stdin
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .filter(([localRef, localSha]) => localRef?.startsWith('refs/heads/') && localSha && !NULL_SHA.test(localSha));
  const other = branchPushes.find(([, localSha]) => localSha !== headSha);
  if (other) return { check: false, reason: `${other[0]} is not checked out here; run node scripts/check.mjs on it` };
  if (branchPushes.length === 0) return { check: false, reason: 'no branch commits in this push' };
  return { check: true, reason: '' };
}

/** The daemon test files (relative to turbollm/) a change can break: the ones beside a changed source file, and itself. */
export function affectedDaemonTests(changedFiles, trackedFiles) {
  const tests = changedFiles.flatMap((file) => {
    if (!file.startsWith('turbollm/src/') || !file.endsWith('.ts')) return [];
    if (file.endsWith('.test.ts')) return trackedFiles.includes(file) ? [file] : [];
    const stem = file.slice(0, -'.ts'.length);
    return trackedFiles.filter((t) => t.endsWith('.test.ts') && (t === `${stem}.test.ts` || t.startsWith(`${stem}.`)));
  });
  return [...new Set(tests)].map((file) => file.slice('turbollm/'.length));
}

const CHECKS_BY_AREA = {
  daemon: ({ changedFiles, trackedFiles, full }) => {
    const unit = full
      ? [check('daemon: unit tests', 'turbollm', 'npm test', 'deps:turbollm')]
      : affectedUnitTestCheck(affectedDaemonTests(changedFiles, trackedFiles));
    const lockfile = changedFiles.includes('turbollm/package-lock.json')
      ? [check('daemon: lockfile installs with CI npm 10', 'turbollm', 'npx -y npm@10.9.9 ci --dry-run --ignore-scripts')]
      : [];
    return [
      ...lockfile,
      check('daemon: typecheck', 'turbollm', 'npm run typecheck', 'deps:turbollm'),
      check('daemon: lint', 'turbollm', 'npm run lint', 'deps:turbollm'),
      ...unit,
    ];
  },
  web: ({ full, base }) => [
    check('web: typecheck', 'turbollm/web', 'npx tsc', 'deps:web'),
    check('web: e2e typecheck', 'turbollm/web', 'npx tsc -p e2e', 'deps:web'),
    check('web: unit tests', 'turbollm/web', full ? 'npx vitest run' : `npx vitest run --changed ${base}`, 'deps:web'),
  ],
  core: () => [
    check('core: format', 'turbollm/core', 'cargo fmt --all --check', 'cargo'),
    check('core: clippy', 'turbollm/core', 'cargo clippy --workspace --all-targets -- -D warnings', 'cargo'),
    check('core: licenses, sources and bans', 'turbollm/core', 'cargo deny check bans licenses sources', 'cargo-deny'),
  ],
  android: () => [
    { name: 'android: gradlew is executable', cwd: '.', run: () => assertExecutableInGit('android/gradlew') },
    check(
      'android: Kotlin unit tests',
      'android',
      `${process.platform === 'win32' ? 'gradlew.bat' : './gradlew'} :turbollm-sdk:testDebugUnitTest :composeApp:testDebugUnitTest`,
      'java',
    ),
  ],
  workflows: () => [
    check(
      'workflows: workflow-shape and core script tests',
      'turbollm',
      'npx tsx --test --test-timeout=60000 "ci-tests/*.test.ts" "core/scripts/*.test.ts"',
      'deps:turbollm',
    ),
  ],
  scripts: () => [
    check(
      'scripts: release, CI and Android script tests',
      '.',
      'node --test "scripts/*.test.mjs" "scripts/ci/*.test.mjs" "android/scripts/*.test.mjs" "android/engines/litert-lm-server/*.test.mjs"',
    ),
  ],
  client: () => [
    check('client: typecheck', 'clients/ts', 'npm run typecheck', 'deps:client'),
    check('client: unit tests', 'clients/ts', 'npm test', 'deps:client'),
  ],
  wrapper: () => [check('wrapper: unit tests', 'wrapper', 'npm test')],
};

function affectedUnitTestCheck(testFiles) {
  if (testFiles.length === 0) return [];
  const timeout = testFiles.some((file) => SLOW_DAEMON_TESTS.test(file)) ? 600000 : 60000;
  const command = `npx tsx --test --test-timeout=${timeout} ${testFiles.join(' ')}`;
  return [check('daemon: affected unit tests', 'turbollm', command, 'deps:turbollm')];
}

function check(name, cwd, command, requires) {
  return requires ? { name, cwd, command, requires } : { name, cwd, command };
}

function toPosix(path) {
  return path.replaceAll('\\', '/');
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      base: { type: 'string' },
      full: { type: 'boolean', default: false },
      list: { type: 'boolean', default: false },
      'install-hook': { type: 'boolean', default: false },
      'pre-push': { type: 'boolean', default: false },
    },
  });
  if (values['install-hook']) return installPrePushHook();
  const prePush = values['pre-push'];
  if (prePush && !pushIsCheckable()) return;
  const base = values.base ?? mergeBaseWithMain();
  const changedFiles = prePush ? committedSince(base) : changedSince(base);
  const checks = planChecks({ changedFiles, trackedFiles: daemonFiles(), full: values.full, base });
  if (checks.length === 0) return console.log(`check: nothing to check since ${base}`);
  if (values.list) return checks.forEach((c) => console.log(`${c.name}\n    (${c.cwd}) ${c.command ?? 'built in'}`));
  const results = checks.map(runCheck);
  printSummary(results);
  process.exitCode = results.some((r) => r.outcome === 'failed') ? 1 : 0;
}

function runCheck(planned) {
  console.log(`\n▶ ${planned.name}`);
  const precondition = planned.requires && PRECONDITIONS[planned.requires];
  if (precondition && !precondition.met()) {
    console.log(`  skipped: ${precondition.hint}`);
    return { name: planned.name, outcome: 'skipped', seconds: 0, hint: precondition.hint };
  }
  const started = Date.now();
  const passed = planned.run ? runBuiltIn(planned.run) : runShell(planned.command, join(REPO, planned.cwd));
  return { name: planned.name, outcome: passed ? 'passed' : 'failed', seconds: (Date.now() - started) / 1000 };
}

function runBuiltIn(run) {
  try {
    run();
    return true;
  } catch (error) {
    console.error(`  ${error.message}`);
    return false;
  }
}

function runShell(command, cwd) {
  console.log(`  (${cwd}) ${command}`);
  return spawnSync(command, { cwd, shell: true, stdio: 'inherit', env: childEnv(process.env) }).status === 0;
}

function pushIsCheckable() {
  const decision = pushToCheck(readFileSync(0, 'utf8'), git(['rev-parse', 'HEAD']));
  if (!decision.check) console.log(`check: not checking this push (${decision.reason})`);
  return decision.check;
}

function printSummary(results) {
  const mark = { passed: '✔', failed: '✖', skipped: '–' };
  console.log('\ncheck summary');
  for (const r of results) {
    const detail = r.outcome === 'skipped' ? `skipped (${r.hint})` : `${r.outcome} in ${r.seconds.toFixed(0)} s`;
    console.log(`  ${mark[r.outcome]} ${r.name}: ${detail}`);
  }
  const failed = results.filter((r) => r.outcome === 'failed').length;
  console.log(failed ? `\n${failed} check(s) failed: CI would fail the same way.` : '\nAll checks that ran passed.');
}

function assertExecutableInGit(path) {
  const mode = git(['ls-files', '-s', path]).split(' ')[0];
  if (mode !== '100755') {
    throw new Error(`${path} is mode ${mode || 'untracked'} in git; CI cannot run it. Fix: git update-index --chmod=+x ${path}`);
  }
}

function mergeBaseWithMain() {
  for (const ref of ['origin/main', 'main']) {
    const result = spawnSync('git', ['merge-base', 'HEAD', ref], { cwd: REPO, encoding: 'utf8' });
    if (result.status === 0) return result.stdout.trim();
  }
  throw new Error('no origin/main or main to diff against: pass --base <ref>');
}

function committedSince(base) {
  return git(['diff', '--name-only', base, 'HEAD']).split('\n').filter(Boolean);
}

function changedSince(base) {
  const committedAndUnstaged = git(['diff', '--name-only', base]);
  const untracked = git(['ls-files', '--others', '--exclude-standard']);
  return `${committedAndUnstaged}\n${untracked}`.split('\n').filter(Boolean);
}

function daemonFiles() {
  return `${git(['ls-files', 'turbollm/src'])}\n${git(['ls-files', '--others', '--exclude-standard', 'turbollm/src'])}`
    .split('\n')
    .filter(Boolean);
}

function git(args) {
  const result = spawnSync('git', args, { cwd: REPO, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

function commandExists(command) {
  return spawnSync(command, { shell: true, stdio: 'ignore' }).status === 0;
}

function hasDependencies(dir) {
  return existsSync(join(REPO, dir, 'node_modules'));
}

// The hooks folder is shared by every worktree, and a branch from before this script has no scripts/check.mjs: the hook
// then lets the push through instead of failing it.
function installPrePushHook() {
  const hook = resolve(REPO, git(['rev-parse', '--git-path', 'hooks/pre-push']));
  if (existsSync(hook) && !readFileSync(hook, 'utf8').includes(HOOK_MARKER)) {
    throw new Error(`${hook} already exists and is not this hook; add \`node scripts/check.mjs\` to it by hand`);
  }
  const script = `#!/bin/sh\n${HOOK_MARKER}\n# Skip once with: git push --no-verify\n[ -f scripts/check.mjs ] || exit 0\nunset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR GIT_OBJECT_DIRECTORY\nexec node scripts/check.mjs --pre-push\n`;
  writeFileSync(hook, script);
  chmodSync(hook, 0o755);
  console.log(`check: pre-push hook installed at ${hook}`);
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
