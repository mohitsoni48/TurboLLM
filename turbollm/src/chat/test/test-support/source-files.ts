// The daemon's program source as the inspection checks read it: every `.ts` file under `src/` that is not a test, test
// support or a test fixture, with its text.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SRC = fileURLToPath(new URL('../../../', import.meta.url))

function isTestCode(path: string): boolean {
  return /(^|\/)(test|test-support|webdist)\//.test(path) || /\.test\.ts$/.test(path)
}

/** `[path relative to src/, text]` of every program `.ts` file under `src/` (or under `src/<under>`). */
export function programSources(under = ''): [string, string][] {
  const out: [string, string][] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      const rel = relative(SRC, path)
      if (entry.isDirectory()) {
        if (!isTestCode(`${rel}/`) && entry.name !== 'node_modules') walk(path)
        continue
      }
      if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') && !isTestCode(rel)) out.push([rel, readFileSync(path, 'utf8')])
    }
  }
  walk(join(SRC, under))
  return out
}

export function source(relPath: string): string {
  return readFileSync(join(SRC, relPath), 'utf8')
}
