// The parent's `media.added` and `media.deleted` notices of the one event stream (live-events.ts), applied to what open
// galleries and chats show (MGGL-C-005, MGGL-C-101): an added item is read and inserted where it matches, a deleted one
// leaves every list, an open viewer and every chat result showing it are marked deleted, and the storage summary is
// read again once per burst. A snapshot after the stream's first one replaces notices the daemon dropped (SB-19), so
// the loaded range is read again; so are item chats after a chat change.
import type { QueryClient } from '@tanstack/react-query'
import type { GalleryItem, GalleryItemAnswer } from '@contract/media-gallery'
import { deletedRecordOf, isDeletedItem, type LoadedPages, matchesFilters, withChatsResolved, withItemAdded, withItemRemoved } from '../media/gallery/gallery-list'
import { MGEN_STRINGS } from '../media/mgen-strings'
import type { GalleryFilters } from '../media/gallery/filter-state'
import { mgchKeys } from './mgch-stream'
import { readGalleryItem, resolveItemChats } from './mggl-api'
import { filtersOf, keepNoticesApplied, type NoticeLog } from './mggl-notice-log'

export const mgglKeys = {
  items: ['mggl-items'] as const,
  itemsFor: (filters: GalleryFilters) => ['mggl-items', filters.type, filters.chat] as const,
  item: (mediaId: string) => ['mggl-item', mediaId] as const,
  summary: ['mggl-summary'] as const,
  chatOptions: ['mggl-chat-options'] as const,
  viewAddress: (mediaId: string) => ['mggl-view-address', mediaId] as const,
}

/** Notices closer together than this are one burst: the summary and item chats are read once after it. */
const BURST_MS = 250

export interface GalleryNoticeFollower {
  /** Applies one message of the stream; true when it was a gallery notice and needs nothing else. */
  observe(event: string, data: string): boolean
  /** The stream (re)opened: its next snapshot is the one every open sends. */
  opened(): void
  dispose(): void
}

/** Follows the notices of one open stream; its first snapshot is the one every open sends. */
export function followGalleryNotices(qc: QueryClient): GalleryNoticeFollower {
  const bursts = burstTimers()
  const log = keepNoticesApplied(qc)
  let snapshots = 0
  const refreshSummary = () => bursts.after('summary', () => {
    void qc.invalidateQueries({ queryKey: mgglKeys.summary })
    void qc.invalidateQueries({ queryKey: mgglKeys.chatOptions })
  })
  return {
    observe(event, data) {
      if (event === 'media.added' || event === 'media.deleted') {
        applyNotice(qc, log, event, noticeId(data))
        refreshSummary()
        return true
      }
      if (event === 'mgen.snapshot') {
        snapshots++
        if (snapshots > 1) rereadLoaded(qc)
      }
      if (event === 'invalidate' && namesConversations(data)) bursts.after('chats', () => void reresolveChats(qc))
      return false
    },
    opened() {
      snapshots = 0
    },
    dispose() {
      bursts.clear()
      log.dispose()
    },
  }
}

function applyNotice(qc: QueryClient, log: NoticeLog, event: 'media.added' | 'media.deleted', id: string | null): void {
  if (!id) return
  if (event === 'media.added') {
    void addItem(qc, log, id)
    return
  }
  log.deleted(id)
  markDeleted(qc, id)
}

function burstTimers(): { after(name: string, run: () => void): void; clear(): void } {
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  return {
    after(name, run) {
      if (pending.has(name)) return
      pending.set(name, setTimeout(() => {
        pending.delete(name)
        run()
      }, BURST_MS))
    },
    clear() {
      for (const timer of pending.values()) clearTimeout(timer)
      pending.clear()
    },
  }
}

