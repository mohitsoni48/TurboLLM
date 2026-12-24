#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// TurboLLM release driver — a phase state machine for the runbook in
// docs/RELEASE.md (docs/ is local-only; this script is the public half).
//
//   node scripts/release.mjs <phase> [--version X.Y.Z] [--approved] [--dry-run]
//
// Phases (in order):
//   preflight  → review → prepare → verify → merge → publish → announce → docs-drain
//   report     → prints the whole checklist, exits non-zero if a mandatory phase
//                never completed.
//
// Why this exists: the runbook is long prose executed from memory, so steps got
// skipped silently. Here, ordering is ENFORCED — a phase refuses to run until
// its predecessors are recorded `ok` in `.omc/release/<version>.json` — and the
// final `report` turns a skipped step into a non-zero exit instead of an
// omission nobody notices.
//
// Human gates stay human: anything irreversible (merge, npm publish, the Discord
// post) refuses to run without an explicit `--approved` flag. The script never
// infers approval.
//
// Secrets: none live here. The npm token is read from $TURBOLLM_NPM_TOKEN or
// ~/.turbollm-release/npm-token at publish time (see `resolveNpmToken`).
//
// Node ≥ 22, zero dependencies, cross-platform (Windows/macOS/Linux).
// ─────────────────────────────────────────────────────────────────────────────

import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

const WIN = process.platform === 'win32';
// On Windows npm is a .cmd shim, and Node ≥ 20 refuses to spawn those without a
// shell, so npm (and only npm) goes through one — with every argument quoted.
const NPM = WIN ? 'npm.cmd' : 'npm';
const PKG = 'turbollm';

// Desktop installers CI (.github/workflows/desktop-release.yml) uploads onto
// every published release. `publish` fails if the set comes back incomplete.
const DESKTOP_ASSETS = [
  'TurboLLM-Setup-x64.exe',
  'TurboLLM-x86_64.AppImage',
  'TurboLLM-arm64.dmg',
];

// ── phase table ──────────────────────────────────────────────────────────────
// `requires` is what must be `ok` before this phase may run (ordering guard).
// `mandatory` is what `report` demands before it will exit 0.
const PHASES = [
  { name: 'preflight', requires: [], mandatory: true, approval: false },
  { name: 'review', requires: ['preflight'], mandatory: true, approval: false },
  { name: 'prepare', requires: ['preflight', 'review'], mandatory: true, approval: false },
  { name: 'verify', requires: ['prepare'], mandatory: true, approval: false },
  { name: 'merge', requires: ['verify'], mandatory: true, approval: true },
  { name: 'publish', requires: ['merge'], mandatory: true, approval: true },
  { name: 'announce', requires: ['publish'], mandatory: false, approval: true },
  // Runs once CI is green (requires only `verify`, not `merge`/`publish` — a
  // different flow from the npm/desktop cycle by explicit founder direction,
  // ADR-411: local build, no Opus review gate, no `gh pr checks` of its own).
  // Optional: not every checkout has the private TurboLLM Android/ repo.
  { name: 'android', requires: ['verify'], mandatory: false, approval: true },
  { name: 'docs-drain', requires: ['publish'], mandatory: true, approval: false },
];
const PHASE_NAMES = PHASES.map((p) => p.name);

// ── tiny output helpers ──────────────────────────────────────────────────────
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (color ? `\u001b[${code}m${s}\u001b[0m` : s);
const bold = (s) => c('1', s);
const dim = (s) => c('2', s);
const green = (s) => c('32', s);
const red = (s) => c('31', s);
const yellow = (s) => c('33', s);

const log = (...a) => console.log(...a);
const step = (s) => log(`${dim('·')} ${s}`);
const okLine = (s) => log(`${green('✔')} ${s}`);
const warnLine = (s) => log(`${yellow('!')} ${s}`);

class ReleaseError extends Error {}
const fail = (msg) => { throw new ReleaseError(msg); };

// ── process helpers ──────────────────────────────────────────────────────────
const shellQuote = (a) => (/[\s"&|<>^()%!]/.test(a) ? `"${String(a).replace(/"/g, '""')}"` : a);

function run(cmd, args, opts = {}) {
  const useShell = !!opts.shell;
  const res = spawnSync(cmd, useShell ? args.map(shellQuote) : args, {
    cwd: opts.cwd || REPO,
    encoding: 'utf8',
    env: opts.env || process.env,
    maxBuffer: 64 * 1024 * 1024,
    shell: useShell,
  });
  if (res.error) fail(`${cmd} could not be started: ${res.error.message}`);
  const stdout = (res.stdout || '').trim();
  const stderr = (res.stderr || '').trim();
  return { code: res.status ?? 1, stdout, stderr, out: [stdout, stderr].filter(Boolean).join('\n') };
}

function mustRun(cmd, args, opts = {}) {
  const r = run(cmd, args, opts);
  if (r.code !== 0) fail(`\`${cmd} ${args.join(' ')}\` failed (exit ${r.code})\n${r.out}`);
  return r;
}

const runNpm = (args, opts = {}) => run(NPM, args, { ...opts, shell: WIN });

const git = (...args) => run('git', args);
const mustGit = (...args) => mustRun('git', args);
const cargo = (args, cwd) => run('cargo', args, { cwd });
const gh = (...args) => run('gh', args);
const mustGh = (...args) => mustRun('gh', args);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── semver ───────────────────────────────────────────────────────────────────
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
function parseSemver(v) {
  const m = SEMVER.exec(String(v).trim().replace(/^v/, ''));
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3] };
}
function cmpSemver(a, b) {
  const x = parseSemver(a); const y = parseSemver(b);
  if (!x || !y) return NaN;
  return (x.major - y.major) || (x.minor - y.minor) || (x.patch - y.patch);
}

// ── run state ────────────────────────────────────────────────────────────────
// `.omc/` is gitignored wholesale, so run state never reaches a commit.
const stateDir = () => join(REPO, '.omc', 'release');
const statePath = (version) => join(stateDir(), `${version}.json`);

function loadState(version) {
  const p = statePath(version);
  if (!existsSync(p)) {
    return { version, createdAt: new Date().toISOString(), updatedAt: null, notes: {}, phases: {} };
  }
  try {
    const s = JSON.parse(readFileSync(p, 'utf8'));
    s.phases ||= {};
    s.notes ||= {};
    return s;
  } catch (e) {
    fail(`run state at ${p} is not readable JSON (${e.message}). Fix or delete it.`);
  }
}

function saveState(state) {
  mkdirSync(stateDir(), { recursive: true });
  state.updatedAt = new Date().toISOString();
  writeFileSync(statePath(state.version), `${JSON.stringify(state, null, 2)}\n`);
}

function recordPhase(state, name, status, extra = {}) {
  const prev = state.phases[name] || {};
  state.phases[name] = {
    status,
    startedAt: prev.startedAt || new Date().toISOString(),
    finishedAt: status === 'started' ? null : new Date().toISOString(),
    ...extra,
  };
  saveState(state);
}

// Keep the last ~40 lines of a phase's output for the receipt.
const tailOf = (s, lines = 40) => String(s || '').split(/\r?\n/).slice(-lines).join('\n');

// A `--dry-run` is recorded like any other phase, so without this a preview
// satisfies the ordering guard and short-circuits the real run — which is how an
// `announce` preview once ended a release having posted nothing.
// GitHub's closing keywords (ADR-416). A commit already on main whose message merely quotes the syntax cannot be
// reworded, so one that was checked and found harmless is acknowledged here by its FULL sha: a different commit with
// the same words still blocks. b387a903 quotes `closes #12` while describing this very scan; #12 is a PR, so it closed
// nothing.
export const MAGIC_CLOSE = /\b(closes|fixes|resolves)\s+#\d+/i;
// 1d6aabfe (#76) and 41800bc9 (#302) wrote a closing keyword in a PR body that merged to main; both issues were already
// closed at merge, so there is nothing left to protect (acknowledged 2026-11-15). 18ad8202 (#335, Keenable) and 736c6c2c
// (#330, build -j) are contributor commits already on main whose issues were already closed (acknowledged 2026-11-29).
export const MAGIC_CLOSE_ACKNOWLEDGED = new Set([
  'b387a90331e094858dcbaafd06faa0fdf15c0e7a',
  '1d6aabfe03e7c7ba9e7f8ea425a560a7ec3bc03f',
  '41800bc90296bffb53f81ce14248551b88e9a993',
  '18ad8202582d248cd1a6f8ab3887580aa4680072',
  '736c6c2c89c860ebbcf89b8dd6e5af0e1ee0fb2e',
]);

/** The short shas of commits in `log` (entries of `%H\x1f%B\x1e`) whose message has a closing keyword, minus the
 *  acknowledged ones. */
export function magicCloseCommits(log, acknowledged = MAGIC_CLOSE_ACKNOWLEDGED) {
  const flagged = [];
  for (const entry of log.split('\x1e')) {
    const [sha, message] = entry.trim().split('\x1f');
    if (sha && message && !acknowledged.has(sha) && MAGIC_CLOSE.test(message)) flagged.push(sha.slice(0, 8));
  }
  return flagged;
}

export const isRealOk = (rec) => rec?.status === 'ok' && !rec.dryRun;
export const alreadyRecordedOk = (rec, flags = {}) => isRealOk(rec) && !flags.resume;

export function assertOrder(state, phase) {
  const def = PHASES.find((p) => p.name === phase);
  const missing = def.requires.filter((r) => !isRealOk(state.phases[r]));
  if (missing.length) {
    const describe = (m) => `\`${m}\`${state.phases[m]?.dryRun ? ' (recorded as a --dry-run only)' : ''}`;
    fail(
      `phase \`${phase}\` cannot run: ${missing.map(describe).join(', ')} `
      + `${missing.length > 1 ? 'are' : 'is'} not recorded ok in ${statePath(state.version)}.\n`
      + `Run the missing phase(s) first, or \`node scripts/release.mjs report --version ${state.version}\` to see where the run stands.`,
    );
  }
}

function requireApproval(flags, what) {
  if (!flags.approved) {
    fail(
      `${what} requires an explicit human gate: re-run with --approved.\n`
      + 'Approval is never inferred from context — a person passes this flag.',
    );
  }
}

// ── repo facts ───────────────────────────────────────────────────────────────
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const daemonPkgPath = () => join(REPO, 'turbollm', 'package.json');
const wrapperPkgPath = () => join(REPO, 'wrapper', 'package.json');

