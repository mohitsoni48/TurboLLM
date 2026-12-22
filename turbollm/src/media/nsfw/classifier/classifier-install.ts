// The classifier's install check (MGNB-C-009.4, MGNB-C-012.2, MGNB-C-105): the manifest `<install>/nsfw/classifier.json`
// names the model file beside it and its SHA-256. A missing manifest or model file, a malformed manifest or a checksum
// that does not match makes the classifier unavailable, and nothing is loaded. Only the install directory is read.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { ClassifierManifest } from './classifier-runtime'

export type InstallCheck = { ok: true; manifest: ClassifierManifest; modelPath: string } | { ok: false; reason: string }

export async function checkInstall(installDir: string): Promise<InstallCheck> {
  const dir = join(installDir, 'nsfw')
  const manifest = await readManifest(join(dir, 'classifier.json'))
  if (!manifest) return { ok: false, reason: 'no valid classifier.json' }
  const modelPath = join(dir, manifest.model)
  const digest = await sha256Of(modelPath)
  if (digest === null) return { ok: false, reason: 'the model file is missing' }
  if (digest !== manifest.sha256.toLowerCase()) return { ok: false, reason: 'the model file does not match its checksum' }
  return { ok: true, manifest, modelPath }
}

async function readManifest(path: string): Promise<ClassifierManifest | null> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
  try {
    return validManifest(JSON.parse(text))
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

function validManifest(raw: unknown): ClassifierManifest | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Partial<ClassifierManifest>
  const named = typeof m.version === 'string' && m.version !== '' && typeof m.model === 'string' && m.model !== ''
  // The model must sit beside the manifest: a name with a path in it is refused.
  if (!named || basename(m.model as string) !== m.model || typeof m.sha256 !== 'string') return null
  if (typeof m.input_size !== 'number' || !Number.isInteger(m.input_size) || m.input_size < 1) return null
  if (!m.classes || typeof m.classes !== 'object') return null
  return m as ClassifierManifest
}

async function sha256Of(path: string): Promise<string | null> {
  const hash = createHash('sha256')
  try {
    await pipeline(createReadStream(path), hash)
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
  return hash.digest('hex')
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR'
}
