import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { customFindings } from './rules.mjs'

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const CONFIG = 'biome.dexter.jsonc'
const BIOME = resolve(ROOT, 'turbollm/node_modules/@biomejs/biome/bin/biome')
const BATCH = 150

export const toPosix = (path) => path.split(sep).join('/')

// `files` are paths relative to `base`; findings carry the same paths.
export function lintFiles(files, base = ROOT) {
  const custom = files.flatMap((file) => customFindings(file, readFileSync(resolve(base, file), 'utf8')))
  const biome = []
  for (let start = 0; start < files.length; start += BATCH) biome.push(...runBiome(files.slice(start, start + BATCH), base))
  return [...biome, ...custom]
}

// The configuration is turbollm/biome.dexter.jsonc (the rule tests copy it next to their examples).
// Biome scans its working directory for configuration files and refuses the repository root, which holds other
// checkouts' copies; repository files are therefore linted from turbollm/.
function runBiome(files, base) {
  const cwd = base === ROOT ? resolve(ROOT, 'turbollm') : base
  const paths = files.map((file) => toPosix(relative(cwd, resolve(base, file))))
  const run = spawnSync(process.execPath, [BIOME, 'lint', `--config-path=${resolve(cwd, CONFIG)}`, '--reporter=json',
    '--max-diagnostics=none', ...paths], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (run.error || !run.stdout.trim().startsWith('{')) {
    throw new Error(`Biome did not run: ${run.error?.message ?? run.stderr}`)
  }
  return JSON.parse(run.stdout).diagnostics.map((diagnostic) => {
    const location = diagnostic.location
    if (!location?.path) throw new Error(`Biome reported a problem outside any file: ${diagnostic.message}`)
    return {
      path: toPosix(relative(base, resolve(cwd, location.path))),
      line: location.start?.line ?? 1,
      rule: diagnostic.category ?? 'biome',
      message: diagnostic.message,
    }
  })
}
