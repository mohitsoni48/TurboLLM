#!/usr/bin/env node
// Prints core-build.yml's node-addon matrix as a `matrix=<json>` line for $GITHUB_OUTPUT: every npm target, or only the
// ones a PR's test jobs load, off macOS (--pr-checks) or on it (--pr-checks-macos). targets.mjs is the one table of all.
// Usage: node core/scripts/ci-matrix.mjs [--pr-checks | --pr-checks-macos]
import { parseArgs } from 'node:util'
import { MACOS_PR_CHECK_TARGETS, NPM_TARGETS, PR_CHECK_TARGETS, nodeAddonMatrix } from './targets.mjs'

const { values } = parseArgs({
  options: { 'pr-checks': { type: 'boolean' }, 'pr-checks-macos': { type: 'boolean' } },
})
console.log(`matrix=${JSON.stringify(nodeAddonMatrix(targetsToBuild()))}`)

function targetsToBuild() {
  if (values['pr-checks-macos']) return targetsNamed(MACOS_PR_CHECK_TARGETS)
  if (values['pr-checks']) return targetsNamed(PR_CHECK_TARGETS)
  return NPM_TARGETS
}

function targetsNamed(suffixes) {
  return NPM_TARGETS.filter((target) => suffixes.includes(target.suffix))
}
