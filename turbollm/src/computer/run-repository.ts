// Saved runs: one folder per run under the data folder, holding run.json and the page pictures.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Run, RunState } from '../contract/computer'
import { writeFileAtomicSync } from '../util/atomic-write'

const SAFE_ID = /^[A-Za-z0-9-]+$/
const SAFE_PICTURE = /^[A-Za-z0-9-]+\.png$/
const UNFINISHED: readonly RunState[] = ['running', 'waiting_approval', 'waiting_user']

export class RunRepository {
  private readonly root: string
  /** Runs whose last state could not be written, kept so they still read as they ended. */
  private readonly unsaved = new Map<string, Run>()

  constructor(dataDir: string) {
    this.root = join(dataDir, 'computer', 'runs')
  }

  create(run: Run): void {
    mkdirSync(join(this.root, run.id), { recursive: true })
    this.save(run)
  }

  /** Throws when the run cannot be written. */
  save(run: Run): void {
    writeFileAtomicSync(join(this.root, run.id, 'run.json'), JSON.stringify({ ...run, pending: null }))
  }

  savePicture(runId: string, name: string, png: Uint8Array): void {
    writeFileSync(join(this.root, runId, name), png)
  }

  keepUnsaved(run: Run): void {
    this.unsaved.set(run.id, { ...run, pending: null })
  }

  get(id: string): Run | null {
    if (!SAFE_ID.test(id)) return null
    const kept = this.unsaved.get(id)
    if (kept) return kept
    try {
      return JSON.parse(readFileSync(join(this.root, id, 'run.json'), 'utf8')) as Run
    } catch {
      // Absent, or cut short by a crash: there is no run to show.
      return null
    }
  }

  picture(runId: string, name: string): Uint8Array<ArrayBuffer> | null {
    if (!SAFE_ID.test(runId) || !SAFE_PICTURE.test(name)) return null
    try {
      return new Uint8Array(readFileSync(join(this.root, runId, name)))
    } catch {
      return null
    }
  }

  /** Newest first. Nothing is ever removed by age or count. */
  list(): Run[] {
    const ids = new Set([...this.folders(), ...this.unsaved.keys()])
    return [...ids].flatMap((id) => this.get(id) ?? [])
      .sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id))
  }

  delete(id: string): void {
    if (!SAFE_ID.test(id)) return
    this.unsaved.delete(id)
    rmSync(join(this.root, id), { recursive: true, force: true, maxRetries: 3 })
  }

  /** At start: a run that never ended can never be resumed. */
  markInterrupted(now: number): void {
    for (const run of this.list()) {
      if (UNFINISHED.includes(run.state)) this.save({ ...run, state: 'interrupted', endedAt: now, pending: null })
    }
  }

  private folders(): string[] {
    try {
      return readdirSync(this.root)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw e
    }
  }
}
