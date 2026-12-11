#!/usr/bin/env node
// The upload job's second used-code gate: the code picked at the start of the run must still be above
// every code Play holds now (a beta upload can land during the 40+ minute build).
// Usage: node check-version-code.mjs --code <n> --used <codes.json>   (codes.json is `play-release.mjs used-codes` output)
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { usedCodeConflict } from './version-code.mjs';

export function checkVersionCode(code, usedCodes) {
  const conflict = usedCodeConflict(code, usedCodes);
  return conflict === null ? null : `version code ${code} is not above the code ${conflict} Play already holds; re-run the workflow to pick a fresh one`;
}

// `play-release.mjs used-codes` prints {ok, usedCodes: [...]}; a bare array is accepted too.
export const usedCodesOf = (parsed) => (Array.isArray(parsed) ? parsed : parsed.usedCodes);

export function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--code') options.code = Number(argv[i + 1]);
    else if (argv[i] === '--used') options.used = argv[i + 1];
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!Number.isInteger(options.code)) throw new Error('missing or invalid --code');
  if (!options.used) throw new Error('missing --used');
  return options;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const { code, used } = parseArgs(process.argv.slice(2));
    const failure = checkVersionCode(code, usedCodesOf(JSON.parse(readFileSync(used, 'utf8'))));
    if (failure) {
      console.error(`::error::${failure}`);
      process.exitCode = 1;
    } else console.log(`ok: ${code} is above every used code`);
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
