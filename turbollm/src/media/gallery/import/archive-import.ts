// Importing a with-media export (MGGL-C-040, MGGL-C-042, MGGL-C-043, MGGL-C-052, MGGL-C-053, MGGL-C-106): the
// archive's directory is checked before anything is unpacked, then each media entry a message refers to is unpacked
// and checked (name, size, content, hash) and registered under its message of the new chat, on this machine or, on a
// forwarding device, on its media host. The chat is written last, in one transaction with the media references, so
// the import lands whole or not at all: a refusal partway deletes what it registered, and a stop partway is undone at
// the next start (import-journal.ts).
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { type ImportedChat, type ImportedDescription, type ImportedMessage, notIncludedPart, readImportFile, writeImportedChat } from '../../../chat/chat-import'
import type { ConversationStore } from '../../../chat/db'
import type { GenerationPart } from '../../../chat/media/domain/generation-part'
import { ForwardRefusal, type ForwardedMedia } from '../../backend/forwarding/forwarded-media'
import type { MediaClock } from '../../clock'
import type { MediaItem } from '../../store/media-repository'
import type { MediaStore } from '../../store/media-store'
import { CHAT_ENTRY, GALLERY_VALUES } from '../domain/gallery-values'
import { archiveRefusal } from '../domain/import-check'
import type { GalleryLog } from '../gallery-log'
import { readDirectory, type ZipEntry, ZipFormatError } from '../zip/zip-reader'
import { readChatEntry } from './chat-entry'
import { type BroughtEntry, EntryImporter } from './entry-import'
import type { ImportJournal } from './import-journal'

export type ArchiveOutcome =
  | { kind: 'imported'; id: string; skipped: number }
  | { kind: 'too_large' }
  | { kind: 'invalid' }
  | { kind: 'forward_refused'; category: string; machine?: string }

/** A test seam that can hold an import after each item it registers (test-support TSUP-C-012): a test orders a stop
 *  against an import in progress with it. A running daemon holds nothing (NO_IMPORT_HOLD). */
export interface ImportHold {
  /** Called once `registered` items of the import are registered; the import goes on when it resolves. */
  afterItem(registered: number): Promise<void>
}

export const NO_IMPORT_HOLD: ImportHold = { afterItem: () => Promise.resolve() }

export interface ArchiveImportParts {
  db: ConversationStore
  store: MediaStore
  forwarded: ForwardedMedia | null
  journal: ImportJournal
  clock: MediaClock
  log: GalleryLog
  /** `<data>/gallery/imports`. */
  tempDir: string
  hold: ImportHold
}

export class ArchiveImports {
  constructor(private readonly parts: ArchiveImportParts) {}

  get tempDir(): string {
    return this.parts.tempDir
  }

  /** Imports the archive at `path` (removed afterwards) for `credential`; `skipMedia` is "Import without media". */
  async importArchive(path: string, fileBytes: number, options: { skipMedia: boolean; credential: string }): Promise<ArchiveOutcome> {
    try {
      const read = await this.readChat(path, fileBytes)
      if (read.kind !== 'chat') return read
      return await this.bring(path, read.chat, read.entries, options)
    } finally {
      await rm(path, { force: true })
    }
  }

  /** Undoes every import a stop interrupted and clears the import folder (boot, MGGL-C-043.2). */
  recover(): void {
    for (const unfinished of this.parts.journal.unfinished()) {
      this.undo(unfinished.mediaIds.map((id) => this.parts.store.get(id)).filter((item) => item !== null))
      this.parts.journal.end(unfinished.importId)
    }
    // An item registered in the moment before its journal row was written has no message either: no chat references
    // it, so it goes too.
    this.parts.forwarded?.followDeleted(this.parts.store.afterChatWrite())
    mkdirSync(this.parts.tempDir, { recursive: true })
    for (const name of readdirSync(this.parts.tempDir)) void rm(join(this.parts.tempDir, name), { force: true, recursive: true })
  }

  private async readChat(path: string, fileBytes: number): Promise<{ kind: 'chat'; chat: ImportedChat; entries: ZipEntry[] } | { kind: 'too_large' } | { kind: 'invalid' }> {
    const entries = await readDirectory(path, fileBytes).catch((error: unknown) => {
      if (error instanceof ZipFormatError) return null
      throw error
    })
    if (!entries) return { kind: 'invalid' }
    const chatEntry = entries.find((entry) => entry.name === CHAT_ENTRY)
    const declared = entries.reduce((sum, entry) => sum + entry.declaredBytes, 0)
    const refusal = archiveRefusal({ file_bytes: fileBytes, signature: 'archive', has_chat_file: Boolean(chatEntry), entry_count: entries.length, declared_total: declared })
    if (refusal) return refusal === 'invalid' ? { kind: 'invalid' } : { kind: 'too_large' }
    const raw = chatEntry ? await readChatEntry(path, chatEntry, GALLERY_VALUES.jsonImportMaxBytes) : null
    const reading = raw === null ? null : readImportFile(raw)
    if (!reading?.ok || !reading.chat.turbollm) return { kind: 'invalid' }
    return { kind: 'chat', chat: reading.chat, entries }
  }

