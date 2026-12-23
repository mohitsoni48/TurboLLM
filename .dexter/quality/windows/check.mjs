// Ratchet: per file and rule, a file may not have more findings than baseline.json records.
//   node check.mjs              every source file in the working tree
//   node check.mjs <files...>   only these (paths relative to the repository root)
//   node check.mjs --write-baseline   once, when the profile is created
// The ratchet lives here because Dexter's own `{files}` ratchet puts every tracked file on one command line,
// which cmd.exe refuses beyond 8191 characters.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { lintFiles, ROOT, toPosix } from './lint.mjs'
import { asPlainText } from './plain-text.mjs'

const BASELINE = new URL('./baseline.json', import.meta.url)
const SOURCE = /^turbollm\/(?:web\/)?src\/(?!webdist\/).*\.(?:[cm]?[jt]s|tsx|jsx)$/
const isSource = (file) => SOURCE.test(file) && !file.endsWith('.d.ts') && existsSync(resolve(ROOT, file))

function workingTreeFiles() {
  const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'turbollm/src', 'turbollm/web/src'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.error?.message ?? listed.stderr}`)
  return listed.stdout.split('\0').filter(Boolean)
}

function countByFileAndRule(findings) {
  const counts = {}
  for (const { path, rule } of findings) {
    counts[path] ??= {}
    counts[path][rule] = (counts[path][rule] ?? 0) + 1
  }
  return counts
}

const sortKeys = (object) => Object.fromEntries(Object.keys(object).sort().map((key) => [key, object[key]]))

const args = process.argv.slice(2)
const writing = args[0] === '--write-baseline'
const requested = writing || args.length === 0 ? workingTreeFiles() : args.map(toPosix)
const files = requested.filter(isSource).sort()
const findings = files.length ? lintFiles(files) : []
const counts = countByFileAndRule(findings)

if (writing) {
  const sorted = sortKeys(Object.fromEntries(Object.entries(counts).map(([path, rules]) => [path, sortKeys(rules)])))
  writeFileSync(BASELINE, `${JSON.stringify(sorted, null, 1)}\n`)
  process.stdout.write(`baseline: ${findings.length} findings in ${Object.keys(sorted).length} of ${files.length} files\n`)
} else {
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'))
  const grown = findings.filter(({ path, rule }) => counts[path][rule] > (baseline[path]?.[rule] ?? 0))
  for (const { path, line, rule, message } of grown) {
    const allowed = baseline[path]?.[rule] ?? 0
    process.stdout.write(asPlainText(`${path}:${line} ${rule} (${counts[path][rule]} now, ${allowed} allowed) ${message}\n`))
  }
  process.exitCode = grown.length ? 1 : 0
}
