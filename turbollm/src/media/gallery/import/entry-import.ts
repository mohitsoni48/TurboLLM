// One media entry of an import (MGGL-C-042, MGGL-C-052): found by the name its description gives, checked by name,
// size, content and hash after it is unpacked, then registered under its message of the new chat, here or on the
// media host. A retried upload to the host carries the same request key (MGGL-C-052.4).
import { createReadStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { ImportedDescription, ImportedMessage } from '../../../chat/chat-import'
import type { ForwardedMedia } from '../../backend/forwarding/forwarded-media'
import { MGEN_LIMITS } from '../../domain/values'
import type { MediaItem } from '../../store/media-repository'
import { MediaRejectedError, type MediaStore } from '../../store/media-store'
import { GALLERY_VALUES } from '../domain/gallery-values'
import { entrySkip, isInsideName, type SkipReason } from '../domain/import-check'
import type { ZipEntry } from '../zip/zip-reader'
import { extractEntry } from './entry-extract'
import type { ImportJournal } from './import-journal'

export type BroughtEntry = { kind: 'item'; item: MediaItem } | { kind: 'skipped'; reason: SkipReason }

export interface EntryImportParts {
  store: MediaStore
  forwarded: ForwardedMedia | null
  journal: ImportJournal
  tempDir: string
  archive: string
  entries: ZipEntry[]
  chatId: string
  importId: string
  credential: string
}

export class EntryImporter {
  private readonly byName = new Map<string, ZipEntry>()
  private readonly registered: MediaItem[] = []
  /** Unpacked so far: the chat file is counted as declared, every media entry as it actually unpacks. */
  private unpacked: number
  private count = 0

  constructor(private readonly parts: EntryImportParts) {
    for (const entry of parts.entries) if (!this.byName.has(entry.name)) this.byName.set(entry.name, entry)
    this.unpacked = parts.entries.find((entry) => entry.name === 'chat.turbollm-chat.json')?.declaredBytes ?? 0
  }

  items(): MediaItem[] {
    return [...this.registered]
  }

  async bring(reference: { message: ImportedMessage; description: ImportedDescription }): Promise<BroughtEntry | { kind: 'unpacked_too_large' }> {
    const name = reference.description.entry ?? ''
    if (!isInsideName(name)) return skipped('outside')
    const entry = this.byName.get(name)
    if (!entry) return skipped('missing')
    if (entry.declaredBytes > MGEN_LIMITS.mediaMaxBytes) return skipped('too_large')
    const target = join(this.parts.tempDir, `${this.parts.importId}-${++this.count}`)
    const extracted = await extractEntry(this.parts.archive, entry, target, { item: MGEN_LIMITS.mediaMaxBytes, left: GALLERY_VALUES.importMaxBytes - this.unpacked })
    if (extracted.kind === 'unpacked_too_large') return extracted
    if (extracted.kind === 'too_large') return skipped('too_large')
    if (extracted.kind === 'unreadable') return skipped('not_media')
    this.unpacked += extracted.bytes
    try {
      const described = reference.description
      const matches = (described.sha256 === null || described.sha256 === extracted.sha256) && (described.bytes === null || described.bytes === extracted.bytes)
      const reason = entrySkip({ name, actual_bytes: extracted.bytes, head: extracted.head, hash_matches: matches })
      if (reason) return skipped(reason)
      return await this.register(reference, extracted.path)
    } finally {
      await rm(extracted.path, { force: true })
    }
  }

  private async register(reference: { message: ImportedMessage; description: ImportedDescription }, path: string): Promise<BroughtEntry> {
    const described = reference.description
    const created = described.created ? Date.parse(described.created) : Number.NaN
    const details = {
      origin: { kind: 'chat', conversation: this.parts.chatId, message: reference.message.id },
      prompt: described.prompt,
      mode: described.mode,
      requestKey: `import:${this.parts.importId}:${this.count}`,
      createdAt: Number.isFinite(created) ? created : null,
      refs: 'deferred' as const,
    }
    try {
      const source = createReadStream(path)
      const item = this.parts.forwarded
        ? await this.parts.forwarded.register(details, source, this.parts.credential)
        : await this.parts.store.register({ ...details, source, credential: this.parts.credential })
      this.registered.push(item)
      this.parts.journal.registered(this.parts.importId, item.id)
      return { kind: 'item', item }
    } catch (error) {
      if (error instanceof MediaRejectedError) return skipped(error.reason === 'too_large' ? 'too_large' : 'not_media')
      throw error
    }
  }
}

function skipped(reason: SkipReason): BroughtEntry {
  return { kind: 'skipped', reason }
}
