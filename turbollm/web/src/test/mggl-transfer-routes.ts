// The chat transfer routes of the web fake daemon (test-support TSUP-C-043.2) on the route table's gallery layer: a
// chat's export plan and export address, the transfer download, and the import, answered as the test scripts them
// (`answerNext`), by default `201 ImportAnswer` with a new empty chat. Export plans come from the one fake media store.
import type { ExportPlan, GalleryRefusal, ImportAnswer, TransferAddress } from '@contract/media-gallery'
import type { FakeDaemonTable, RouteHandler } from './fake-daemon-table'
import type { ConversationWire } from './mgch-chat-daemon'
import { type GalleryRequest, galleryRequest, hostUnreachable, json, type MediaRouteState, PNG_BYTES, permissionDenied, refusal } from './mggl-gallery-routes'
import type { ExportPlanSeed, GalleryItemStore } from './mggl-gallery-store'
import { MGGL_VALUES } from './mggl-spec'

const IMPORT_LIMITS = { max_bytes: MGGL_VALUES.importMaxBytes, max_entries: MGGL_VALUES.importMaxEntries }
const NO_MEDIA_PLAN: ExportPlanSeed = { files: 0, bytes: 0, entries: 1, archive_bytes: null, decision: 'no_media' }

/** The answer to one import: `201 ImportAnswer` or a refusal, in the contract's shapes. */
export interface ImportReply {
  status: number
  body: ImportAnswer | GalleryRefusal
}

export type ImportScript = ImportReply | ((request: GalleryRequest) => ImportReply)

/** The chat daemon's call that stores an imported chat. */
export interface ImportingChat {
  addConversation(id: string, messages: [], extra: Partial<ConversationWire>): unknown
}

export interface TransferRoutes {
  readonly handler: RouteHandler
  /** Queues the answer to the next import. */
  answerNext(script: ImportScript): void
}

export function transferRoutes(table: FakeDaemonTable, store: GalleryItemStore, state: MediaRouteState, chat: ImportingChat): TransferRoutes {
  const scripts: ImportScript[] = []
  let nextImport = 1

  const servedPlan = (chatId: string): ExportPlan => ({ ...IMPORT_LIMITS, ...(store.exportPlans.get(chatId) ?? NO_MEDIA_PLAN) })

  const exportAddress = (chatId: string, body: { include_media?: boolean } | null): Response => {
    const plan = servedPlan(chatId)
    if (body?.include_media) {
      if (!state.mediaAllowed || plan.decision === 'permission_denied') return permissionDenied()
      if (plan.decision === 'too_large') return refusal(413, 'too_large', { code: 'mggl.import.too_large' }, { max_bytes: plan.max_bytes, max_entries: plan.max_entries })
      if (plan.decision === 'host_unreachable') return hostUnreachable(plan.machine ?? 'unknown')
      if (plan.decision === 'no_media') return refusal(409, 'no_media', { code: 'mggl.export.no_media' })
    }
    const address: TransferAddress = { url: `/api/v1/media-transfer/export-${state.nextToken++}`, expires_at: Date.now() + 60_000 }
    return json(200, address)
  }

  const importAnswer = (request: GalleryRequest): Response => {
    const scripted = scripts.shift()
    if (scripted) {
      const answer = typeof scripted === 'function' ? scripted(request) : scripted
      return json(answer.status, answer.body)
    }
    const id = `imported-${nextImport++}`
    chat.addConversation(id, [], { title: `Imported ${id}` })
    const answer: ImportAnswer = { id, skipped: 0 }
    return json(201, answer)
  }

  const handler: RouteHandler = (request) => {
    const { method, path } = request
    if (path.startsWith('/api/v1/media-transfer/')) return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'application/octet-stream' } })
    let m = /^\/api\/v1\/conversations\/([^/]+)\/export-plan$/.exec(path)
    if (m && method === 'GET') return json(200, servedPlan(decodeURIComponent(m[1])))
    m = /^\/api\/v1\/conversations\/([^/]+)\/export-address$/.exec(path)
    if (m && method === 'POST') return exportAddress(decodeURIComponent(m[1]), request.body as { include_media?: boolean } | null)
    if (method === 'POST' && path === '/api/v1/conversations/import') return importAnswer(galleryRequest(table, request.entry))
    return null
  }

  return { handler, answerNext: (script) => void scripts.push(script) }
}
