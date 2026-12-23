// The media-generation/gallery module (plan section 2): the listing over the parent's store and reference index,
// thumbnails, transfer addresses, chat export with media and archive import, built once at boot beside the media
// module and recovered there (an import a stop interrupted is undone).
import type { ConversationStore } from '../../chat/db'
import type { ForwardedMedia } from '../backend/forwarding/forwarded-media'
import type { MediaClock } from '../clock'
import type { MediaStore } from '../store/media-store'
import { ChatExports } from './export/chat-exports'
import { consoleGalleryLog, type GalleryLog } from './gallery-log'
import { ArchiveImports, type ImportHold, NO_IMPORT_HOLD } from './import/archive-import'
import { ensureGallerySchema, ImportJournal } from './import/import-journal'
import { GalleryListing } from './listing/gallery-listing'
import { GalleryQueries } from './listing/gallery-queries'
import { ThumbnailCache } from './thumbnails/thumbnail-cache'
import { DefaultThumbnailMaker, type ThumbnailMaker } from './thumbnails/thumbnail-maker'
import { TransferTokens } from './transfer/transfer-tokens'
import { join } from 'node:path'

/** The gallery's boot seam (plan section 5, `BootOptions.media.gallery`). */
export interface GalleryBootOptions {
  /** The clock of transfer addresses; the media module's clock when absent. */
  clock?: MediaClock
  /** Tests only: makes thumbnails in place of the real decoder. */
  thumbnailMaker?: unknown
  /** Tests only: holds an archive import after each item it registers (no hold when absent). */
  importHold?: ImportHold
}

export interface GalleryModuleOptions {
  db: ConversationStore
  store: MediaStore
  forwarded: ForwardedMedia | null
  dataDir: string
  clock: MediaClock
  /** The current name of a link token by its ID, for the forwarded origin label (SF-12). */
  linkName(linkId: string): string | null
  boot?: GalleryBootOptions
  log?: GalleryLog
}

export class GalleryModule {
  readonly queries: GalleryQueries
  readonly listing: GalleryListing
  readonly thumbnails: ThumbnailCache
  readonly tokens: TransferTokens
  readonly exports: ChatExports
  readonly imports: ArchiveImports
  readonly log: GalleryLog

  constructor(options: GalleryModuleOptions) {
    ensureGallerySchema(options.db.handle)
    this.log = options.log ?? consoleGalleryLog
    this.queries = new GalleryQueries(options.db.handle)
    this.listing = new GalleryListing({ queries: this.queries, branches: options.db, linkName: options.linkName })
    const maker = isMaker(options.boot?.thumbnailMaker) ? options.boot.thumbnailMaker : new DefaultThumbnailMaker()
    this.thumbnails = new ThumbnailCache(options.dataDir, options.store, maker)
    this.tokens = new TransferTokens(options.boot?.clock ?? options.clock)
    const sources = { store: options.store, queries: this.queries, forwarded: options.forwarded }
    this.exports = new ChatExports({ ...sources, db: options.db, log: this.log })
    const journal = new ImportJournal(options.db.handle)
    const tempDir = join(options.dataDir, 'gallery', 'imports')
    this.imports = new ArchiveImports({ db: options.db, store: options.store, forwarded: options.forwarded, journal, clock: options.clock, log: this.log, tempDir, hold: options.boot?.importHold ?? NO_IMPORT_HOLD })
  }

  /** Boot recovery: undoes an import a stop interrupted (MGGL-C-043.2). */
  recover(): void {
    this.imports.recover()
  }
}

function isMaker(value: unknown): value is ThumbnailMaker {
  return typeof (value as ThumbnailMaker | undefined)?.makeThumbnail === 'function'
}
