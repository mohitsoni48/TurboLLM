#!/usr/bin/env node
// Prints core-build.yml's node-addon matrix as a `matrix=<json>` line for $GITHUB_OUTPUT: every npm target, or with
// --pr-checks only the ones a PR's test jobs load (targets.mjs is the one table of both).
// Usage: node core/scripts/ci-matrix.mjs [--pr-checks]
import { parseArgs } from 'node:util'
import { NPM_TARGETS, PR_CHECK_TARGETS, nodeAddonMatrix } from './targets.mjs'

const { values } = parseArgs({ options: { 'pr-checks': { type: 'boolean', default: false } } })
const targets = values['pr-checks'] ? NPM_TARGETS.filter((t) => PR_CHECK_TARGETS.includes(t.suffix)) : NPM_TARGETS
console.log(`matrix=${JSON.stringify(nodeAddonMatrix(targets))}`)
