// Imported files between the import and the save, and replacement files between the replace and the edit that keeps
// them (MGWF-C-040, MGWF-C-047.2): held in memory by a random ID, only the most recent ones, never written to disk.
import { randomUUID } from 'node:crypto'
import type { Graph } from './domain/graph'

const KEPT = 16

export interface StagedFile {
  graph: Graph
  fileName: string
}

export class ImportStaging {
  private readonly staged = new Map<string, StagedFile>()

  stage(file: StagedFile): string {
    const id = randomUUID()
    this.staged.set(id, file)
    for (const oldest of [...this.staged.keys()].slice(0, Math.max(0, this.staged.size - KEPT))) this.staged.delete(oldest)
    return id
  }

  get(id: string): StagedFile | null {
    return this.staged.get(id) ?? null
  }

  take(id: string): void {
    this.staged.delete(id)
  }
}
