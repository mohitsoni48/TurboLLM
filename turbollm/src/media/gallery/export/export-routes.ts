// The export routes (plan section 5, MGGL-C-030-036, MGGL-C-010.2): the plan of a with-media export, the export
// address in either form, and the export a transfer token streams. With media needs `media:generate`; text-only does
// not. A forwarding device refuses a with-media export while its media host is out of reach.
import type { Context, Hono } from 'hono'
import { Readable } from 'node:stream'
import type { Deps } from '../../../deps'
import type { ExportAddressRequest, TransferAddress } from '../../../contract/media-gallery'
import { hostUnreachable } from '../../http/host-media'
import { denied, notFound } from '../../http/route-access'
import { noMedia, tooLarge } from '../gallery-refusals'
import type { TransferTarget, TransferTokens } from '../transfer/transfer-tokens'
import { TRANSFER_PATH, type GalleryMount } from '../transfer/media-transfer-routes'
import { GALLERY_VALUES } from '../domain/gallery-values'
import type { SnapshotContext } from './chat-file'
import type { ChatExports } from './chat-exports'

const CONVERSATIONS = '/api/v1/conversations'

export function registerExportRoutes(app: Hono, d: Deps, exports: ChatExports, tokens: TransferTokens, mount: GalleryMount): void {
  app.get(`${CONVERSATIONS}/:id/export-plan`, async (c) => {
    const conversation = exports.conversation(c.req.param('id'))
    if (!conversation) return notFound(c)
    if (denied(c, mount.credentialOf(c), 'media_list')) return c.json({ files: 0, bytes: 0, entries: 0, archive_bytes: null, decision: 'permission_denied', max_bytes: GALLERY_VALUES.importMaxBytes, max_entries: GALLERY_VALUES.importMaxEntries })
    return c.json((await exports.plan(conversation, snapshotContext(d))).plan)
  })

  app.post(`${CONVERSATIONS}/:id/export-address`, async (c) => {
    const conversation = exports.conversation(c.req.param('id'))
    if (!conversation) return notFound(c)
    const body = await exportRequest(c)
    if (body.include_media) {
      const refusal = denied(c, mount.credentialOf(c), 'media_list') ?? (await withMediaRefusal(c, exports, conversation, d))
      if (refusal) return refusal
    }
    const issued = tokens.issue({ kind: 'export', conversationId: conversation.id, includeMedia: body.include_media, tz: body.tz }, mount.keyIdOf(c))
    const answer: TransferAddress = { url: `${TRANSFER_PATH}/${issued.token}`, expires_at: issued.expiresAt }
    return c.json(answer)
  })
}

/** Streams the export a transfer token names; 404 with no body when it can no longer be made. */
export async function serveExport(c: Context, d: Deps, exports: ChatExports, target: Extract<TransferTarget, { kind: 'export' }>): Promise<Response> {
  const conversation = exports.conversation(target.conversationId)
  if (!conversation) return c.body(null, 404)
  const stream = await exports.stream(conversation, target.includeMedia ? 'media' : 'text', target.tz, snapshotContext(d))
  if (!stream) return c.body(null, 404)
  return c.body(Readable.toWeb(stream.body) as ReadableStream<Uint8Array>, 200, {
    'content-type': stream.contentType,
    'content-length': String(stream.bytes),
    'content-disposition': `attachment; filename="${stream.fileName}"`,
    'cache-control': 'no-store',
  })
}

/** The refusal of a with-media export the plan does not allow, or null. */
async function withMediaRefusal(c: Context, exports: ChatExports, conversation: NonNullable<ReturnType<ChatExports['conversation']>>, d: Deps): Promise<Response | null> {
  const check = await exports.plan(conversation, snapshotContext(d))
  const plan = check.plan
  if (plan.decision === 'allowed') return null
  if (plan.decision === 'host_unreachable') return hostUnreachable(c, plan.machine ?? '')
  if (plan.decision === 'too_large') return tooLarge(c)
  return noMedia(c)
}

async function exportRequest(c: Context): Promise<ExportAddressRequest> {
  const body = (await c.req.json().catch(() => null)) as { include_media?: unknown; tz?: unknown } | null
  return { include_media: body?.include_media === true, tz: typeof body?.tz === 'string' && body.tz !== '' ? body.tz : 'UTC' }
}

export function snapshotContext(d: Deps): SnapshotContext {
  return { config: d.store.snapshot(), version: d.version, exportedAt: new Date().toISOString() }
}

