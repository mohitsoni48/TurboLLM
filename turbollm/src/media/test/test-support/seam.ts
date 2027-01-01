// The planned seams of the media generation plan (docs/dexter/media-generation-web-typescript-plan.md), loaded by
// path so a test fails with an assertion that names the missing seam, not with an import error that stops the whole
// file before any test runs.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SRC = fileURLToPath(new URL('../../../', import.meta.url))

/** Absolute path of a module under turbollm/src. */
export function srcPath(relative: string): string {
  return join(SRC, relative)
}

/** Imports the planned module `relative` (under turbollm/src, with its .ts extension), failing the test with a
 *  message naming the seam and the criterion when it does not exist yet. */
export async function loadSeam<T = Record<string, unknown>>(relative: string, criterion: string): Promise<T> {
  const path = srcPath(relative)
  assert.ok(existsSync(path), `${criterion}: the planned seam turbollm/src/${relative} does not exist yet`)
  return (await import(pathToFileURL(path).href)) as T
}

/** The named export of a planned module, asserted to be a function. */
export async function seamFunction<F extends (...args: never[]) => unknown>(
  relative: string,
  name: string,
  criterion: string,
): Promise<F> {
  const mod = await loadSeam<Record<string, unknown>>(relative, criterion)
  const fn = mod[name]
  assert.equal(typeof fn, 'function', `${criterion}: turbollm/src/${relative} has no exported function ${name}`)
  return fn as F
}
