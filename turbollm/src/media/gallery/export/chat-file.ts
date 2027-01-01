// The chat file of an export in both forms (MGGL-C-031, MGGL-C-032, MGGL-C-033): the existing snapshot
// (chat/chat-export.ts buildSnapshot) of the shown branch, with each message's generated items described in its
// `media` list. The with-media form names each kept item's archive entry, size and SHA-256 and lists the items to
// write; a deleted item is described as deleted and has no file. Uploaded images, voice clips and code tool files are
// never written: the snapshot carries none of them, and its tool calls drop their file references.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { buildSnapshot } from '../../../chat/chat-export'
import type { Conversation, Message } from '../../../chat/db'
import type { Config } from '../../../config/config'
import type { ForwardedMedia } from '../../backend/forwarding/forwarded-media'
import { mediaKind } from '../../domain/content-type'
import type { MediaItem } from '../../store/media-repository'
import type { MediaStore } from '../../store/media-store'
import { type DescribedItem, exportDescriptions } from '../domain/export-descriptions'
import type { GalleryQueries } from '../listing/gallery-queries'

export type ExportForm = 'text' | 'media'

/** One file of a with-media export: the item and its entry name. */
export interface ArchivedItem {
  item: MediaItem
  entry: string
}

export interface ChatFile {
  json: Buffer
  /** The items the with-media form writes, in entry order; empty for the text form. */
  archived: ArchivedItem[]
  /** Every item the shown branch references, deleted or not (the plan counts the kept ones). */
  referenced: { item: MediaItem; deleted: boolean }[]
}

export interface ChatFileSources {
  store: MediaStore
  queries: GalleryQueries
  forwarded: ForwardedMedia | null
}

export interface SnapshotContext {
  config: Config
  version: string
  exportedAt: string
}

export async function buildChatFile(sources: ChatFileSources, conversation: Conversation & { messages: Message[] }, form: ExportForm, context: SnapshotContext): Promise<ChatFile> {
  const messages = conversation.messages
  const refs = sources.queries.itemsOfMessages(messages.map((message) => message.id))
  const perMessage = messages.map((message) => (refs.get(message.id) ?? []).map((id) => sources.store.get(id)).filter((item) => item !== null))
  const deleted = (item: MediaItem) => !sources.store.repo.isLive(item.id)
  if (form === 'media') for (const item of perMessage.flat()) if (!deleted(item)) await ensureHash(sources, item)
  const described = exportDescriptions({
    form,
    messages: messages.map((message, index) => ({ id: message.id, shown_branch: true, items: perMessage[index].map((item) => describedItem(item, deleted(item))) })),
  })
  const snapshot = buildSnapshot(conversation, context.config, context.version, context.exportedAt, 'export') as unknown as { messages: Record<string, unknown>[]; files_included: unknown }
  const archived: ArchivedItem[] = []
  described.messages.forEach((message, index) => {
    if (!message.media) return
    snapshot.messages[index].media = message.media
    message.media.forEach((description, n) => {
      if (description.entry) archived.push({ item: perMessage[index][n], entry: description.entry })
    })
  })
  snapshot.files_included = described.files_included
  const referenced = perMessage.flat().map((item) => ({ item, deleted: deleted(item) }))
  return { json: Buffer.from(JSON.stringify(snapshot, null, 2)), archived, referenced }
}

function describedItem(item: MediaItem, deleted: boolean): DescribedItem {
  return {
    type: mediaKind(item.mediaType),
    mode: item.mode,
    prompt: item.prompt,
    created: new Date(item.createdAt).toISOString(),
    deleted,
    bytes: item.bytes,
    content_type: item.mediaType,
    sha256: item.sha256 ?? null,
  }
}

/** Fills in the SHA-256 of an item stored before hashes were recorded (P2), reading its file once. */
async function ensureHash(sources: ChatFileSources, item: MediaItem): Promise<void> {
  if (item.sha256) return
  const hash = createHash('sha256')
  const local = sources.store.storedPath(item.id)
  if (local) {
    for await (const chunk of createReadStream(local)) hash.update(chunk as Buffer)
  } else if (sources.forwarded?.isOnHost(item.id)) {
    const read = await sources.forwarded.file(item.id, AbortSignal.timeout(30 * 60_000))
    if (read.kind !== 'ok') return
    for await (const chunk of read.value) hash.update(chunk)
  } else return
  item.sha256 = hash.digest('hex')
  sources.store.repo.setSha256(item.id, item.sha256)
}
