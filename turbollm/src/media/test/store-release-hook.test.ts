// inspect:mgen-release-has-no-reference-hook (checks.md): the test-only reference hook of MGEN-C-115 exists in the
// test build and nowhere in the release build. The release daemon is bundled here the way tsup.config.ts bundles it
// (its entries and externals, one esbuild pass, node_modules left out to keep it fast), and every input and output of
// that bundle is searched for the hook's module and function names; the started daemon's routes are listed too.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { tmpDir } from '../../test-support/tmp'
import { bootMediaDaemon } from './test-support/media-daemon'
import { REFERENCE_HOOK } from './test-support/references'
import { srcPath } from './test-support/seam'

const HOOK_NAMES = ['test-reference-hook', 'addReferencingMessage', 'copyReferencingMessage']

interface ReleaseConfig {
  entry: Record<string, string>
  external: string[]
}

async function releaseBundle(): Promise<{ inputs: string[]; outputs: string[] }> {
  const root = srcPath('..')
  const config = ((await import(pathToFileURL(join(root, 'tsup.config.ts')).href)) as { default: ReleaseConfig }).default
  const entryPoints = Object.fromEntries(Object.entries(config.entry).map(([name, path]) => [name, join(root, path)]))
  const result = await build({
    entryPoints,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    splitting: true,
    outdir: tmpDir('mgen-release-'),
    write: false,
    metafile: true,
    packages: 'external',
    external: config.external,
    logLevel: 'silent',
  })
  return { inputs: Object.keys(result.metafile.inputs), outputs: result.outputFiles.map((file) => file.text) }
}

test('MGEN-C-053.11 the release build contains no test-only reference hook: no module, code path or route of it', async (t) => {
  assert.ok(existsSync(srcPath(REFERENCE_HOOK)), `control: the test build has the hook turbollm/src/${REFERENCE_HOOK}`)
  const bundle = await releaseBundle()
  assert.ok(bundle.inputs.some((input) => input.endsWith('src/cli.ts')), 'control: the bundle holds the daemon')
  assert.deepEqual(bundle.inputs.filter((input) => input.includes('test-reference-hook')), [], 'no release input is the hook module')
  assert.deepEqual(HOOK_NAMES.filter((name) => bundle.outputs.some((text) => text.includes(name))), [], 'no release output names the hook')

  const daemon = await bootMediaDaemon()
  t.after(() => daemon.stop())
  const routes = (daemon.app as unknown as { routes: { method: string; path: string }[] }).routes
  assert.deepEqual(routes.filter((route) => /test[-_]?reference/i.test(route.path)).map((route) => `${route.method} ${route.path}`), [], 'the daemon answers no hook route')
})
