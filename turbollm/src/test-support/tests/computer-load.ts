// Loads a Computer module and the approved vectors when a test asks, so each test fails or skips on its own.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

/** src/computer/<name>.ts. */
export async function loadComputer(name: string): Promise<any> {
  return import(new URL(`../../computer/${name}.ts`, import.meta.url).href)
}

const VECTORS = ['docs', 'dexter-specs', 'computer-use', 'browser-agent', 'validation', 'vectors']

/** The specs are private and not part of the repository: found above this file in the owner's checkout. */
function vectorsDir(): string | null {
  for (let dir = HERE; ; dir = dirname(dir)) {
    const candidate = join(dir, ...VECTORS)
    if (existsSync(candidate)) return candidate
    if (dirname(dir) === dir) return null
  }
}

export interface VectorCase {
  id: string
  note: string
  input: any
  expect: any
}

export const vectorsMissing = vectorsDir() === null
  ? 'docs/dexter-specs is not above this checkout (private specs), so the vectors cannot be read'
  : false

export function vectors(name: string): VectorCase[] {
  const dir = vectorsDir()
  if (!dir) return []
  return JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')).cases
}
