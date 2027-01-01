// The light-import guard of code/shells/light-imports.test.ts for the Code route modules (RTMD-C-002.10 safety net).
// That suite's HEAVY_SOURCES names code/code-routes.ts, which is only reached through server.ts's dynamic import() so
// pi stays out of the main and Android bundles. The Code routes now live under code/routes/ as well, and they import
// the Code session and pi as the entry point did: a light root that reaches one of them statically pulls pi in the
// same way. These tests walk the same static import graph from the same light roots to code/routes/*.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { SRC } from './test-support/source-probe'
import { firstForbiddenChain } from './test-support/static-imports'

/** The light roots of code/shells/light-imports.test.ts: reached from boot, settings and routines. */
const LIGHT_ROOTS = [
  ...['types', 'gates', 'shell-ref', 'detect-windows', 'detect-posix', 'custom-path', 'catalog', 'wsl-reaper', 'session-release'].map((name) => `code/shells/${name}.ts`),
  'boot.ts',
  'deps.ts',
  'config/config.ts',
  'config/settings-schema.ts',
  'api/settings-routes.ts',
  'routines/code-runner.ts',
]

const CODE_ROUTE_MODULE = /^code\/routes\/[^/]+\.ts$/

test('RTMD-C-002.10 light imports: the walker reaches the Code route modules from the Code entry point (positive control)', () => {
  const chain = firstForbiddenChain('code/code-routes.ts', (target) => CODE_ROUTE_MODULE.test(target))
  assert.ok(chain, 'the walker did not reach code/routes/ from code/code-routes.ts, so it cannot be trusted')
})

for (const root of LIGHT_ROOTS) {
  test(`RTMD-C-002.10 light imports: ${root} reaches no Code route module under code/routes/ through static imports`, () => {
    assert.ok(existsSync(join(SRC, root)), `${root} is missing; update LIGHT_ROOTS`)
    const chain = firstForbiddenChain(root, (target) => CODE_ROUTE_MODULE.test(target))
    assert.equal(chain, undefined, `static import chain: ${chain?.join(' -> ')}`)
  })
}