function parsed(data: string): unknown {
  try {
    return JSON.parse(data)
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function noticeId(data: string): string | null {
  const notice = parsed(data) as { id?: unknown } | undefined
  return typeof notice?.id === 'string' ? notice.id : null
}

function namesConversations(data: string): boolean {
  const keys = parsed(data)
  return Array.isArray(keys) && keys.includes('conversations')
}

async function addItem(qc: QueryClient, log: NoticeLog, id: string): Promise<void> {
  let read: GalleryItemAnswer
  try {
    read = await readGalleryItem(id)
  } catch (error) {
    console.warn(`[mggl] the added media item ${id} could not be read`, error)
    return
  }
  if (isDeletedItem(read)) {
    log.deleted(id)
    markDeleted(qc, id)
    return
  }
  const record: GalleryItem = read
  log.added(record)
  for (const [key, data] of qc.getQueriesData<LoadedPages>({ queryKey: mgglKeys.items })) {
    if (data && matchesFilters(record, filtersOf(key))) qc.setQueryData<LoadedPages>(key, withItemAdded(data, record))
  }
  qc.setQueryData<GalleryItemAnswer>(mgglKeys.item(id), record)
}

/** Item `id` gone: out of every list, and marked deleted where a viewer or a chat result shows it. */
export function markDeleted(qc: QueryClient, id: string): void {
  qc.setQueriesData<LoadedPages>({ queryKey: mgglKeys.items }, (data) => (data ? withItemRemoved(data, id) : data))
  qc.setQueryData<GalleryItemAnswer>(mgglKeys.item(id), (item) => (item && !isDeletedItem(item) ? deletedRecordOf(item, MGEN_STRINGS['mgen.media.deleted']) : item))
  qc.setQueryData<{ deleted?: boolean }>(mgchKeys.media(id), (record) => (record ? { ...record, deleted: true } : record))
}

/** Changes fields of item `id`'s record wherever the page holds it: every gallery list, its viewer and its chat
 *  results (media-generation/nsfw-blur's verdict arrives this way). A deleted item's marker is left as it is. */
export function patchMediaRecord(qc: QueryClient, id: string, patch: Partial<GalleryItem>): void {
  const patched = (item: GalleryItem): GalleryItem => (item.id === id ? { ...item, ...patch } : item)
  qc.setQueriesData<LoadedPages>({ queryKey: mgglKeys.items }, (data) =>
    data ? { ...data, pages: data.pages.map((page) => ({ ...page, items: page.items.map(patched) })) } : data,
  )
  qc.setQueryData<GalleryItemAnswer>(mgglKeys.item(id), (item) => (item && !isDeletedItem(item) ? patched(item) : item))
  qc.setQueryData<Record<string, unknown>>(mgchKeys.media(id), (record) => (record && record.deleted !== true ? { ...record, ...patch } : record))
}

function rereadLoaded(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: mgglKeys.items })
  void qc.invalidateQueries({ queryKey: mgglKeys.summary })
}

/** Every listed item's chat read again in one batch, as a chat deleted elsewhere may hand items to another chat. */
async function reresolveChats(qc: QueryClient): Promise<void> {
  const ids = new Set<string>()
  for (const [, data] of qc.getQueriesData<LoadedPages>({ queryKey: mgglKeys.items })) {
    for (const page of data?.pages ?? []) for (const item of page.items) ids.add(item.id)
  }
  void qc.invalidateQueries({ queryKey: mgglKeys.chatOptions })
  if (ids.size === 0) return
  try {
    const resolved = await resolveItemChats([...ids])
    qc.setQueriesData<LoadedPages>({ queryKey: mgglKeys.items }, (data) => (data ? withChatsResolved(data, resolved) : data))
    for (const entry of resolved) {
      qc.setQueryData<GalleryItemAnswer>(mgglKeys.item(entry.id), (item) => (item && !isDeletedItem(item) ? { ...item, chat: entry.chat, referencing_chats: entry.referencing_chats } : item))
    }
  } catch (error) {
    console.warn('[mggl] the chats of the listed media items could not be read again', error)
  }
}
