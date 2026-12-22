// The chat import route (F-024, F-036, MGGL-C-040-043, MGGL-C-052, MGGL-C-053; R1 of the media-generation/gallery seam
// plan, moved out of chat-routes.ts): `POST /api/v1/conversations/import` takes a JSON chat file or a with-media
// export archive, told apart by content. `?media=skip` imports an archive without its media ("Import without media").
// A body declared past `value:mggl.import.max_bytes` is refused before any of it is read (SB-13).
import type { Context, Hono } from 'hono'
import type { Deps } from '../deps'
import { MEDIA_CAPABILITY } from '../media/domain/access'
import { GALLERY_VALUES } from '../media/gallery/domain/gallery-values'
import { importForwardRefusal, invalidExport, tooLarge } from '../media/gallery/gallery-refusals'
import type { ArchiveImports } from '../media/gallery/import/archive-import'
import { apiCredential } from '../media/http/credential'
import { refuse } from '../media/http/refusal'
import { readImportFile, writeImportedChat } from './chat-import'
import { readImportBody } from './import-body'

const CAPS = { archiveBytes: GALLERY_VALUES.importMaxBytes, jsonBytes: GALLERY_VALUES.jsonImportMaxBytes }

export function registerChatImportRoutes(app: Hono, d: Deps): void {
  app.post('/api/v1/conversations/import', async (c) => {
    const declared = Number(c.req.header('content-length') ?? '')
    if (Number.isFinite(declared) && declared > CAPS.archiveBytes) return tooLarge(c)
    const imports = d.media?.gallery?.imports ?? null
    const body = await readImportBody(c.req.raw, imports?.tempDir ?? null, CAPS)
    if (body.kind === 'too_large') return tooLarge(c)
    if (body.kind === 'json') return importJson(c, d, body.text)
    if (body.kind === 'archive_unsupported' || !imports) return invalidExport(c)
    return importArchive(c, d, imports, body.path, body.bytes)
  })
}

async function importArchive(c: Context, d: Deps, imports: ArchiveImports, path: string, bytes: number): Promise<Response> {
  const credential = apiCredential(c, d)
  const skipMedia = c.req.query('media') === 'skip'
  if (!skipMedia && credential.grant !== null && !credential.grant.includes(MEDIA_CAPABILITY)) return refuse(c, 'permission_denied', { capability: MEDIA_CAPABILITY })
  const outcome = await imports.importArchive(path, bytes, { skipMedia, credential: credential.identity })
  if (outcome.kind === 'imported') return c.json({ id: outcome.id, skipped: outcome.skipped }, 201)
  if (outcome.kind === 'too_large') return tooLarge(c)
  if (outcome.kind === 'invalid') return invalidExport(c)
  return importForwardRefusal(c, outcome.category, outcome.machine)
}

function importJson(c: Context, d: Deps, text: string): Response {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return invalidFile(c, 'Body must be valid JSON.')
  }
  const reading = readImportFile(raw)
  if (!reading.ok) return invalidFile(c, reading.message)
  const id = writeImportedChat(d.db, reading.chat)
  return c.json({ id, skipped: 0 }, 201)
}

function invalidFile(c: Context, message: string): Response {
  return c.json({ error: { code: 'invalid_file', message } }, 400)
}
