// The thumbnail cache on the media host (MGGL-C-004, MGGL-C-102): `<data>/gallery/thumbnails/<mediaId>.jpg`, made on
// first request from the stored file and kept; a file that cannot be decoded leaves `<mediaId>.failed` and is never
// decoded again. Requests for one item while it is being made share the one attempt. A thumbnail goes with its item in
// the orphan sweep (chat/attachment-janitor.ts).
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { mediaKind } from '../../domain/content-type'
import type { MediaItem } from '../../store/media-repository'
import type { MediaStore } from '../../store/media-store'
import type { ThumbnailMaker } from './thumbnail-maker'

const THUMB_EXT = '.jpg'
const FAILED_EXT = '.failed'
const TEMP_PREFIX = '.tmp-'
const MEDIA_ID = /^[0-9a-f-]{36}$/

export type CachedThumbnail = { kind: 'ready'; path: string } | { kind: 'unavailable' }

export class ThumbnailCache {
  readonly dir: string
  private readonly making = new Map<string, Promise<CachedThumbnail>>()

  constructor(
    dataDir: string,
    private readonly store: MediaStore,
    private readonly maker: ThumbnailMaker,
  ) {
    this.dir = join(dataDir, 'gallery', 'thumbnails')
  }

  /** The thumbnail of a listed item held on this machine: the cached file, made now if needed, or unavailable. */
  thumbnail(item: MediaItem): Promise<CachedThumbnail> {
    const ready = join(this.dir, `${item.id}${THUMB_EXT}`)
    if (existsSync(ready)) return Promise.resolve({ kind: 'ready', path: ready })
    if (existsSync(join(this.dir, `${item.id}${FAILED_EXT}`))) return Promise.resolve({ kind: 'unavailable' })
    const running = this.making.get(item.id)
    if (running !== undefined) return running
    const attempt = this.make(item).finally(() => this.making.delete(item.id))
    this.making.set(item.id, attempt)
    return attempt
  }

  /** Removes thumbnails and failure marks of items no longer listed or whose file is gone; the grace is the media
   *  sweep's, kept for the call's shape (a thumbnail is never needed once its item is not listed). */
  async sweepOrphans(_graceMs: number): Promise<number> {
    let removed = 0
    for (const name of this.entries()) {
      const id = name.startsWith(TEMP_PREFIX) ? null : name.replace(/\.[a-z]+$/, '')
      if (id && MEDIA_ID.test(id) && this.store.repo.isLive(id) && this.store.storedPath(id)) continue
      if (id && this.making.has(id)) continue
      await rm(join(this.dir, name), { force: true })
      removed++
    }
    return removed
  }

  private async make(item: MediaItem): Promise<CachedThumbnail> {
    const file = this.store.storedPath(item.id)
    if (!file) return { kind: 'unavailable' }
    const made = await this.maker.makeThumbnail(file, mediaKind(item.mediaType), { mediaType: item.mediaType, width: item.width, height: item.height })
    if (made === 'unavailable') {
      await this.write(`${item.id}${FAILED_EXT}`, new Uint8Array())
      return { kind: 'unavailable' }
    }
    return { kind: 'ready', path: await this.write(`${item.id}${THUMB_EXT}`, made) }
  }

  /** Writes `bytes` under a temporary name and moves it into place. */
  private async write(name: string, bytes: Uint8Array): Promise<string> {
    mkdirSync(this.dir, { recursive: true })
    const temp = join(this.dir, `${TEMP_PREFIX}${randomUUID()}`)
    const target = join(this.dir, name)
    const handle = await open(temp, 'w')
    try {
      await handle.write(bytes)
    } finally {
      await handle.close()
    }
    await rename(temp, target)
    return target
  }

  private entries(): string[] {
    return existsSync(this.dir) ? readdirSync(this.dir) : []
  }
}
