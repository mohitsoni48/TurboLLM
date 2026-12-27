import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isBuiltin } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// The telemetry Worker bundles this folder, and Cloudflare rejects a Worker that imports a Node built-in. One runtime
// import from an event file into the daemon is enough to pull in config.ts and fail the deploy in the middle of a release.
test('the telemetry Worker bundle imports no Node built-ins', async () => {
  const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
  const { metafile } = await build({
    entryPoints: [join(repo, 'telemetry-worker', 'src', 'index.ts')],
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    platform: 'node',
    external: ['cloudflare:*'],
    logLevel: 'silent',
  })
  const builtinImports = Object.entries(metafile.inputs).flatMap(([file, input]) =>
    input.imports.filter((i) => isBuiltin(i.path)).map((i) => `${file} imports ${i.path}`))
  assert.deepEqual(builtinImports, [])
})
