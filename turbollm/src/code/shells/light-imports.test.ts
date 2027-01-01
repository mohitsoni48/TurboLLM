// Keeps pi out of the daemon's main bundle and the Android bundle (rule G-3, ADR-491). pi's `\p{...}` regexes abort
// nodejs-mobile at launch, so code-routes.ts is its own tsup entry and is only reached through server.ts's dynamic
// import(). The shell catalog, the WSL reaper and session release are reached from boot, settings and routines, so
// they must never statically import a launcher, describe, resolve-session, robust-bash, the Code session or routes,
// or pi itself, directly or through any chain of relative imports. `import type` is erased and is not followed.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { test } from 'node:test'

const SRC = resolve(import.meta.dirname, '../..')

const LIGHT_ROOTS = [
  ...['types', 'gates', 'shell-ref', 'detect-windows', 'detect-posix', 'custom-path', 'catalog', 'wsl-reaper', 'session-release']
    .map((name) => `code/shells/${name}.ts`),
  'boot.ts',
  'deps.ts',
  'config/config.ts',
  'config/settings-schema.ts',
  'api/settings-routes.ts',
  'routines/code-runner.ts',
]

const HEAVY_SOURCES = [
  /^code\/shells\/launch[^/]*\.ts$/,
  /^code\/shells\/describe\.ts$/,
  /^code\/shells\/resolve-session\.ts$/,
  /^code\/robust-bash\.ts$/,
  /^code\/code-session\.ts$/,
  /^code\/code-routes\.ts$/,
]
const PI_PACKAGE_PREFIX = '@earendil-works/'

/** `import … from '…'`, `import '…'` and `export … from '…'`, not `import type` or `export type`. The clause is
 *  limited to identifiers, braces, commas, `*` and whitespace, so a ` from '…'` inside code or a string never counts. */
const STATIC_IMPORT = /^[ \t]*(?:import|export)[ \t]+(?!type[\s{])(?:[\w$*{},\s]*?\bfrom[ \t]*)?['"]([^'"]+)['"]/gm

test('the import walker finds pi from the Code session (positive control)', () => {
  const chain = firstHeavyChain('code/code-session.ts', isPiPackage)
  assert.ok(chain, 'the walker did not reach @earendil-works/ from code-session.ts, so it cannot be trusted')
})

for (const root of LIGHT_ROOTS) {
  test(`${root} reaches no launcher, Code session or pi module through static imports`, () => {
    assert.ok(existsSync(join(SRC, root)), `${root} is missing; update LIGHT_ROOTS`)
    const chain = firstHeavyChain(root, (target) => isPiPackage(target) || isHeavySource(target))
    assert.equal(chain, undefined, `static import chain: ${chain?.join(' -> ')}`)
  })
}

/** Breadth-first over static imports from `root`; the chain from `root` to the first target that `isForbidden`
 *  accepts, or undefined when none is reachable. */
function firstHeavyChain(root: string, isForbidden: (target: string) => boolean): string[] | undefined {
  const cameFrom = new Map<string, string | undefined>([[root, undefined]])
  const queue = [root]
  while (queue.length > 0) {
    const file = queue.shift() as string
    for (const target of staticImportsOf(file)) {
      if (cameFrom.has(target)) continue
      cameFrom.set(target, file)
      if (isForbidden(target)) return chainTo(target, cameFrom)
      if (target.endsWith('.ts')) queue.push(target)
    }
  }
  return undefined
}

function chainTo(target: string, cameFrom: Map<string, string | undefined>): string[] {
  const chain: string[] = []
  for (let step: string | undefined = target; step !== undefined; step = cameFrom.get(step)) chain.unshift(step)
  return chain
}

/** The module's static import targets: a src-relative `.ts` path for a relative specifier, the bare specifier
 *  otherwise. */
function staticImportsOf(file: string): string[] {
  const source = readFileSync(join(SRC, file), 'utf8')
  return [...source.matchAll(STATIC_IMPORT)].map(([, specifier]) =>
    specifier.startsWith('.') ? resolveRelative(file, specifier) : specifier,
  )
}

function resolveRelative(fromFile: string, specifier: string): string {
  const base = join(SRC, dirname(fromFile), specifier.replace(/\.(js|ts|mjs)$/, ''))
  // A JSON import is data: it is found, and not walked.
  const candidates = specifier.endsWith('.json') ? [base] : [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]
  const found = candidates.find((candidate) => existsSync(candidate))
  assert.ok(found, `cannot resolve ${specifier} from ${fromFile}`)
  return relative(SRC, found).split(sep).join('/')
}

function isPiPackage(target: string): boolean {
  return target.startsWith(PI_PACKAGE_PREFIX)
}

function isHeavySource(target: string): boolean {
  return HEAVY_SOURCES.some((pattern) => pattern.test(target))
}
