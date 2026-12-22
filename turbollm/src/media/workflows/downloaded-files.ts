// The files TurboLLM downloaded for the default workflows (MGWF-C-031, MGWF-C-111): path, size, modification time and
// the modes whose default uses each, in `<data>/media/workflows/downloaded-models.json`, written whole and moved into
// place. Only a file a model download finished is added; a file the user placed is never in it.
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomicSync } from '../../util/atomic-write'
import type { Mode } from '../domain/values'
import type { RecordedFile } from './domain/removal'

export class DownloadedFiles {
  private readonly path: string
  private entries: RecordedFile[] | null = null

  constructor(dataDir: string, private readonly warn: (line: string) => void) {
    this.path = join(dataDir, 'media', 'workflows', 'downloaded-models.json')
  }

  all(): readonly RecordedFile[] {
    this.entries ??= this.load()
    return this.entries
  }

  /** Adds (or replaces) the entry of a finished file. */
  add(entry: RecordedFile): void {
    this.save([...this.all().filter((e) => e.path !== entry.path), entry])
  }

  /** Drops the entries of these paths (removed, or found changed). */
  drop(paths: readonly string[]): void {
    const gone = new Set(paths)
    this.save(this.all().filter((e) => !gone.has(e.path)))
  }

  private save(entries: RecordedFile[]): void {
    mkdirSync(dirname(this.path), { recursive: true })
    writeFileAtomicSync(this.path, JSON.stringify({ version: 1, entries }))
    this.entries = entries
  }

  private load(): RecordedFile[] {
    if (!existsSync(this.path)) return []
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as { entries?: RecordedFile[] }
      return (parsed.entries ?? []).filter((e) => typeof e.path === 'string' && Array.isArray(e.usedBy))
    } catch (error) {
      this.warn(`[workflows] the downloaded model record could not be read, so no removal is offered: ${(error as Error).message}`)
      return []
    }
  }
}

export type { Mode }
