// The static import graph of turbollm/src, walked the way code/shells/light-imports.test.ts walks it: relative
// `import … from`, `import '…'` and `export … from` are followed, `import type` and `export type` are erased and are
// not. Paths are relative to turbollm/src.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { SRC } from './source-probe'

/** The clause is limited to identifiers, braces, commas, `*` and whitespace, so a ` from '…'` inside code or a string
 *  never counts. */
const STATIC_IMPORT = /^[ \t]*(?:import|export)[ \t]+(?!type[\s{])(?:[\w$*{},\s]*?\bfrom[ \t]*)?['"]([^'"]+)['"]/gm
const SOURCE_FILE = /\.tsx?$/

/** Breadth-first over static imports from `root`: the chain from `root` to the first target `isForbidden` accepts, or
 *  undefined when none is reachable. */
export function firstForbiddenChain(root: string, isForbidden: (target: string) => boolean): string[] | undefined {
  const cameFrom = new Map<string, string | undefined>([[root, undefined]])
  const queue = [root]
  while (queue.length > 0) {
    const file = queue.shift() as string
    for (const target of staticImportsOf(file)) {
      if (cameFrom.has(target)) continue
      cameFrom.set(target, file)
      if (isForbidden(target)) return chainTo(target, cameFrom)
      if (SOURCE_FILE.test(target)) queue.push(target)
    }
  }
  return undefined
}

function chainTo(target: string, cameFrom: Map<string, string | undefined>): string[] {
  const chain: string[] = []
  for (let step: string | undefined = target; step !== undefined; step = cameFrom.get(step)) chain.unshift(step)
  return chain
}

/** The module's static import targets: a src-relative path for a relative specifier, the bare specifier otherwise. */
function staticImportsOf(file: string): string[] {
  const source = readFileSync(join(SRC, file), 'utf8')
  return [...source.matchAll(STATIC_IMPORT)].map(([, specifier]) => (specifier.startsWith('.') ? resolveRelative(file, specifier) : specifier))
}

/** A data import (`./manifest/default-workflows.json`) resolves to itself; a module specifier to its `.ts`, `.tsx` or
 *  `index.ts`. */
function resolveRelative(fromFile: string, specifier: string): string {
  const exact = join(SRC, dirname(fromFile), specifier)
  const base = exact.replace(/\.(js|ts|mjs)$/, '')
  const candidates = [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), exact]
  const found = candidates.find((candidate) => existsSync(candidate))
  assert.ok(found, `cannot resolve ${specifier} from ${fromFile}`)
  return relative(SRC, found).split(sep).join('/')
}