function npmLatest() {
  const r = runNpm(['view', PKG, 'version']);
  if (r.code !== 0) fail(`\`npm view ${PKG} version\` failed — npm is the source of truth for the base version, so this is blocking.\n${r.out}`);
  const v = r.stdout.split(/\r?\n/).pop().trim();
  if (!parseSemver(v)) fail(`\`npm view ${PKG} version\` returned something that is not a semver: ${JSON.stringify(v)}`);
  return v;
}

// PG-04: android-engine-* prerelease tags live in this repo too; only vX.Y.Z counts as a release.
export const describeArgs = () => ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*'];

function lastTag() {
  const r = git(...describeArgs());
  return r.code === 0 ? r.stdout : null;
}

function currentBranch() {
  return mustGit('rev-parse', '--abbrev-ref', 'HEAD').stdout;
}

// Extract one `## [X.Y.Z]` section out of turbollm/CHANGELOG.md.
function changelogSection(version) {
  const p = join(REPO, 'turbollm', 'CHANGELOG.md');
  if (!existsSync(p)) fail('turbollm/CHANGELOG.md is missing.');
  const text = readFileSync(p, 'utf8');
  const lines = text.split(/\r?\n/);
  const head = new RegExp(`^##\\s*\\[${version.replace(/\./g, '\\.')}\\]`);
  const start = lines.findIndex((l) => head.test(l));
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) { end = i; break; }
  }
  const body = lines.slice(start + 1, end).join('\n').trim();
  const discordIdx = body.search(/^###\s+Discord\s*$/m);
  const discord = discordIdx === -1 ? null : body.slice(discordIdx).replace(/^###\s+Discord\s*$/m, '').trim();
  const notes = discordIdx === -1 ? body : body.slice(0, discordIdx).trim();
  return { body, notes, discord };
}

// ── phase: preflight ─────────────────────────────────────────────────────────
// Separately deployed apps that no release phase reads, builds, gates on or
// ships (the npm package is `bin` + `dist`; CI builds from committed content).
// Someone else's half-finished edit there must not stop a release — the same
// hazard `prepare` handles by staging only its own files. Anything else stays
// blocking, so an unknown directory fails closed.
export const INDEPENDENT_PATHS = ['signup-worker/'];

// `run()` trims stdout, which eats the leading space of the FIRST porcelain
// line (" M x" → "M x"), so the status column is matched loosely rather than
// sliced at a fixed offset. A rename lists two paths; both must be independent.
// A gate fails closed: a line this cannot parse blocks, it is never skipped.
export function splitPreflightDirty(porcelain, independent = INDEPENDENT_PATHS) {
  const blocking = [];
  const tolerated = [];
  for (const raw of String(porcelain).split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line) continue;
    const m = /^[ MTADRCU?!]{1,2}\s+(.+)$/.exec(line);
    if (!m) {
      blocking.push(line);
      continue;
    }
    const entry = m[1];
    const paths = entry.split(' -> ').map((p) => p.replace(/^"|"$/g, ''));
    const allIndependent = paths.every((p) => independent.some((d) => p.startsWith(d)));
    (allIndependent ? tolerated : blocking).push(entry);
  }
  return { blocking, tolerated };
}

async function phasePreflight(state, flags) {
  const version = state.version;
  const problems = [];
  const out = [];
  const note = (s) => { out.push(s); step(s); };

  // 1. clean tree (except other people's edits to independently deployed apps)
  const dirty = mustGit('status', '--porcelain').stdout;
  const { blocking, tolerated } = splitPreflightDirty(dirty);
  if (blocking.length) problems.push(`working tree is not clean:\n${blocking.join('\n')}`);
  else note('working tree clean');
  if (tolerated.length) {
    warnLine(`not this release's, left alone: ${tolerated.join(', ')}`);
    out.push(`WARN left alone: ${tolerated.join(', ')}`);
  }

  // 2. on the release branch
  const branch = currentBranch();
  const expected = `release/v${version}`;
  if (branch !== expected) problems.push(`on branch \`${branch}\`, expected \`${expected}\` (RELEASE.md step 1 — the branch name carries the version)`);
  else note(`on ${expected}`);

  // 3. npm vs tag agreement; npm wins on a mismatch
  const npmV = npmLatest();
  const tag = lastTag();
  note(`npm latest: ${npmV}${tag ? `, last git tag: ${tag}` : ', no git tag found'}`);
  if (tag && tag.replace(/^v/, '') !== npmV) {
    warnLine(`tag/npm mismatch: tag ${tag} vs npm ${npmV} — npm is authoritative, the base version is ${npmV}`);
    out.push(`WARN tag/npm mismatch (tag ${tag}, npm ${npmV}); using npm`);
  }
  if (!(cmpSemver(version, npmV) > 0)) {
    problems.push(`--version ${version} is not ahead of the published ${npmV}`);
  }
  state.notes.baseVersion = npmV;

  // 4. telemetry schema-hash gate — run the SAME script CI runs, never a
  //    re-implementation of its hashing rules (it hashes the whole telemetry/
  //    tree, not just schema.ts). ADR-331: a client-first schema/Worker
  //    mismatch silently drops events at the edge with no error anywhere a
  //    human would see it — it once cost 2 days of `first_chat` data. So this
  //    is not just checked, it is FIXED here: on drift, with --approved, the
  //    script redeploys the Worker itself (same as `cd telemetry-worker &&
  //    npm run deploy` — deploys, records the hash, fires the canary that
  //    proves the live pipe accepts every real event name) rather than just
  //    telling a human to go run that command by hand. Without --approved it
  //    still only reports — a Worker deploy is production infra, so the same
  //    approval bar as merge/publish/announce applies — and a --dry-run only
  //    says it would deploy, like every other gated side effect. The deploy
  //    itself waits for every other check below: run here, it shipped
  //    whatever the tree held (uncommitted Worker code included) from
  //    whatever branch was checked out, and preflight then failed on the very
  //    problems that should have stopped it.
  const hashScript = join(REPO, 'telemetry-worker', 'scripts', 'schema-hash.mjs');
  let redeployWorker = false;
  if (existsSync(hashScript)) {
    const h = run(process.execPath, [hashScript, 'check']);
    if (h.code !== 0) {
      if (flags.approved) {
        redeployWorker = true;
        note('telemetry schema drifted from the deployed Worker — it is redeployed once every other check passes (--approved)');
      } else {
        problems.push(
          'telemetry schema-hash gate is RED — the telemetry sources changed since the Worker was deployed.\n'
          + `  ${tailOf(h.out, 4).replace(/\n/g, '\n  ')}\n`
          + '  Re-run `preflight --approved` to have the script redeploy the Worker itself (this is a production infra change, so it needs the same approval as merge/publish), or run `cd telemetry-worker && npm run deploy` by hand.\n'
          + '  Client-first ordering silently drops events at the edge — this must be green BEFORE the release PR merges.',
        );
      }
    } else note('telemetry schema hash matches the deployed Worker');
  } else {
    warnLine(`${hashScript} not found — skipping the telemetry gate`);
  }

  // 5. no GitHub magic-close syntax anywhere (ADR-416)
  const range = tag ? `${tag}..HEAD` : 'HEAD';
  const flagged = magicCloseCommits(git('log', '--format=%H%x1f%B%x1e', range).stdout);
  if (flagged.length > 0) {
    problems.push(`a commit message in ${range} (${flagged.join(', ')}) contains \`Closes/Fixes/Resolves #NNN\` — GitHub executes that on merge and silently closes the reporter's issue. Reword it (\`(#NNN)\`, \`addresses #NNN\`).`);
  } else note(`no magic-close syntax in commit messages (${range})`);

  const pr = findPr(state, flags, { optional: true });
  if (pr) {
    const body = gh('pr', 'view', String(pr), '--json', 'body', '-q', '.body').stdout;
    if (MAGIC_CLOSE.test(body)) {
      problems.push(`PR #${pr}'s body contains \`Closes/Fixes/Resolves #NNN\` — edit it out before merging (\`gh pr edit ${pr} --body ...\`).`);
    } else note(`PR #${pr} body is free of magic-close syntax`);
  } else {
    warnLine('no PR resolved yet — re-run preflight after `gh pr create`, or pass --pr <N>, to get the PR body checked');
    out.push('WARN PR body not checked (no PR resolved)');
  }

  if (problems.length) {
    fail(
      `preflight found ${problems.length} blocking problem(s):\n\n- ${problems.join('\n\n- ')}`
      + (redeployWorker ? '\n\nThe telemetry Worker was not redeployed: fix the above, then re-run `preflight --approved`.' : ''),
    );
  }
  if (redeployWorker && flags['dry-run']) {
    note('[dry-run] telemetry schema drifted from the deployed Worker — would redeploy it now (`cd telemetry-worker && npm run deploy`) and re-check the hash');
  } else if (redeployWorker) {
    step('telemetry schema drifted from the deployed Worker — redeploying now (--approved)...');
    const deploy = runNpm(['run', 'deploy'], { cwd: join(REPO, 'telemetry-worker') });
    if (deploy.code !== 0) fail(`telemetry Worker deploy failed:\n${tailOf(deploy.out, 40)}`);
    note(tailOf(deploy.out, 12));
    if (run(process.execPath, [hashScript, 'check']).code !== 0) {
      fail('telemetry Worker deploy ran but the schema hash still does not match — inspect `telemetry-worker/scripts/schema-hash.mjs check` output above by hand before continuing.');
    }
    note('telemetry Worker redeployed — schema hash now matches (commit the updated deployed.schema.sha256 in this PR)');
  }
  return out.join('\n');
}

// ── phase: review (recorded, not performed — the reviewer is an Opus agent) ───
async function phaseReview(state, flags) {
  if (!flags.verdict) {
    fail(
      'the Opus code-review gate is recorded here, not performed here.\n'
      + 'Run the review (RELEASE.md step 2), then record its outcome:\n'
      + `  node scripts/release.mjs review --version ${state.version} --verdict "<what the reviewer found / that it is clear to proceed>"`,
    );
  }
  state.notes.reviewVerdict = flags.verdict;
  saveState(state);
  return `review verdict recorded:\n${flags.verdict}`;
}

// ── phase: prepare ───────────────────────────────────────────────────────────
// Everything a release run writes (here, or in preflight's telemetry redeploy)
// or gates on. turbollm/src/webdist is deliberately absent: it is gitignored —
// it reaches npm through package.json `files`, and naming it here would make
// `git add` fatal.
export const PREPARE_PATHS = [
  'README.md',
  'telemetry-worker/deployed.schema.sha256',
  'turbollm/CHANGELOG.md',
  'turbollm/README.md',
  'turbollm/core/Cargo.lock',
  'turbollm/core/Cargo.toml',
  'turbollm/package-lock.json',
  'turbollm/package.json',
  'turbollm/web/src/lib/personas.ts',
  'wrapper/package-lock.json',
  'wrapper/package.json',
];

