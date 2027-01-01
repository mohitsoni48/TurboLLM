// Imported workflow records in the media host daemon's private storage (MGWF-C-101): one file per workflow under
// `<data>/media/workflows/imported/<id>.json`, written whole to a temporary file and moved into place. Reads and
// writes are synchronous, so the read-modify-write of an edit never interleaves with another (MGWF-C-047.1).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicSync } from '../../util/atomic-write'
import { isMode } from '../domain/values'
import type { WorkflowRecord } from './domain/workflow-record'

const RECORD_FILE = /^[A-Za-z0-9_-]+\.json$/

export class WorkflowStore {
  private readonly dir: string
  private readonly records = new Map<string, WorkflowRecord>()

  constructor(dataDir: string, private readonly warn: (line: string) => void) {
    this.dir = join(dataDir, 'media', 'workflows', 'imported')
    this.load()
  }

  all(): WorkflowRecord[] {
    return [...this.records.values()]
  }

  get(id: string): WorkflowRecord | null {
    return this.records.get(id) ?? null
  }

  save(record: WorkflowRecord): void {
    mkdirSync(this.dir, { recursive: true })
    writeFileAtomicSync(this.pathOf(record.id), JSON.stringify(record))
    this.records.set(record.id, record)
  }

  delete(id: string): boolean {
    if (!this.records.delete(id)) return false
    rmSync(this.pathOf(id), { force: true })
    return true
  }

  private pathOf(id: string): string {
    return join(this.dir, `${id}.json`)
  }

  private load(): void {
    if (!existsSync(this.dir)) return
    for (const name of readdirSync(this.dir).filter((file) => RECORD_FILE.test(file))) {
      const record = this.readRecord(join(this.dir, name))
      if (record) this.records.set(record.id, record)
    }
  }

  /** A stored record, or null (logged) when the file is damaged: one bad file must not stop the daemon. */
  private readRecord(path: string): WorkflowRecord | null {
    try {
      const record = JSON.parse(readFileSync(path, 'utf8')) as WorkflowRecord
      if (record.kind === 'imported' && isMode(record.mode) && typeof record.id === 'string') return { ...record, native: null }
      this.warn(`[workflows] skipped ${path}: not an imported workflow record`)
    } catch (error) {
      this.warn(`[workflows] skipped ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
    return null
  }
}
