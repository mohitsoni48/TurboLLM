// Chat exports with and without generated media (MGGL-C-030-036, MGGL-C-105): the plan the dialog shows, the export
// address, and the export a transfer token streams. A with-media export is one stored zip archive, the chat file
// first, of exactly the size the plan stated; the items it writes are pinned while it streams, so a delete meanwhile
// cannot take a file out from under it (MGGL-C-034.2). Every export is held to the import limits (SF-6).
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import type { Conversation, ConversationStore, Message } from '../../../chat/db'
import type { ExportDecision, ExportPlan } from '../../../contract/media-gallery'
import { exportPlan } from '../domain/export-plan'
import { GALLERY_VALUES } from '../domain/gallery-values'
import { localDate } from '../domain/time-zone'
import type { GalleryLog } from '../gallery-log'
import { layoutArchive } from '../zip/zip-layout'
import { archiveStream, type EntrySource } from '../zip/zip-writer'
import { type ArchivedItem, buildChatFile, type ChatFile, type ChatFileSources, type ExportForm, type SnapshotContext } from './chat-file'

export const CHAT_ENTRY = 'chat.turbollm-chat.json'

export interface ExportSources extends ChatFileSources {
  db: ConversationStore
  log: GalleryLog
}

export type ExportCheck = { kind: 'allowed'; plan: ExportPlan; file: ChatFile } | { kind: 'refused'; plan: ExportPlan }

export interface ExportStream {
  fileName: string
  contentType: string
  bytes: number
  body: Readable
}

export class ChatExports {
  constructor(private readonly sources: ExportSources) {}

  conversation(id: string): (Conversation & { messages: Message[] }) | null {
    return this.sources.db.getConversation(id, true) as (Conversation & { messages: Message[] }) | null
  }

  /** The chat file of the text-only form, for the existing export route (MGGL-C-031). */
  async textFile(conversation: Conversation & { messages: Message[] }, context: SnapshotContext): Promise<Buffer> {
    return (await buildChatFile(this.sources, conversation, 'text', context)).json
  }

  /** What a with-media export would hold and whether it may start (MGGL-C-030); `machine` when the host is out of reach. */
  async plan(conversation: Conversation & { messages: Message[] }, context: SnapshotContext): Promise<ExportCheck> {
    const unreachable = await this.hostOutOfReach(conversation, context)
    if (unreachable) return { kind: 'refused', plan: planAnswer(0, 0, 0, null, 'host_unreachable', unreachable) }
    const file = await buildChatFile(this.sources, conversation, 'media', context)
    const items = file.referenced.map(({ item, deleted }) => ({ bytes: item.bytes, job: 'done', deleted, shown_branch: true }))
    const archiveBytes = file.archived.length > 0 ? archiveLayout(file).total : null
    const counted = exportPlan({ items, archive_bytes: archiveBytes })
    const decision: ExportDecision = counted.option === 'no_media' ? 'no_media' : counted.decision === 'too_large' ? 'too_large' : 'allowed'
    const plan = planAnswer(counted.files, counted.bytes, counted.entries, archiveBytes, decision)
    return decision === 'allowed' ? { kind: 'allowed', plan, file } : { kind: 'refused', plan }
  }

  /** The export a token names, built now. */
  async stream(conversation: Conversation & { messages: Message[] }, form: ExportForm, tz: string, context: SnapshotContext): Promise<ExportStream | null> {
    const name = exportName(conversation.title, tz, Date.parse(context.exportedAt))
    if (form === 'text') {
      const file = await buildChatFile(this.sources, conversation, 'text', context)
      this.sources.log.exported(conversation.id, 'text', 0, 0, 'ok')
      return { fileName: `${name}.turbollm-chat.json`, contentType: 'application/json', bytes: file.json.length, body: Readable.from([file.json]) }
    }
    const check = await this.plan(conversation, context)
    if (check.kind !== 'allowed') return null
    const layout = archiveLayout(check.file)
    const release = this.sources.store.pins.pin(check.file.archived.map((archived) => archived.item.id))
    const sources: EntrySource[] = [{ open: () => [check.file.json] }, ...check.file.archived.map((archived) => this.entrySource(archived))]
    const body = archiveStream(layout, sources, new Date(context.exportedAt))
    const files = check.file.archived.length
    const bytes = check.file.archived.reduce((sum, archived) => sum + archived.item.bytes, 0)
    body.once('end', () => this.sources.log.exported(conversation.id, 'media', files, bytes, 'ok'))
    body.once('error', () => this.sources.log.exported(conversation.id, 'media', files, bytes, 'failed'))
    body.once('close', release)
    return { fileName: `${name}.turbollm-chat.zip`, contentType: 'application/zip', bytes: layout.total, body }
  }

  private entrySource(archived: ArchivedItem): EntrySource {
    const { store, forwarded } = this.sources
    return {
      open: async () => {
        const path = store.storedPath(archived.item.id)
        if (path) return createReadStream(path)
        const read = forwarded ? await forwarded.file(archived.item.id, AbortSignal.timeout(30 * 60_000)) : null
        if (read?.kind !== 'ok') throw new Error(`the file of ${archived.item.id} cannot be read`)
        return read.value
      },
    }
  }

  /** On a forwarding device, the media host's machine name when the export needs it and it cannot be reached. */
  private async hostOutOfReach(conversation: Conversation & { messages: Message[] }, context: SnapshotContext): Promise<string | null> {
    const forwarded = this.sources.forwarded
    if (!forwarded) return null
    const file = await buildChatFile({ ...this.sources, forwarded: null }, conversation, 'text', context)
    const onHost = file.referenced.find(({ item, deleted }) => !deleted && forwarded.isOnHost(item.id))
    if (!onHost) return null
    const reach = await forwarded.reachable(onHost.item.id)
    return reach.kind === 'host_unreachable' || reach.kind === 'forward_forbidden' ? reach.machine : null
  }
}

function archiveLayout(file: ChatFile) {
  return layoutArchive([{ name: CHAT_ENTRY, bytes: file.json.length }, ...file.archived.map((archived) => ({ name: archived.entry, bytes: archived.item.bytes }))])
}

function planAnswer(files: number, bytes: number, entries: number, archiveBytes: number | null, decision: ExportDecision, machine?: string): ExportPlan {
  const limits = { max_bytes: GALLERY_VALUES.importMaxBytes, max_entries: GALLERY_VALUES.importMaxEntries }
  return {
    files,
    bytes,
    entries,
    archive_bytes: archiveBytes,
    decision,
    ...(machine ? { machine } : {}),
    ...limits,
    ...(decision === 'too_large' ? { limits: { bytes: limits.max_bytes, entries: limits.max_entries } } : {}),
  } as ExportPlan
}

/** `{title}-{yyyy-MM-dd}` with the local date in the page's time zone (SB-21), the title cleaned as before. */
export function exportName(title: string, tz: string, at: number): string {
  const safeTitle = title.replace(/[^a-zA-Z0-9 _-]/g, '').trim().replace(/\s+/g, '-') || 'chat'
  return `${safeTitle}-${localDate(tz, at)}`
}
