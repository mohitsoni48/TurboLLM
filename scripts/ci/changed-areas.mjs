#!/usr/bin/env node
// Decides whether a diff can affect the Android build, or the Turbo Dive program
// (turbollm/dive). Pure functions plus a tiny CLI that prints
// `android=true|false` and `dive=true|false` for $GITHUB_OUTPUT.
// Usage: node scripts/ci/changed-areas.mjs --base <sha> --head <sha>
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const PREFIXES = [
  'turbollm/src/',
  'turbollm/web/',
  'turbollm/core/',
  'turbollm/patches/',
];
const EXACT = new Set([
  'turbollm/package.json',
  'turbollm/package-lock.json',
  'turbollm/tsup.android.config.ts',
  '.github/workflows/ci.yml',
]);

function isAndroidPath(raw) {
  const f = raw.replaceAll('\\', '/');
  if (f.startsWith('android/')) return !f.endsWith('.md');
  if (EXACT.has(f)) return true;
  if (/^\.github\/workflows\/android-[^/]*\.yml$/.test(f)) return true;
  return PREFIXES.some((p) => f.startsWith(p));
}

export const androidChanged = (files) => files.some(isAndroidPath);

function isDivePath(raw) {
  const f = raw.replaceAll('\\', '/');
  if (f === '.github/workflows/dive-build.yml') return true;
  return f.startsWith('turbollm/dive/') && !f.endsWith('.md');
}

export const diveChanged = (files) => files.some(isDivePath);

const isZeroSha = (s) => /^0+$/.test(s);

// Returns the changed paths, or null when the diff cannot be trusted (no base,
// all-zero base, or git failed): callers treat null as "changed".
export function changedFiles(base, head, runGit = (args) => spawnSync('git', args, { encoding: 'utf8' })) {
  if (!base || isZeroSha(base)) return null;
  const r = runGit(['diff', '--name-only', base, head]);
  if (r.status !== 0) return null;
  return (r.stdout || '').split(/\r?\n/).filter(Boolean);
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { base: { type: 'string', default: '' }, head: { type: 'string', default: 'HEAD' } },
  });
  const files = changedFiles(values.base, values.head);
  console.log(`android=${files === null ? true : androidChanged(files)}`);
  console.log(`dive=${files === null ? true : diveChanged(files)}`);
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
