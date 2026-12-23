// The export group: a chat's attachment download, and the chat as a portable JSON snapshot (F-023).
import { readFile } from 'node:fs/promises'
import type { Context, Hono } from 'hono'
import { contentDisposition } from '../../api/http'
import type { Deps } from '../../deps'
import { exportName } from '../../media/gallery/export/chat-exports'
import { downloadFileName, isDownloadAttachmentRef } from '../attachments'
import { buildSnapshot, type ExportFormat } from '../chat-export'
import { chatError, conversationNotFound } from './chat-route-support'

export function registerExportRoutes(app: Hono, d: Deps): void {
  app.get('/api/v1/attachments/:id', (c) => attachment(c, d, c.req.param('id')))
  app.get('/api/v1/conversations/:id/export', (c) => exportConversation(c, d, c.req.param('id')))
}

/** A chat image or voice clip, for the web UI to show or play, under /api/v1 like the conversation that names it. The
 *  id is checked against the one shape the store writes, so it names only a file in the attachments folder; its name
 *  is the hash of its bytes, so it is cacheable for good. A file run_python made for download is only ever a
 *  download, saved under `?name=` (cleaned, with the file's own extension) and sandboxed should a browser render it. */
async function attachment(c: Context, d: Deps, id: string): Promise<Response> {
  const file = d.db.attachments.file(id)
  const bytes = file ? await readFile(file.path).catch(() => null) : null
  if (!file || !bytes) return chatError(c, 404, 'not_found', 'Attachment not found.')
  const download: Record<string, string> = isDownloadAttachmentRef(`attachment:${id}`)
    ? { 'Content-Disposition': contentDisposition(downloadFileName(c.req.query('name') ?? '', id)), 'Content-Security-Policy': 'sandbox' }
    : {}
  return c.body(new Uint8Array(bytes), 200, {
    'Content-Type': file.mime,
    'Cache-Control': 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    ...download,
  })
}

/** GET …/export?format=debug|export. `export` adds a download header and, with media generation, describes the
 *  messages' generated items (MGGL-C-031); the file is named with the local date of the page's time zone (`tz`). */
async function exportConversation(c: Context, d: Deps, convId: string): Promise<Response> {
  const format: ExportFormat = c.req.query('format') === 'export' ? 'export' : 'debug'
  const conv = d.db.getConversation(convId, true)
  if (!conv) return conversationNotFound(c)
  const cfg = d.store.snapshot()
  const exportedAt = new Date().toISOString()
  const full = conv as Parameters<typeof buildSnapshot>[0]
  const exports = d.media?.gallery?.exports
  const json =
    format === 'export' && exports
      ? (await exports.textFile(full, { config: cfg, version: d.version, exportedAt })).toString('utf8')
      : JSON.stringify(buildSnapshot(full, cfg, d.version, exportedAt, format), null, 2)
  if (format === 'export') {
    const tz = c.req.query('tz') || Intl.DateTimeFormat().resolvedOptions().timeZone
    c.header('Content-Disposition', `attachment; filename="${exportName(conv.title, tz, Date.parse(exportedAt))}.turbollm-chat.json"`)
  }
  c.header('Content-Type', 'application/json')
  return c.body(json)
}