// Both halves come from git's own pathspec matching, so what is reported is
// exactly what `git add -- <release>` stages.
export function splitDirtyPaths(gitRun = git, paths = PREPARE_PATHS) {
  const listed = (scope) => {
    const lines = (r, what) => {
      if (r.code !== 0) fail(`\`git ${what}\` failed while working out what to stage:\n${r.out}`);
      return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    };
    return new Set([
      ...lines(gitRun('diff', '--name-only', 'HEAD', ...scope), 'diff --name-only HEAD'),
      ...lines(gitRun('ls-files', '--others', '--exclude-standard', ...scope), 'ls-files --others'),
    ]);
  };
  const release = listed(['--', ...paths]);
  const all = listed([]);
  return {
    release: [...release].sort(),
    unrelated: [...all].filter((p) => !release.has(p)).sort(),
  };
}

// `-u` (tracked files only) rather than a plain add: wrapper/ is gitignored yet its package.json is
// tracked, and `git add -- wrapper/package.json` exits 1 for a path inside an ignored directory even
// then. Every release-owned file is edited in place, never created, so tracked-only is all it needs.
export function stageReleasePaths(paths, gitRun = git) {
  const r = gitRun('add', '-u', '--', ...paths);
  if (r.code !== 0) fail(`\`git add\` failed while staging the release files:\n${r.out}`);
}

// The Rust core (turbollm/core) carries the release version too (ADR-374): every core binary embeds its
// workspace version, and CI's `cargo xtask check-version` fails when it differs from turbollm/package.json.
export const CORE_VERSION_PATHS = ['turbollm/core/Cargo.toml', 'turbollm/core/Cargo.lock'];

// Returns the files the sync changes (a dry run: would change). sync-version reads turbollm/package.json,
// so it runs after that file has the new version; a dry run never wrote it and so never runs cargo.
// `cargo update --workspace --offline` moves only the workspace's own entries in Cargo.lock.
export function syncCoreVersion(version, { dryRun = false, repo = REPO, cargoRun = cargo } = {}) {
  const coreDir = join(repo, 'turbollm', 'core');
  const manifest = join(coreDir, 'Cargo.toml');
  if (!existsSync(manifest) || coreWorkspaceVersion(readFileSync(manifest, 'utf8')) === version) return [];
  if (dryRun) return CORE_VERSION_PATHS;
  for (const args of [['xtask', 'sync-version'], ['update', '--workspace', '--offline']]) {
    const r = cargoRun(args, coreDir);
    if (r.code !== 0) fail(`\`cargo ${args.join(' ')}\` failed in turbollm/core (exit ${r.code})\n${r.out}`);
  }
  return CORE_VERSION_PATHS;
}