  private async bring(path: string, chat: ImportedChat, entries: ZipEntry[], options: { skipMedia: boolean; credential: string }): Promise<ArchiveOutcome> {
    const references = options.skipMedia ? [] : chat.messages.flatMap((message) => message.media.filter((d) => d.entry && !d.deleted).map((description) => ({ message, description })))
    const refused = references.length > 0 ? await this.forwardRefusal() : null
    if (refused) return refused
    const importId = randomUUID()
    this.parts.journal.begin(importId, this.parts.clock.now())
    const importer = new EntryImporter({ ...this.parts, archive: path, entries, chatId: chat.id, importId, credential: options.credential })
    const brought = new Map<ImportedDescription, BroughtEntry>()
    try {
      for (const reference of references) {
        const outcome = await importer.bring(reference)
        if (outcome.kind === 'unpacked_too_large') return this.abandon(importId, importer.items(), { kind: 'too_large' })
        brought.set(reference.description, outcome)
        await this.parts.hold.afterItem(brought.size)
      }
    } catch (error) {
      if (!(error instanceof ForwardRefusal)) throw error
      return this.abandon(importId, importer.items(), { kind: 'forward_refused', category: error.category, machine: error.machine })
    }
    return this.finish(chat, importId, brought, importer.items())
  }

  private finish(chat: ImportedChat, importId: string, brought: Map<ImportedDescription, BroughtEntry>, items: MediaItem[]): ArchiveOutcome {
    const partsOf = (message: ImportedMessage): GenerationPart[] => message.media.map((description) => partOf(description, brought.get(description)))
    const id = writeImportedChat(this.parts.db, chat, {
      partsOf,
      extra: () => {
        for (const reference of referencesOf(chat, brought)) this.parts.store.repo.addRef(reference.message.id, 'media', reference.item.id)
        this.parts.journal.end(importId)
      },
    })
    for (const item of items) this.parts.store.held.delete(item.id)
    const skipped = chat.messages.reduce((sum, message) => sum + message.media.filter((d) => d.entry && !d.deleted && brought.get(d)?.kind !== 'item').length, 0)
    this.parts.log.imported(id, items.length, skipped, items.reduce((sum, item) => sum + item.bytes, 0), 'ok')
    return { kind: 'imported', id, skipped }
  }

  private async forwardRefusal(): Promise<ArchiveOutcome | null> {
    if (!this.parts.forwarded) return null
    const availability = await this.parts.forwarded.storeAvailability()
    return availability.state === 'ready' ? null : { kind: 'forward_refused', category: availability.state, machine: availability.machine }
  }

  private abandon(importId: string, items: MediaItem[], outcome: ArchiveOutcome): ArchiveOutcome {
    this.undo(items)
    this.parts.journal.end(importId)
    return outcome
  }

  /** Deletes items an unfinished import registered; on a forwarding device the host deletes them when it can. */
  private undo(items: MediaItem[]): void {
    for (const item of items) {
      this.parts.store.held.delete(item.id)
      this.parts.store.delete(item.id, 'by_sweep')
    }
    this.parts.forwarded?.followDeleted(items)
  }
}

function partOf(description: ImportedDescription, brought: BroughtEntry | undefined): GenerationPart {
  if (brought?.kind !== 'item') return notIncludedPart(description)
  const item = brought.item
  const mediaItem = { id: item.id, type: description.type, width: item.width ?? 0, height: item.height ?? 0, durationS: item.durationS }
  return { partId: randomUUID(), origin: 'imported', kind: 'owning', jobId: null, lastState: 'done', requested: { mode: description.mode, prompt: description.prompt }, mediaItems: [mediaItem] }
}

function referencesOf(chat: ImportedChat, brought: Map<ImportedDescription, BroughtEntry>): { message: ImportedMessage; item: MediaItem }[] {
  return chat.messages.flatMap((message) => message.media.flatMap((description) => {
    const outcome = brought.get(description)
    return outcome?.kind === 'item' ? [{ message, item: outcome.item }] : []
  }))
}
