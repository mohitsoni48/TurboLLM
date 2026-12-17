#!/usr/bin/env node
// Names the GitHub release that holds a CI-built Android engine, and decides whether to build and upload (ADR-496, source moved to the fork by ADR-498).
//   node android/scripts/engine-release-name.mjs name --pin <pin.json> --patches-dir <dir> --kind vulkan|cpu
//   node android/scripts/engine-release-name.mjs plan --pin-sha256 <hex|null> --existing-sha256 <hex|''>
//   node android/scripts/engine-release-name.mjs verify-upload --pin-sha256 <hex|null> --built-sha256 <hex>
//
// The release name carries the source commit AND a hash of the patch set, so changing a patch gives a new release
// instead of overwriting the asset an earlier pin points at:
//   android-engine-<sha12>-p<8 hex>      (Vulkan)      android-cpu-engine-<sha12>-p<8 hex>      (CPU)
// The 8 hex are the start of sha256 over the patch files' bytes, concatenated in the pin's list order (no patches, the
// normal case: e3b0c442, the hash of nothing).
// `plan` and `verify-upload` print `action=<skip|build|upload|refuse>` and `message=...` lines and exit 1 on refuse.
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PREFIXES = { vulkan: 'android-engine', cpu: 'android-cpu-engine' }
const COMMIT_PATTERN = /^[0-9a-f]{40}$/

export function patchSetHash(patchContents) {
  return createHash('sha256').update(Buffer.concat(patchContents)).digest('hex').slice(0, 8)
}

export function releaseName({ kind, commit, patches }) {
  const prefix = PREFIXES[kind]
  if (!prefix) throw new Error(`kind must be one of ${Object.keys(PREFIXES).join(', ')}, got "${kind}"`)
  if (typeof commit !== 'string' || !COMMIT_PATTERN.test(commit)) throw new Error('commit must be 40 lowercase hex characters')
  return `${prefix}-${commit.slice(0, 12)}-p${patchSetHash(patches)}`
}

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()

/**
 * Before building. A non-null pin value is the sha256 every consumer verifies, so an existing asset with another
 * hash is never replaced (no --clobber): it is an error someone has to look at.
 */
export function decideBeforeBuild({ pinSha256, existingSha256 }) {
  if (pinSha256 === null) return { action: 'build', message: 'the pin has no sha256 yet; building (an existing unpinned asset may be replaced)' }
  if (existingSha256 === null) return { action: 'build', message: 'the release has no asset yet; building' }
  if (same(pinSha256, existingSha256)) return { action: 'skip', message: 'the release already holds the pinned asset; nothing to build' }
  return {
    action: 'refuse',
    message: `the release holds ${existingSha256} but the pin says ${pinSha256}; refusing to overwrite (no --clobber). Change a patch or the commit to get a new release name.`,
  }
}

/** After building: a result that differs from a non-null pin is not uploaded. */
export function decideUpload({ pinSha256, builtSha256 }) {
  if (pinSha256 === null || same(pinSha256, builtSha256)) return { action: 'upload', message: 'uploading' }
  return { action: 'refuse', message: `the build produced ${builtSha256} but the pin says ${pinSha256}; not uploading (a pinned value is never overwritten)` }
}

function readOptions(argv) {
  const options = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`bad argument ${argv[i]}`)
    options[argv[i].slice(2)] = argv[i + 1]
  }
  return options
}

const nullable = (value) => (value === undefined || value === '' || value === 'null' ? null : value)

export function main(argv, print = console.log) {
  const [command, ...rest] = argv
  const options = readOptions(rest)
  if (command === 'name') {
    const pin = JSON.parse(readFileSync(options.pin, 'utf8'))
    const patches = (pin.patches ?? []).map((file) => readFileSync(join(options['patches-dir'], file)))
    print(releaseName({ kind: options.kind, commit: pin.commit, patches }))
    return 0
  }
  if (command === 'plan' || command === 'verify-upload') {
    const pinSha256 = nullable(options['pin-sha256'])
    const decision = command === 'plan'
      ? decideBeforeBuild({ pinSha256, existingSha256: nullable(options['existing-sha256']) })
      : decideUpload({ pinSha256, builtSha256: options['built-sha256'] })
    print(`action=${decision.action}`)
    print(`message=${decision.message}`)
    return decision.action === 'refuse' ? 1 : 0
  }
  throw new Error('usage: engine-release-name.mjs <name|plan|verify-upload> ...')
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  }
}