function coreWorkspaceVersion(manifestText) {
  const section = manifestText.split(/^\[workspace\.package\]\s*$/m)[1]?.split(/^\[/m)[0] ?? '';
  return section.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
}

async function phasePrepare(state, flags) {
  const version = state.version;
  const out = [];
  const note = (s) => { out.push(s); step(s); };

  const base = state.notes.baseVersion || npmLatest();
  note(`base version from npm: ${base} → releasing ${version}`);

  // A --dry-run writes none of the files below: it used to set the version and regenerate the
  // README mirror in place, so the preview left the tree holding the release's own edits,
  // uncommitted. It notes each change instead and adds it to the list a real run would commit.
  const dryRun = !!flags['dry-run'];
  const wouldChange = [];

  // package.json (+ wrapper in lockstep: the desktop app compares its OWN version
  // against the published release, so a drifted wrapper believes it is ahead)
  for (const p of [daemonPkgPath(), wrapperPkgPath()]) {
    if (!existsSync(p)) { warnLine(`${p} not present — skipping`); continue; }
    const raw = readFileSync(p, 'utf8');
    const next = raw.replace(/("version"\s*:\s*")[^"]+(")/, `$1${version}$2`);
    if (next === raw && !new RegExp(`"version"\\s*:\\s*"${version.replace(/\./g, '\\.')}"`).test(raw)) {
      fail(`could not rewrite the "version" field in ${p}`);
    }
    if (next !== raw && dryRun) {
      wouldChange.push(relative(REPO, p).replace(/\\/g, '/'));
      note(`[dry-run] would set ${p.replace(REPO, '.')} → ${version}`);
      continue;
    }
    if (next !== raw) writeFileSync(p, next);
    note(`${p.replace(REPO, '.')} → ${version}`);
  }

  const coreChanges = syncCoreVersion(version, { dryRun });
  if (coreChanges.length && dryRun) {
    wouldChange.push(...coreChanges);
    note('[dry-run] would run `cargo xtask sync-version` in turbollm/core');
  } else if (coreChanges.length) note(`turbollm/core Cargo workspace → ${version}`);

  // changelog gate — the AI writes it, the script refuses to continue without it
  const section = changelogSection(version);
  if (!section || !section.notes) {
    fail(
      `turbollm/CHANGELOG.md has no non-empty \`## [${version}]\` section.\n`
      + 'Move `## [Unreleased]` into a dated section first (RELEASE.md step 4d), leaving `_Nothing yet._` behind.',
    );
  }
  if (!section.discord) {
    fail(
      `the \`## [${version}]\` changelog section has no non-empty \`### Discord\` subsection.\n`
      + 'Step 10 posts that subsection verbatim; write 2–4 user-facing bullets before continuing.',
    );
  }
  note('changelog section + ### Discord subsection present');

  // README mirror (canonical is turbollm/README.md; root is a byte-identical copy)
  const canonical = join(REPO, 'turbollm', 'README.md');
  const mirror = join(REPO, 'README.md');
  if (existsSync(canonical)) {
    const a = readFileSync(canonical);
    if (!existsSync(mirror) || !readFileSync(mirror).equals(a)) {
      if (dryRun) {
        wouldChange.push('README.md');
        note('[dry-run] would regenerate the root README.md from turbollm/README.md');
      } else {
        writeFileSync(mirror, a);
        note('root README.md regenerated from turbollm/README.md');
      }
    } else note('root README.md already byte-identical');
    if (!dryRun && !readFileSync(mirror).equals(readFileSync(canonical))) fail('README mirror still differs after regeneration');
  }

  // web bundle — the persona KB and every UI change get baked into src/webdist here
  if (flags['dry-run']) {
    note('[dry-run] skipped `npm --prefix turbollm/web run build`');
  } else {
    step('building the web bundle (npm --prefix turbollm/web run build)…');
    const b = runNpm(['--prefix', 'turbollm/web', 'run', 'build']);
    if (b.code !== 0) fail(`web build failed:\n${tailOf(b.out, 60)}`);
    note('web bundle built');
  }

  // commit + push — only the release's own paths
  const dirty = splitDirtyPaths();
  const { unrelated } = dirty;
  const release = [...new Set([...dirty.release, ...wouldChange])].sort();
  if (unrelated.length) {
    warnLine(`left alone (not this release's to commit): ${unrelated.join(', ')}`);
    out.push(`WARN left alone: ${unrelated.join(', ')}`);
  }
  if (!release.length) {
    note('nothing release-related to commit — prepare is already applied (idempotent re-run)');
  } else if (flags['dry-run']) {
    note(`[dry-run] would commit + push:\n${release.join('\n')}`);
  } else {
    stageReleasePaths(release);
    // No Co-Authored-By / AI attribution, ever (CLAUDE.md hard rule 1).
    const subject = `chore(release): v${version}${flags.summary ? ` — ${flags.summary}` : ''}`;
    mustGit('commit', '-m', subject);
    note(`committed \`${subject}\` (${release.join(', ')})`);
  }
  // Every real run pushes, not only the one that just committed: when a push fails after the
  // commit, the re-run has nothing left to commit, and recording ok without pushing let `verify`
  // pass on a PR head without the release commit. Pushing an up-to-date branch is a no-op.
  if (!flags['dry-run']) {
    mustGit('push');
    note('pushed');
  }

  return out.join('\n');
}

// ── phase: verify (CI on the PR) ─────────────────────────────────────────────
const RUNNER_INFRA = /not acquired by Runner|runner of type|infrastructure fail/i;

function findPr(state, flags, { optional = false } = {}) {
  if (flags.pr) { state.notes.pr = Number(flags.pr); return Number(flags.pr); }
  if (state.notes.pr) return state.notes.pr;
  const r = gh('pr', 'view', '--json', 'number', '-q', '.number');
  if (r.code === 0 && /^\d+$/.test(r.stdout)) {
    state.notes.pr = Number(r.stdout);
    return state.notes.pr;
  }
  if (optional) return null;
  fail('could not resolve the release PR — pass --pr <N> (or run from the release branch after `gh pr create`).');
}

async function phaseVerify(state, flags) {
  const pr = findPr(state, flags);
  const out = [];
  step(`checking CI on PR #${pr}…`);

  // The verdict comes from the check list, never from gh's exit code: gh exits 0 when checks were only cancelled.
  let checks = gh('pr', 'checks', String(pr));
  out.push(tailOf(checks.out, 30));
  let verdict = readPrVerdict(pr);
  if (verdict.blockers.length > 0 && (RUNNER_INFRA.test(checks.out) || starvedOfMacRunner(verdict))) {
    warnLine('runner-acquisition/infra failure — re-running the failed jobs once (the documented one-shot retry)');
    const runIds = failedPrRunIds(pr);
    if (runIds.length > 0) {
      for (const runId of runIds) gh('run', 'rerun', String(runId), '--failed');
      for (const runId of runIds) await waitForRun(runId, 25 * 60_000);
      checks = gh('pr', 'checks', String(pr));
      verdict = readPrVerdict(pr);
      out.push('--- after one-shot rerun ---');
      out.push(tailOf(checks.out, 30));
    }
  }
  if (verdict.blockers.length > 0) {
    fail(
      `CI is not green on PR #${pr}. This is release-blocking — fix and push, then re-run \`verify\`.\n`
      + `Blocking: ${verdict.blockers.join(', ')}\n${tailOf(checks.out, 40)}`,
    );
  }
  if (verdict.ignored.length > 0) {
    warnLine(`Android checks not green, ignored for the release gate: ${verdict.ignored.join(', ')}`);
    out.push(`WARN Android checks not green (ignored for the release gate): ${verdict.ignored.join(', ')}`);
  }
  if (verdict.skipped.length > 0) {
    warnLine(`no macOS runner, skipped: ${verdict.skipped.join(', ')}`);
    out.push(`WARN no macOS runner, skipped: ${verdict.skipped.join(', ')}`);
  }
  okLine(`CI green on PR #${pr}`);
  saveState(state);
  return out.join('\n');
}

// Every required job is missing only because of the macOS ones that never ran: a rerun is the one thing that helps.
// ci.yml's required jobs need no macOS build, so there a starved one is skipped at once, without this rerun.
function starvedOfMacRunner({ blockers, unproven }) {
  return unproven.length > 0 && unproven.length === blockers.length;
}

export function readPrVerdict(pr, ghRun = gh) {
  const checks = parsedOr(ghRun('pr', 'checks', String(pr), '--json', 'name,bucket,link'), []);
  if (checks.length === 0) return { blockers: ['no readable PR checks'], skipped: [], unproven: [], ignored: [] };
  return prChecksVerdict(checks, (check) => jobOfCheck(check, ghRun));
}

function parsedOr(reply, fallback) {
  try {
    return JSON.parse(reply.stdout);
  } catch {
    return fallback;
  }
}

// A check whose job cannot be read counts as one that ran, so it still blocks.
function jobOfCheck(check, ghRun) {
  const unread = { name: check.name, status: 'unknown' };
  const jobId = /\/job\/(\d+)/.exec(check.link ?? '')?.[1];
  if (!jobId) return unread;
  const job = parsedOr(ghRun('api', `repos/{owner}/{repo}/actions/jobs/${jobId}`), unread);
  return isMacJobThatNeverRan(job) ? judgedByHistory(job, runHistory(job.run_id, ghRun)) : job;
}

// Every attempt of every job in the run, or undefined when GitHub cannot be asked. An HTTP error also prints JSON.
function runHistory(runId, ghRun) {
  const reply = ghRun(
    'api', '--paginate', '--slurp', `repos/{owner}/{repo}/actions/runs/${runId}/jobs?filter=all&per_page=100`,
  );
  const pages = reply.code === 0 ? parsedOr(reply, undefined) : undefined;
  const complete = Array.isArray(pages) && pages.every((page) => Array.isArray(page.jobs));
  return complete ? pages.flatMap((page) => page.jobs) : undefined;
}

// A rerun replaces a failed macOS job with a fresh one that looks starved, so earlier attempts have the last word,
// but only once the job would be skipped: until then the rerun may still get a runner and pass.
function judgedByHistory(job, history) {
  const attempts = history?.filter((attempt) => attempt.name === job.name) ?? [];
  if (attempts.length === 0) return { ...job, status: 'unknown' };
  const current = { ...job, created_at: job.created_at ?? attempts.at(-1).created_at };
  if (!isMacJobThatNeverRan(current)) return current;
  return attempts.find(ranAndFailed) ?? current;
}

function ranAndFailed(job) {
  const unsuccessful = job.status === 'completed' && !['success', 'skipped', 'neutral'].includes(job.conclusion);
  return unsuccessful && job.steps?.length > 0;
}

function failedPrRunIds(pr) {
  const headRef = gh('pr', 'view', String(pr), '--json', 'headRefName', '-q', '.headRefName').stdout;
  if (!headRef) return [];
  const r = gh('run', 'list', '--branch', headRef, '--limit', '20', '--json', 'databaseId,headSha,conclusion');
  try {
    return failedRunIdsAtHead(JSON.parse(r.stdout));
  } catch {
    return [];
  }
}

// `gh run list` is newest first. A release branch push starts two workflows (ci.yml and release-rehearsal.yml), so the
// one-shot infra rerun takes every failed run of the newest commit, not only the newest run.
export function failedRunIdsAtHead(runs) {
  const headSha = runs[0]?.headSha;
  return runs.filter((r) => r.headSha === headSha && r.conclusion === 'failure').map((r) => r.databaseId);
}

// The id of `workflowFile`'s run for exactly `sha`, polled until GitHub has created it (a push run
// appears a few seconds after the push), or null at the deadline. A gh that fails is not "no run
// yet": a gh too old for `run list --commit` ("unknown flag: --commit"), a lost login or a network
// error exits non-zero with nothing on stdout, and this loop used to poll that for the whole
// deadline (5 minutes after a merge) and then report the run as not found. It stops at once.
export async function waitForCommitRun(workflowFile, sha, timeoutMs, ghRun = gh, pollMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = ghRun(
      'run', 'list', '--workflow', workflowFile, '--commit', sha, '--limit', '1',
      '--json', 'databaseId', '-q', '.[0].databaseId',
    );
    if (/^\d+$/.test(r.stdout)) return Number(r.stdout);
    if (r.code !== 0) {
      fail(
        `\`gh run list --workflow ${workflowFile} --commit ${sha}\` failed (exit ${r.code}), so its run cannot be checked.\n`
        + (/unknown flag:? --commit/i.test(r.out)
          ? 'This gh has no `run list --commit`: update gh, then re-run this phase.\n'
          : 'Fix gh (`gh auth status`), then re-run this phase.\n')
        + tailOf(r.out, 20),
      );
    }
    if (Date.now() > deadline) return null;
    step(`waiting for the ${workflowFile} run on ${sha.slice(0, 7)} to start…`);
    await sleep(pollMs);
  }
}

// The Android app and publish jobs (about 30 minutes: Kotlin tests, bundle, emulator smoke, Play
// upload) run in the same ci.yml run but are not inputs to the npm or desktop release. The release
// bumps turbollm/package.json, which always counts as an Android change, so waiting on the whole
// run made every release hit the 30 minute deadline and report a green main as red. The gate waits
// on every other job; an Android failure is reported separately by CI, never as "main is broken".
export const ANDROID_JOB = /^Android (app|publish)\b/i;

// Jobs that `needs: core` (or are only created late) are not listed by `gh run view --json jobs` until
// their turn. A list of green jobs with these missing proves nothing (review finding S1), so success
// before the run itself is `completed` needs every one of these present and finished.
export const REQUIRED_GATE_JOBS = [
  /^Core \//i,
  /^Unit tests \(/i,
  /^Web e2e\b/i,
  /^Process tether \(windows/i,
  /^Android bundle build\b/i,
];

// The post-merge main run took 30.5 minutes (core build ~27 min plus the jobs that need it) and a
// 30 minute wait reported the green run as red on 2026-12-11. 75 minutes is 2.5x the real run.
export const POST_MERGE_GATE_TIMEOUT_MS = 75 * 60_000;

// macOS jobs name their runner or target ("(macos-latest)", "darwin-x64"). One that never got a runner has no
// steps: GitHub gave up on it, or it has been queued past the grace period. One that ran and failed blocks.
export const MAC_JOB = /\b(macos|darwin)\b/i;
export const MAC_RUNNER_GRACE_MS = 15 * 60_000;

export function isUnavailableMacJob(job) {
  if (!MAC_JOB.test(job.name)) return false;
  if (job.status === 'queued') return Date.now() - Date.parse(job.created_at) >= MAC_RUNNER_GRACE_MS;
  const gaveUp = job.status === 'completed' && ['cancelled', 'failure'].includes(job.conclusion);
  return gaveUp && job.steps?.length === 0;
}

// Skipped because the macOS build it needs did not pass, or without a runner itself.
function isMacJobThatNeverRan(job) {
  return isUnavailableMacJob(job) || (MAC_JOB.test(job.name) && job.conclusion === 'skipped');
}

// Green only when the run is `completed`, or when every unfinished job is an ignored Android one and
// every REQUIRED_GATE_JOBS entry is listed and finished (so no job that needs core is still unlisted).
export function gateChecksState(jobs, ignore = ANDROID_JOB, runStatus = undefined) {
  const gating = jobs.filter((j) => !ignore.test(j.name));
  const state = gateStateOfListed(gating, runStatus);
  const tooEarly = state.conclusion === 'success' && runStatus !== 'completed' && macTetherStillUnlisted(gating);
  return tooEarly ? { done: false, conclusion: null } : state;
}

// The macOS tether job needs only the macOS core build, so GitHub lists it a moment after that build passes.
function macTetherStillUnlisted(jobs) {
  const macBuildPassed = jobs.some((j) => /\bdarwin-arm64\b/.test(j.name) && j.conclusion === 'success');
  return macBuildPassed && !jobs.some((j) => /^Process tether \(macos/i.test(j.name));
}

function gateStateOfListed(gating, runStatus) {
  const skipped = gating.filter(isUnavailableMacJob).map((j) => j.name);
  const relevant = gating.filter((j) => !isUnavailableMacJob(j));
  if (skipped.length > 0) return stateWithoutMacJobs(relevant, { skipped, runStatus });
  if (relevant.length === 0) return { done: false, conclusion: null };
  const bad = relevant.find((j) => j.status === 'completed' && !['success', 'skipped', 'neutral'].includes(j.conclusion));
  if (bad) return { done: true, conclusion: bad.conclusion || 'unknown' };
  if (relevant.some((j) => j.status !== 'completed')) return { done: false, conclusion: null };
  if (runStatus === 'completed') return { done: true, conclusion: 'success' };
  const everyRequiredFinished = REQUIRED_GATE_JOBS.every((required) => relevant.some((j) => required.test(j.name)));
  return everyRequiredFinished ? { done: true, conclusion: 'success' } : { done: false, conclusion: null };
}

// A macOS core build that never ran leaves the macOS tests that need it skipped, so here "completed" proves nothing:
// every required job must have really passed, and the skipped tests are named with the build.
function stateWithoutMacJobs(jobs, { skipped: withoutRunner, runStatus }) {
  const skipped = [...withoutRunner, ...jobs.filter((j) => j.conclusion === 'skipped' && MAC_JOB.test(j.name)).map((j) => j.name)];
  const bad = jobs.find((j) => j.status === 'completed' && !['success', 'skipped', 'neutral'].includes(j.conclusion));
  if (bad) return { done: true, conclusion: bad.conclusion || 'unknown' };
  const running = jobs.some((j) => j.status !== 'completed');
  const passed = jobs.filter((j) => j.conclusion === 'success').map((j) => j.name);
  if (!running && requiredNeverPassed(passed).length === 0) return { done: true, conclusion: 'success', skipped };
  if (!running && runStatus === 'completed') return { done: true, conclusion: 'required_jobs_not_run' };
  return { done: false, conclusion: null };
}

function requiredNeverPassed(passedNames) {
  return REQUIRED_GATE_JOBS.filter((required) => !passedNames.some((name) => required.test(name)));
}

export function prChecksVerdict(checks, jobFor, ignore = ANDROID_JOB) {
  const notGreen = checks.filter((c) => isNotGreen(c, ignore));
  const excused = notGreen.filter((c) => MAC_JOB.test(c.name) && isUnavailableMacJob(jobFor(c)));
  const skippedWithThem = excused.length > 0 ? checks.filter((c) => c.bucket === 'skipping' && MAC_JOB.test(c.name)) : [];
  const failedEarlier = skippedWithThem.filter((c) => !isMacJobThatNeverRan(jobFor(c)));
  const failed = [...notGreen.filter((c) => !excused.includes(c)), ...failedEarlier].map((c) => c.name);
  const unproven = excused.length > 0 ? unprovenRequirements(checks) : [];
  const skipped = [...excused, ...skippedWithThem.filter((c) => !failedEarlier.includes(c))].map((c) => c.name);
  const ignored = checks.filter((c) => ignore.test(c.name) && !['pass', 'skipping'].includes(c.bucket)).map((c) => c.name);
  return { blockers: [...failed, ...unproven], skipped, unproven, ignored };
}

function unprovenRequirements(checks) {
  const passed = checks.filter((c) => c.bucket === 'pass').map((c) => c.name);
  return requiredNeverPassed(passed).map((required) => `no passing check matches ${required}`);
}

function isNotGreen(check, ignore) {
  return !ignore.test(check.name) && !['pass', 'skipping'].includes(check.bucket);
}

// `gh pr checks --json name,bucket` entries that block a release: everything not passing, except
// the Android app and publish checks (see ANDROID_JOB).
export function prChecksBlockers(checks, ignore = ANDROID_JOB) {
  return checks.filter((c) => isNotGreen(c, ignore)).map((c) => c.name);
}

export async function waitForGateJobs(runId, timeoutMs, ghRun = gh, pollMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = ghRun('run', 'view', String(runId), '--json', 'jobs,status');
    let jobs = [];
    let runStatus;
    try {
      const view = JSON.parse(r.stdout);
      jobs = view.jobs ?? [];
      runStatus = view.status;
    } catch { /* no jobs yet / gh error: keep polling */ }
    jobs = withMacHistory(jobs, () => runHistory(runId, ghRun));
    const state = gateChecksState(jobs, ANDROID_JOB, runStatus);
    if (state.done) {
      if (state.skipped) warnLine(`no macOS runner, skipped: ${state.skipped.join(', ')}`);
      return state.conclusion;
    }
    if (Date.now() > deadline) return 'timed_out';
    await sleep(pollMs);
  }
}

// `gh run view` shows only the latest attempt and no queue time; both come from the run's history.
function withMacHistory(jobs, readHistory) {
  if (!jobs.some(isUnsettledMacJob)) return jobs;
  const history = readHistory();
  return jobs.map((job) => (isUnsettledMacJob(job) ? judgedByHistory(job, history) : job));
}

function isUnsettledMacJob(job) {
  return MAC_JOB.test(job.name) && job.status !== 'in_progress' && job.conclusion !== 'success';
}

async function waitForRun(runId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = gh('run', 'view', String(runId), '--json', 'status,conclusion', '-q', '.status + " " + (.conclusion // "")');
    const [status, conclusion] = r.stdout.split(/\s+/);
    if (status === 'completed') return conclusion || 'unknown';
    if (Date.now() > deadline) return 'timed_out';
    await sleep(20_000);
  }
}

// ── phase: merge (gated) ─────────────────────────────────────────────────────
// Runs AFTER the irreversible merge, so it must survive a dirty tree: `git pull`
// rebases here and refuses any dirty tree outright, even one holding only a
// parallel session's edits, which left v1.13.6's run half-done.
export function syncMainFastForward(gitRun = git) {
  const out = [];
  const co = gitRun('checkout', 'main');
  if (co.code !== 0) fail(`could not check out \`main\` after the merge:\n${co.out}`);
  out.push('checked out main');

  const fetched = gitRun('fetch', 'origin', 'main');
  if (fetched.code !== 0) fail(`\`git fetch origin main\` failed after the merge:\n${fetched.out}`);
  out.push('fetched origin/main');

  const ff = gitRun('merge', '--ff-only', 'origin/main');
  if (ff.code !== 0) {
    fail(
      'local `main` could not be fast-forwarded to `origin/main`.\n'
      + 'The PR itself already merged — only this local sync failed, so nothing is lost.\n'
      + 'Local main has commits origin does not, or the working tree conflicts with the incoming changes.\n'
      + 'Sort it out by hand (`git log origin/main..main`, `git status`), then re-run with --resume.\n'
      + `Do not discard anyone else's uncommitted work to make this pass.\n${ff.out}`,
    );
  }
  out.push('fast-forwarded main to origin/main');
  return out;
}

async function phaseMerge(state, flags) {
  requireApproval(flags, 'merging the release PR to main');
  if (!state.notes.reviewVerdict) fail('no Opus review verdict recorded — run the `review` phase first.');
  const version = state.version;
  const pr = findPr(state, flags);
  const branch = `release/v${version}`;
  const out = [];

  if (flags['dry-run']) {
    return `[dry-run] would: gh pr merge ${pr} --merge --admin; delete ${branch} local+remote; poll the post-merge main run`;
  }

  step(`merging PR #${pr}…`);
  let m = gh('pr', 'merge', String(pr), '--merge');
  if (m.code !== 0 && /BLOCKED|review|approv|not mergeable|branch policy/i.test(m.out)) {
    // Branch protection wants a review, GitHub forbids self-approval, and every
    // release PR is self-authored. --admin overrides THAT and nothing else —
    // `verify` already proved CI green.
    warnLine('merge blocked by the self-approval rule — retrying with --admin (CI was already verified green)');
    m = gh('pr', 'merge', String(pr), '--merge', '--admin');
  }
  if (m.code !== 0) fail(`merge failed:\n${tailOf(m.out, 30)}`);
  out.push(`merged PR #${pr}`);
  okLine(`merged PR #${pr}`);

  out.push(...syncMainFastForward());
  const del = git('branch', '-d', branch);
  out.push(del.code === 0 ? `deleted local ${branch}` : `local ${branch}: ${del.out}`);
  const delRemote = git('push', 'origin', '--delete', branch);
  out.push(delRemote.code === 0 ? `deleted remote ${branch}` : `remote ${branch}: ${delRemote.out}`);

  step('polling the post-merge main run…');
  // The ci.yml run for THIS merge commit. The newest main run right after merging is usually the
  // previous one (GitHub creates the push run a few seconds later) or a scheduled runpod-image.yml
  // run, and a stale green run would wave a red main through. A gh that fails here is not "no run to
  // find": read as one, a lost login or a network error skipped the CI check on main and recorded
  // the merge ok, so it stops the phase as a failing `gh run list` does in waitForCommitRun.
  const prView = gh('pr', 'view', String(pr), '--json', 'mergeCommit', '-q', '.mergeCommit.oid');
  if (prView.code !== 0) {
    fail(
      `\`gh pr view ${pr} --json mergeCommit\` failed (exit ${prView.code}), so the post-merge run on main cannot be checked.\n`
      + 'The PR is merged; do not tag or publish until that run is green. Fix gh (`gh auth status`), then re-run this phase.\n'
      + tailOf(prView.out, 20),
    );
  }
  const mergeSha = prView.stdout;
  const runId = /^[0-9a-f]{40}$/i.test(mergeSha) ? await waitForCommitRun('ci.yml', mergeSha, 5 * 60_000) : null;
  if (runId == null) {
    warnLine('could not find the post-merge main run — check it by hand before publishing');
    out.push('WARN post-merge main run not found');
    return out.join('\n');
  }
  let conclusion = await waitForGateJobs(runId, POST_MERGE_GATE_TIMEOUT_MS);
  if (conclusion !== 'success') {
    const view = gh('run', 'view', String(runId), '--log-failed');
    if (conclusion === 'required_jobs_not_run' || RUNNER_INFRA.test(view.out)) {
      warnLine('post-merge run failed on runner acquisition — one re-run, as documented');
      gh('run', 'rerun', String(runId), '--failed');
      conclusion = await waitForGateJobs(runId, POST_MERGE_GATE_TIMEOUT_MS);
    }
  }
  if (conclusion !== 'success') {
    fail(
      `the post-merge run on main concluded \`${conclusion}\`. A red main is a broken main — STOP.\n`
      + `Do not tag or publish on top of it. \`gh run view ${runId} --log-failed\`.`,
    );
  }
  out.push(`post-merge main run ${runId}: success`);
  okLine(`post-merge main run ${runId} green`);
  return out.join('\n');
}

// ── npm token plumbing (A.4) ─────────────────────────────────────────────────
// The token is a granular automation token scoped to the `turbollm` package.
// The FOUNDER creates it at npmjs.com — this script only ever consumes one that
// already exists on disk or in the environment.
const TOKEN_FILE = () => join(homedir(), '.turbollm-release', 'npm-token');

// OIDC trusted publishing (npm-publish.yml) is the primary path — see phasePublish.
// This local-token path only exists as a bridge/fallback: a release whose GitHub
// Release predates npm-publish.yml, or a one-off manual re-run. npm deprecates
// direct-publish for 2FA-bypass tokens around January 2027, so this is not meant
// to become the steady-state mechanism — pass {optional:true} to check without
// failing when there's nothing to fall back to.
function resolveNpmToken(opts = {}) {
  const env = (process.env.TURBOLLM_NPM_TOKEN || '').trim();
  if (env) return { token: env, source: 'env TURBOLLM_NPM_TOKEN' };
  const f = TOKEN_FILE();
  if (existsSync(f)) {
    const t = readFileSync(f, 'utf8').trim();
    if (t) return { token: t, source: f };
  }
  if (opts.optional) return null;
  fail(
    'no npm token found, and no npm-publish.yml OIDC run to fall back on.\n'
    + `Expected $TURBOLLM_NPM_TOKEN or a token file at ${f} (mode 600).\n\n`
    + 'The token has to be created by a human in the npmjs.com UI — this script cannot create credentials:\n'
    + '  npmjs.com → avatar → Access Tokens → Generate New Token → Granular Access Token\n'
    + `  · Packages: only \`${PKG}\` · Permissions: Read and write · Expiry: 90 days\n`
    + '  Docs: https://docs.npmjs.com/creating-and-viewing-access-tokens\n'
    + 'Never commit it, never put it in an .npmrc git can see.\n'
    + '(Prefer setting up the npm-publish.yml Trusted Publisher instead — see docs/RELEASE.md.)',
  );
}

// Why the local-token fallback may not publish from this checkout, or null when it may. That
// fallback runs `npm publish` in turbollm/, whose prepublishOnly builds whatever is on disk there
// (web/ and src/), so it uploaded the working copy: uncommitted edits and untracked files
// included, at whatever commit HEAD was, while npm-publish.yml builds a fresh checkout of the tag.
// It may run only when the working copy is the tag: HEAD at the tagged commit, and nothing in
// turbollm/ that git does not have at it, installed node_modules/ aside. Only turbollm/ counts, as
// the package's build reads nothing outside it. Ignored files count where the build takes files as
// they are: bin/, which ships as it is; web/public/, which vite copies verbatim into src/webdist/
// and the build on into dist/webdist/; and web/.env*, which vite loads into the web build with no
// import naming them (an .env.production.local with NODE_ENV=development ships React's development
// build). npm reads no .gitignore above the package, so a file the root .gitignore ignores there
// (*.zip, *.bin, *.log, *.local, ...) is uploaded or built in too. dist/ and src/webdist/
// themselves are emptied and rebuilt by that build. A git that fails is a problem, not a pass.
export function localPublishProblem(tag, gitRun = git) {
  const head = gitRun('rev-parse', '--verify', 'HEAD^{commit}');
  const tagged = gitRun('rev-parse', '--verify', '-q', `refs/tags/${tag}^{commit}`);
  if (head.code !== 0 || tagged.code !== 0) {
    return `HEAD and the tag ${tag} could not both be resolved.\n${[head.out, tagged.out].filter(Boolean).join('\n')}`.trim();
  }
  if (head.stdout !== tagged.stdout) return `HEAD (${head.stdout.slice(0, 7)}) is not the tagged commit ${tag} (${tagged.stdout.slice(0, 7)}).`;
  const status = gitRun('status', '--porcelain', '--untracked-files=all', '--', 'turbollm');
  const ignored = gitRun('ls-files', '--others', '--ignored', '--exclude-standard', '--', 'turbollm/bin', 'turbollm/web/public', 'turbollm/web/.env*');
  if (status.code !== 0 || ignored.code !== 0) return `\`git status\` of turbollm/ failed:\n${status.out}\n${ignored.out}`.trim();
  const lines = (s) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const changed = [...lines(status.stdout), ...lines(ignored.stdout).map((p) => `!! ${p}`)];
  if (changed.length) return `turbollm/ holds changes that ${tag} does not, and npm publish would upload them:\n${changed.join('\n')}`;
  return null;
}

// The local-token fallback (ADR-418): publishes this checkout's turbollm/ with `legacy.token`, only when that
// checkout is exactly `tag` and, once the core ships, every platform package of its version is on the registry.
export async function publishWithLocalToken(tag, legacy, { repo = REPO, gitRun = git, npmRun = runNpm } = {}) {
  const refusal = localPublishProblem(tag, gitRun) ?? await missingPlatformPackagesProblem(tag, { repo, npmRun });
  if (refusal) {
    fail(
      `no npm-publish.yml run found for ${tag}, and the local-token fallback would not publish ${tag}: ${refusal}\n`
      + `  It publishes this checkout's turbollm/ as it is on disk. Nothing was published to npm.\n`
      + `  ${recoveryRoute(tag, repo)}\n`
      + `  ${shipsCore(repo) ? 'or ' : ''}check out ${tag} with a clean turbollm/ (\`git checkout ${tag}\`, \`git status -- turbollm\`) and re-run publish.`,
    );
  }
  warnLine(`falling back to the local token (${legacy.source}) — npm-publish.yml did not pick up this release, or you're re-running after it was added later`);
  return withPlatformPackagesInjected(tag, repo, () => npmPublishWithToken(legacy.token, { dryRun: false, repo, npmRun }));
}

// npm-publish.yml builds the core at the tag, so a tag from before the core cannot go through it (review S3).
function recoveryRoute(tag, repo) {
  if (shipsCore(repo)) return `Dispatch the workflow instead (\`gh workflow run npm-publish.yml -f tag=${tag}\`), which builds the tag itself,`;
  return `${tag} predates the native core, so npm-publish.yml cannot build it: it can be republished only through this local-token fallback. To do that,`;
}

const coreDirOf = (repo) => join(repo, 'turbollm', 'core');
const shipsCore = (repo) => existsSync(join(coreDirOf(repo), 'Cargo.toml'));

// npm-publish.yml injects the 9 platform packages into turbollm's optionalDependencies in its own throwaway checkout
// (arch 2.8, B-12); this fallback publishes the founder's working copy, so it injects for the publish and then puts
// the committed package.json back byte for byte, whether or not the publish succeeded.
async function withPlatformPackagesInjected(tag, repo, publish) {
  if (!shipsCore(repo)) return publish();
  const manifestPath = join(repo, 'turbollm', 'package.json');
  const committedManifest = readFileSync(manifestPath);
  const injectScript = join(coreDirOf(repo), 'scripts', 'inject-optional-deps.mjs');
  const { injectOptionalDeps } = await import(pathToFileURL(injectScript).href);
  try {
    injectOptionalDeps(manifestPath, tag.replace(/^v/, ''));
    return publish();
  } finally {
    writeFileSync(manifestPath, committedManifest);
  }
}

// turbollm lists the core's platform packages as optional dependencies, and npm skips one it cannot find, so a
// turbollm published before all of them are on the registry installs with no core and stops at boot (arch 2.8).
// The table of targets is read from the checkout being published; a checkout without the core (older tags) has none.
async function missingPlatformPackagesProblem(tag, { repo, npmRun }) {
  if (!shipsCore(repo)) return null;
  const version = tag.replace(/^v/, '');
  const targetsScript = join(coreDirOf(repo), 'scripts', 'targets.mjs');
  const { NPM_TARGETS, platformPackageName } = await import(pathToFileURL(targetsScript).href);
  const missing = NPM_TARGETS
    .map(({ suffix }) => `${platformPackageName(suffix)}@${version}`)
    .filter((packageSpec) => npmRun(['view', packageSpec, 'version']).stdout.trim() !== version);
  if (!missing.length) return null;
  return `these platform packages of the core are not on the registry, and turbollm would install without its core:\n  ${missing.join('\n  ')}`;
}

// Publish with a throwaway userconfig so the token never lands in a persistent
// .npmrc. Always removed in the finally.
function npmPublishWithToken(token, { dryRun, repo = REPO, npmRun = runNpm }) {
  const dir = mkdtempSync(join(tmpdir(), 'turbollm-npmrc-'));
  const rc = join(dir, '.npmrc');
  try {
    writeFileSync(rc, `//registry.npmjs.org/:_authToken=${token}\nregistry=https://registry.npmjs.org/\n`, { mode: 0o600 });

    const who = npmRun(['whoami', '--userconfig', rc]);
    if (who.code !== 0) fail(`\`npm whoami\` failed with the supplied token — it may be expired or wrong-scoped.\n${who.out}`);
    okLine(`publishing as npm user: ${bold(who.stdout)}`);

    const args = ['publish', '--userconfig', rc];
    if (dryRun) args.push('--dry-run');
    const p = npmRun(args, { cwd: join(repo, 'turbollm') });
    if (p.code !== 0) fail(`npm publish failed:\n${tailOf(p.out, 60)}`);
    return { whoami: who.stdout, out: tailOf(p.out, 30) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// npm-publish.yml builds the native core before it publishes (~27 minutes for v1.16.1). GitHub ends the run at its own
// job timeouts (core-build.yml's longest job, then the publish job), so waiting that long cannot hang.
export const NPM_PUBLISH_RUN_WAIT_MS = (90 + 45) * 60_000;
// npm served v1.16.1 ~10 minutes after npm-publish.yml succeeded.
export const NPM_VISIBLE_WAIT_MS = 20 * 60_000;

async function pollNpmVersion(version, timeoutMs = NPM_VISIBLE_WAIT_MS) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = runNpm(['view', PKG, 'version']);
    const live = r.code === 0 ? r.stdout.split(/\r?\n/).pop().trim() : '';
    if (live === version) return true;
    if (Date.now() > deadline) {
      fail(`npm accepted the upload but \`npm view ${PKG} version\` still reports \`${live || 'unknown'}\` after ${Math.round(timeoutMs / 1000)}s. A 200 from the registry is not proof it went live — check manually before announcing.`);
    }
    step(`npm still reports ${live || '?'}, waiting for ${version}…`);
    await sleep(15_000);
  }
}

// ── phase: publish (gated) ───────────────────────────────────────────────────
async function phasePublish(state, flags) {
  const version = state.version;
  const tag = `v${version}`;
  const out = [];
  const note = (s) => { out.push(s); step(s); };

  // Gated before the tag, not at the npm step: creating the GitHub Release is what fires
  // npm-publish.yml and desktop-release.yml, so a gate checked after it refuses only once CI is
  // already publishing to npm.
  if (!flags['dry-run']) {
    requireApproval(flags, `publishing ${PKG}@${version} (tag ${tag}, GitHub Release, npm via npm-publish.yml / OIDC)`);
  }

  const section = changelogSection(version);
  if (!section) fail(`no \`## [${version}]\` section in turbollm/CHANGELOG.md to use as release notes.`);

  const onDisk = readJson(daemonPkgPath()).version;
  if (onDisk !== version) fail(`turbollm/package.json says ${onDisk}, releasing ${version} — run \`prepare\` first.`);

  // tag (idempotent)
  if (git('rev-parse', '-q', '--verify', `refs/tags/${tag}`).code === 0) {
    note(`tag ${tag} already exists locally`);
  } else if (flags['dry-run']) {
    note(`[dry-run] would create tag ${tag}`);
  } else {
    mustGit('tag', tag);
    note(`tagged ${tag}`);
  }
  // Fatal, and the release below gets --verify-tag: with the tag missing on origin, `gh release
  // create` makes it itself from the default branch's tip, which is not this commit once main has
  // moved (another merge during the post-merge CI wait), and npm-publish.yml publishes that tag.
  if (!flags['dry-run']) {
    const push = git('push', 'origin', tag);
    if (push.code !== 0) fail(`could not push tag ${tag} to origin; stopped before the GitHub Release step. Fix the push (\`git push origin ${tag}\`) and re-run publish.\n${tailOf(push.out, 5)}`);
    note(`pushed ${tag}`);
  }

  // GitHub release (idempotent) — publishing it is what triggers desktop-release.yml
  const exists = gh('release', 'view', tag, '--json', 'tagName').code === 0;
  if (exists) {
    note(`GitHub release ${tag} already exists`);
  } else if (flags['dry-run']) {
    note(`[dry-run] would \`gh release create ${tag}\` with the changelog section`);
  } else {
    const notesFile = join(mkdtempSync(join(tmpdir(), 'turbollm-notes-')), 'notes.md');
    writeFileSync(notesFile, `${section.notes}\n`);
    try {
      mustGh('release', 'create', tag, '--verify-tag', '--title', tag, '--notes-file', notesFile);
    } finally {
      rmSync(dirname(notesFile), { recursive: true, force: true });
    }
    note(`created GitHub release ${tag}`);
  }

  // npm publish — the irreversible bit. OIDC trusted publishing (npm-publish.yml,
  // triggered by the `release: published` event above) does the actual `npm
  // publish` inside GitHub Actions — no stored token, nothing here to leak. This
  // phase just confirms that workflow ran and the version actually landed;
  // `npm view` is the only thing that counts as proof, same as before.
  const live = npmLatest();
  if (live === version) {
    note(`npm already has ${version} — publish is idempotent, skipping`);
  } else if (flags['dry-run']) {
    note(`[dry-run] would wait for npm-publish.yml on ${tag}, then poll npm view ${PKG} version`);
  } else {
    note('waiting for the npm-publish.yml workflow (OIDC trusted publishing)…');
    const runId = await waitForWorkflowRun('npm-publish.yml', tag, 5 * 60_000);
    if (runId == null) {
      // A GitHub Release that already existed BEFORE npm-publish.yml was added
      // (or a rerun) won't have fired the `release: published` event for it —
      // the local token is the fallback for that one-off case only. Only once
      // no run has shown up: with one running, a local publish would race it
      // for the same version, and one of the two would fail.
      const legacy = resolveNpmToken({ optional: true });
      if (!legacy) {
        fail(
          `no npm-publish.yml run found for ${tag} after 5 minutes.\n`
          + `  Either it hasn't started yet (check https://github.com/mohitsoni48/TurboLLM/actions/workflows/npm-publish.yml),\n`
          + `  or this release never fired it (one published before npm-publish.yml was added does not).\n`
          + `  You can also dispatch it manually: \`gh workflow run npm-publish.yml -f tag=${tag}\`.`,
        );
      }
      const res = await publishWithLocalToken(tag, legacy);
      note(`npm publish (legacy token path) as ${res.whoami}`);
    } else {
      const conclusion = await waitForRun(runId, NPM_PUBLISH_RUN_WAIT_MS);
      if (conclusion !== 'success') {
        // The workflow fires on `release: published` whatever npm's settings are, so a missing
        // Trusted Publisher shows up here, as a failed run, not as a run that never started.
        fail(
          `npm-publish.yml run ${runId} did not succeed (${conclusion}) — check https://github.com/mohitsoni48/TurboLLM/actions/runs/${runId}\n`
          + `  If \`npm publish\` failed on authentication, the Trusted Publisher may not be configured on npmjs.com (package turbollm → Settings → Trusted Publisher → GitHub Actions → this repo + npm-publish.yml).`,
        );
      }
      note(`npm-publish.yml run ${runId} succeeded`);
    }
    await pollNpmVersion(version);
    note(`npm view ${PKG} version == ${version}`);
    okLine(`${PKG}@${version} is live on npm`);
  }

  // desktop installers — CI builds them on `release: published`; verify the set
  if (!flags['dry-run']) {
    const assets = await waitForDesktopAssets(tag, flags['skip-desktop'] ? 0 : 20 * 60_000);
    if (assets.missing.length) {
      const msg = `desktop assets missing from release ${tag}: ${assets.missing.join(', ')} (present: ${assets.present.join(', ') || 'none'})`;
      if (flags['skip-desktop']) { warnLine(msg); out.push(`WARN ${msg}`); } else {
        fail(`${msg}\nCheck the "Desktop release" workflow run for ${tag}. If Actions is down, build locally (see RELEASE.md's manual fallback) and \`gh release upload ${tag} <file> --clobber\`, then re-run with --skip-desktop to record the phase.`);
      }
    } else {
      note(`desktop assets present: ${assets.present.join(', ')}`);
    }
  }

  return out.join('\n');
}

// Finds the most recent run of a given workflow file whose event was `release`
// for `tag` (or `workflow_dispatch`, for a manual re-run) and that started after
// `tag`'s GitHub Release was published — so another tag's release run is not
// mistaken for this one, though a manual dispatch for another tag can be.
// Published, not created: a release's createdAt is the tagged commit's date, so
// it never excluded an earlier attempt's failed run for a recreated release.
// Returns the run id, or null if none shows up before the timeout (e.g. the
// release was published before npm-publish.yml existed, so it never fired it).
// A gh that fails is not "no run yet": a lost login, an expired token or a
// network error exits non-zero, and this loop used to poll that for the whole
// 5 minutes and return null, which sends publish to the local-token fallback
// while the workflow may be publishing the same version. It stops at once.
export async function waitForWorkflowRun(workflowFile, tag, timeoutMs, ghRun = gh, pollMs = 15_000) {
  const ghFailed = (what, r) => fail(
    `\`gh ${what}\` failed (exit ${r.code}), so whether ${workflowFile} started for ${tag} cannot be checked.\n`
    + 'Nothing was published from here: a local publish could race the workflow for the same version.\n'
    + `Fix gh (\`gh auth status\`), then re-run this phase.\n${tailOf(r.out, 20)}`,
  );
  const release = ghRun('release', 'view', tag, '--json', 'publishedAt', '-q', '.publishedAt');
  // A failed view read as "published at the epoch", and every earlier run for the tag matched.
  if (release.code !== 0) ghFailed(`release view ${tag}`, release);
  const since = Date.parse(release.stdout) || 0;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = ghRun(
      'run', 'list', '--workflow', workflowFile, '--limit', '5',
      '--json', 'databaseId,event,createdAt,headBranch',
    );
    if (r.code !== 0) ghFailed(`run list --workflow ${workflowFile}`, r);
    try {
      const runs = JSON.parse(r.stdout || '[]');
      // 60s clock-skew grace on the lower bound only. A `release` run's headBranch is its tag:
      // for a release older than the workflow, every later release's run is "after" it too, and
      // taking one of those skipped the token fallback. A dispatched run's headBranch is the
      // branch it was dispatched from (a tag older than the workflow has no workflow file to
      // dispatch on), so nothing here ties it to a tag and it matches on time alone.
      const match = runs.find((x) =>
        ((x.event === 'release' && x.headBranch === tag) || x.event === 'workflow_dispatch')
        && Date.parse(x.createdAt) >= since - 60_000);
      if (match) return match.databaseId;
    } catch { /* fall through to retry */ }
    if (Date.now() > deadline) return null;
    step(`waiting for ${workflowFile} to start for ${tag}…`);
    await sleep(pollMs);
  }
}

async function waitForDesktopAssets(tag, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = gh('release', 'view', tag, '--json', 'assets', '-q', '.assets[].name');
    const present = r.code === 0 ? r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
    const missing = DESKTOP_ASSETS.filter((a) => !present.includes(a));
    if (!missing.length || Date.now() > deadline) {
      return { present: present.filter((p) => DESKTOP_ASSETS.includes(p)), missing };
    }
    step(`waiting for CI-built installers (${missing.join(', ')} still missing)…`);
    await sleep(30_000);
  }
}

// ── phase: android (optional, gated) ─────────────────────────────────────────
// Mirrors docs/RELEASE.md's Android section exactly — same commands, same
// order. Different flow from the npm/desktop cycle by explicit founder
// direction (ADR-411): local build, no CI of its own, no Opus review gate.
// `requires: ['verify']` (not merge/publish) is the "runs once CI is green"
// placement — it does not wait on the npm publish, since the two ship
// independently. Gated behind --approved: publishReleaseBundle/promote hit
// the real Play Console the moment they run — same bar as npm publish.
const VULKAN_ENGINE_REL = join('composeApp', 'src', 'androidMain', 'jniLibs', 'arm64-v8a', 'libllama_server_vk.so');
const LLAMA_SUBMODULE = 'third_party/llama.cpp';

// ADR-432: `build-vulkan-engine.sh`/`stage-vulkan-engine.sh` build the
// dynamic-backend engine, which killed the CPU engine on a real device and
// copies nothing into the app — so nothing here builds the engine, and a
// missing .so is a hard stop rather than a warning that ships CPU-only.
// unused since the android phase moved to CI; removed in T70
export function androidEngineProblem({ vulkanRequested, enginePresent, enginePath }) {
  if (!vulkanRequested || enginePresent) return null;
  return (
    `the Vulkan engine is not staged — ${enginePath} does not exist.\n`
    + 'Shipping now would send a CPU-only build to alpha + beta, to real testers.\n'
    + 'This script cannot build it: it is a static AArch64 cross-build that needs WSL2/Linux.\n'
    + '  bash "TurboLLM Android/scripts/build-static-engine.sh"\n'
    + `(it builds the engine and copies it to ${enginePath} itself), then re-run this phase.\n`
    + 'To ship CPU-only on purpose, pass --skip-vulkan-engine.'
  );
}

// ADR-411/432: the SDK's CPU engine is built from the llama.cpp submodule, and
// its pin is the gitlink. A plain `git pull` leaves that tree empty (CMake
// fails deep in the build) or at an old commit (a stale engine ships). Reads
// one line of `git submodule status third_party/llama.cpp`; null means git
// does not know the path as a submodule.
// unused since the android phase moved to CI; removed in T70
export function androidSubmoduleProblem(statusLine) {
  const fix = `run \`git submodule update --init ${LLAMA_SUBMODULE}\` in TurboLLM Android, then re-run this phase.`;
  if (statusLine === null) return `${LLAMA_SUBMODULE} is not a submodule here — ${fix}`;
  const state = statusLine[0];
  if (state === ' ') return null;
  if (state === '-') return `${LLAMA_SUBMODULE} is not initialised — ${fix}`;
  if (state === '+') return `${LLAMA_SUBMODULE} is checked out at ${checkedOutSha(statusLine)}, not the pinned gitlink — ${fix}`;
  return `${LLAMA_SUBMODULE} is in a merge conflict (${statusLine.trim()}) — resolve the gitlink, then ${fix}`;
}

const checkedOutSha = (statusLine) => statusLine.slice(1).split(' ')[0];

// PG-03: Android is built, signed and uploaded by CI now; this phase only points there.
export const ANDROID_PHASE_MOVED =
  'Android releases run in CI (.github/workflows/android-release.yml); see docs/RELEASE.md.';
export const androidPhaseRefusal = () => ({ ok: false, message: ANDROID_PHASE_MOVED });

async function phaseAndroid() {
  fail(androidPhaseRefusal().message);
}

// ── phase: announce ──────────────────────────────────────────────────────────
// Dry-run by default; posting needs --approved. The helper is local-only
// (docs/ is gitignored from this repo), so its absence is not fatal in a fresh
// clone — it is only fatal when actually asked to post.
async function phaseAnnounce(state, flags) {
  const version = state.version;
  const helper = join(REPO, 'docs', 'scripts', 'announce-discord.mjs');
  const post = !!flags.approved && !flags['dry-run'];
  if (!existsSync(helper)) {
    const msg = `Discord helper not found at ${helper} (docs/ is local-only).`;
    if (post) fail(msg);
    warnLine(`${msg} Recording announce as a dry-run.`);
    return `SKIPPED post — ${msg}`;
  }
  const args = [helper, `v${version}`];
  if (!post) args.push('--dry-run');
  const r = run(process.execPath, args);
  if (r.code !== 0) fail(`announce-discord.mjs failed:\n${tailOf(r.out, 40)}`);
  log(r.out);
  if (!post) {
    warnLine('dry-run only — nothing posted. Re-run with --approved once the exact text is signed off.');
    return `dry-run preview:\n${tailOf(r.out, 30)}`;
  }
  okLine('posted to Discord');
  return `posted:\n${tailOf(r.out, 30)}`;
}

// ── phase: docs-drain ────────────────────────────────────────────────────────
// The docs live in a separate, local-only git. The script validates the outcome
// rather than writing prose: the top of docs/CHANGELOG.md must be this version,
// and docs/TODO.md must not still describe it as open work.
async function phaseDocsDrain(state) {
  const version = state.version;
  const out = [];
  const problems = [];

  const cl = join(REPO, 'docs', 'CHANGELOG.md');
  if (!existsSync(cl)) {
    warnLine(`${cl} not present (docs/ is local-only) — nothing to validate here.`);
    return 'docs/ not present in this checkout — validation skipped';
  }
  const first = readFileSync(cl, 'utf8').split(/\r?\n/).find((l) => /^##\s+v?\d+\.\d+\.\d+/.test(l));
  if (!first) problems.push('docs/CHANGELOG.md has no `## vX.Y.Z` section at all');
  else if (!first.includes(version)) problems.push(`docs/CHANGELOG.md's newest section is \`${first.trim()}\` — expected one for v${version}. Add it (newest first) before calling the release done.`);
  else out.push(`docs/CHANGELOG.md top section is v${version}`);

  const todo = join(REPO, 'docs', 'TODO.md');
  if (existsSync(todo)) {
    const hits = readFileSync(todo, 'utf8').split(/\r?\n/)
      .map((l, i) => [i + 1, l])
      .filter(([, l]) => l.includes(version));
    if (hits.length) {
      warnLine(`docs/TODO.md still mentions ${version} on ${hits.length} line(s) — shipped work must not remain in TODO.md:`);
      for (const [n, l] of hits) log(dim(`    TODO.md:${n}: ${l.trim()}`));
      out.push(`WARN docs/TODO.md mentions ${version} on lines ${hits.map(([n]) => n).join(', ')}`);
    } else out.push('docs/TODO.md has no lines naming this version');
  }

  if (problems.length) fail(`docs drain incomplete:\n- ${problems.join('\n- ')}`);
  return out.join('\n');
}

// ── report ───────────────────────────────────────────────────────────────────
function phaseReport(state) {
  const icon = { ok: green('✅'), failed: red('❌'), skipped: yellow('⏭️'), started: yellow('⏳') };
  log('');
  log(bold(`Release receipt — v${state.version}`));
  log(dim(statePath(state.version)));
  log('');
  const missing = [];
  for (const p of PHASES) {
    const rec = state.phases[p.name];
    const status = rec?.status;
    const preview = status === 'ok' && rec.dryRun;
    const mark = preview ? yellow('⏭️') : (status ? (icon[status] || '?') : dim('⬜'));
    const when = rec?.finishedAt ? dim(` ${rec.finishedAt}`) : '';
    const req = p.mandatory ? '' : dim(' (optional)');
    log(`  ${mark} ${p.name.padEnd(11)}${req}${preview ? yellow(' [dry-run only]') : ''}${when}`);
    if (rec?.tail) for (const l of String(rec.tail).split('\n').slice(-4)) log(dim(`        ${l}`));
    if (p.mandatory && !isRealOk(rec)) missing.push(`${p.name} (${preview ? 'dry-run only' : status || 'never ran'})`);
  }
  log('');
  if (state.notes.pr) log(dim(`  PR: #${state.notes.pr}`));
  if (state.notes.reviewVerdict) log(dim(`  review: ${String(state.notes.reviewVerdict).split('\n')[0].slice(0, 100)}`));
  log('');
  if (missing.length) {
    log(red(`INCOMPLETE — mandatory phase(s) not ok: ${missing.join(', ')}`));
    return 1;
  }
  log(green(`COMPLETE — every mandatory phase for v${state.version} is recorded ok.`));
  return 0;
}

// ── driver ───────────────────────────────────────────────────────────────────
const RUNNERS = {
  preflight: phasePreflight,
  review: phaseReview,
  prepare: phasePrepare,
  verify: phaseVerify,
  merge: phaseMerge,
  publish: phasePublish,
  android: phaseAndroid,
  announce: phaseAnnounce,
  'docs-drain': phaseDocsDrain,
};

const USAGE = `TurboLLM release driver — see docs/RELEASE.md

  node scripts/release.mjs <phase> [options]

Phases, in order:
  preflight    clean tree · on release/vX.Y.Z · npm-vs-tag · telemetry hash gate · no Closes #NNN
  review       record the Opus code-review verdict (--verdict "…")
  prepare      version bump (daemon + wrapper) · changelog gate · README mirror · web build · commit + push
  verify       gh pr checks, with the one-shot rerun on a runner-acquisition failure
  merge        gh pr merge --admin · delete the branch · poll the post-merge main run   [--approved]
  publish      tag · gh release create · wait for npm-publish.yml (OIDC) or fall back to token · poll npm view · check CI installers  [--approved]
  android      optional: TurboLLM Android/ — Vulkan engine staged (built in WSL2, not here) · bundleRelease · publish internal → promote alpha+beta · sync listing  [--approved]
  announce     Discord post — --dry-run by default, posting needs --approved
  docs-drain   validate docs/CHANGELOG.md top == this version and TODO.md is drained
  report       print the receipt; exits non-zero if a mandatory phase never completed

Options:
  --version X.Y.Z   the version being released (required unless it is already the only run in .omc/release)
  --approved        the human gate for merge / npm publish / Android publish / the Discord post — never inferred
  --dry-run         do everything read-only that can be; print what would happen for the rest
  --pr <N>          the release PR number (otherwise resolved from the current branch)
  --verdict "…"     review only: the recorded review outcome
  --skip-vulkan-engine   (unused since the android phase moved to CI; removed in T70) android only: ship CPU-only on purpose instead of requiring the staged WSL2 Vulkan engine
  --summary "…"     prepare only: the one-line summary in the release commit message
  --skip-desktop    publish only: warn instead of failing when CI installers are missing
  --resume          re-run a phase already recorded ok (otherwise it is reported and skipped)
`;

function resolveVersion(flags) {
  if (flags.version) {
    const v = String(flags.version).replace(/^v/, '');
    if (!parseSemver(v)) fail(`--version ${flags.version} is not X.Y.Z`);
    return v;
  }
  // fall back to the release branch name, then to a single existing run state
  const b = git('rev-parse', '--abbrev-ref', 'HEAD').stdout;
  const m = /^release\/v(\d+\.\d+\.\d+)$/.exec(b);
  if (m) return m[1];
  fail('no --version given, and the current branch is not `release/vX.Y.Z`. Pass --version X.Y.Z (the script never guesses the bump).');
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      strict: true,
      options: {
        version: { type: 'string' },
        approved: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        resume: { type: 'boolean', default: false },
        'skip-desktop': { type: 'boolean', default: false },
        'skip-vulkan-engine': { type: 'boolean', default: false },
        pr: { type: 'string' },
        verdict: { type: 'string' },
        summary: { type: 'string' },
        help: { type: 'boolean', default: false },
      },
    });
  } catch (e) {
    log(USAGE);
    fail(e.message);
  }

  const phase = parsed.positionals[0];
  const flags = parsed.values;
  if (!phase || flags.help) { log(USAGE); return phase ? 0 : 1; }
  if (phase !== 'report' && !PHASE_NAMES.includes(phase)) {
    log(USAGE);
    fail(`unknown phase \`${phase}\`. Known: ${[...PHASE_NAMES, 'report'].join(', ')}`);
  }

  const version = resolveVersion(flags);
  const state = loadState(version);

  if (phase === 'report') return phaseReport(state);

  if (alreadyRecordedOk(state.phases[phase], flags)) {
    okLine(`phase \`${phase}\` is already recorded ok for v${version} — nothing to do (pass --resume to force a re-run).`);
    return 0;
  }

  assertOrder(state, phase);

  log(bold(`\n▸ ${phase}  ·  v${version}${flags['dry-run'] ? dim('  [dry-run]') : ''}`));
  recordPhase(state, phase, 'started');
  try {
    const tail = await RUNNERS[phase](state, flags);
    recordPhase(state, phase, 'ok', { tail: tailOf(tail), dryRun: !!flags['dry-run'] });
    okLine(`phase \`${phase}\` ok`);
    return 0;
  } catch (e) {
    recordPhase(state, phase, 'failed', { tail: tailOf(e.message) });
    throw e;
  }
}

export function isCliEntry(moduleUrl, argv1) {
  if (!argv1) return false;
  try {
    // Real paths on both sides: Node resolves the main module through symlinks (macOS /tmp →
    // /private/tmp, a symlinked checkout, a Windows junction) but leaves argv[1] as typed, and a
    // mismatch here skips main() silently — exit 0, no output.
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

if (isCliEntry(import.meta.url, process.argv[1])) {
  main().then(
    (code) => process.exit(code ?? 0),
    (err) => {
      log('');
      log(red(err instanceof ReleaseError ? `✖ ${err.message}` : `✖ ${err.stack || err.message}`));
      process.exit(1);
    },
  );
}
