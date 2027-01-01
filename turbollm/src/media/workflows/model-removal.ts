// Removing a mode's downloaded default models (MGWF-C-031, MGWF-C-111): only files TurboLLM downloaded and that are
// still as it left them (size and modification time), each marked with the other modes that use it; refused while a
// queued or running job uses them, decided under the acceptance lock so no job is accepted in between; nothing on a
// ComfyUI on another machine.
import { rmSync, statSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { Mode } from '../domain/values'
import type { AcceptanceLock } from '../queue/acceptance-lock'
import type { ComfyLocation } from './comfy-location'
import { freedBytes, isStillAsDownloaded, type ListedFile, type RemovalRequest, removalOffer } from './domain/removal'
import type { DownloadedFiles } from './downloaded-files'
import type { WorkflowCatalog } from './workflow-catalog'
import type { Answered } from './workflow-editing'

export interface ModelRemovalDeps {
  record: DownloadedFiles
  location: ComfyLocation
  catalog: WorkflowCatalog
  lock: AcceptanceLock
  /** Whether the mode's download set is running (no removal meanwhile). */
  setRunning(mode: Mode): boolean
  /** The modes of the jobs queued or running now. */
  liveJobModes(): Mode[]
  log(line: string): void
}

export class ModelRemoval {
  constructor(private readonly deps: ModelRemovalDeps) {}

  /** Whether a removal is offered for the mode now. */
  removable(mode: Mode): boolean {
    const offer = this.offerOf(mode)
    return offer.offered && offer.listed.length > 0
  }

  offer(mode: Mode): Answered<Record<string, unknown>> {
    const offer = this.offerOf(mode)
    if (!offer.offered || offer.listed.length === 0) return { ok: false, status: 409, code: 'mgwf.remove.not_offered', params: { mode } }
    return { ok: true, body: { files: offer.listed.map(describe), total: offer.total } }
  }

  accept(mode: Mode): Promise<Answered<Record<string, unknown>>> {
    return this.deps.lock.hold(async () => this.remove(mode))
  }

  private async remove(mode: Mode): Promise<Answered<Record<string, unknown>>> {
    const offer = this.offerOf(mode)
    if (!offer.offered || offer.listed.length === 0) return { ok: false, status: 409, code: 'mgwf.remove.not_offered', params: { mode } }
    const users = new Set(offer.listed.flatMap((file) => [mode, ...file.sharedWith]))
    if (this.deps.liveJobModes().some((m) => users.has(m))) return { ok: false, status: 409, code: 'mgwf.remove.busy', params: { mode } }
    const deleted: ListedFile[] = []
    for (const file of offer.listed) {
      const entry = this.deps.record.all().find((e) => e.path === file.path)
      if (!entry || !isStillAsDownloaded(entry, diskFacts([file.path]))) continue
      rmSync(file.path, { force: true })
      deleted.push(file)
    }
    this.deps.record.drop(this.deps.record.all().filter((e) => e.usedBy.includes(mode)).map((e) => e.path))
    const freed = freedBytes(deleted)
    this.deps.log(`[workflows] removed ${mode}'s downloaded models: ${deleted.map((file) => basename(file.path)).join(', ')}, ${freed} bytes freed`)
    await this.deps.catalog.recheck()
    this.deps.catalog.publish('models')
    return { ok: true, body: { deleted: deleted.map((file) => file.path), freed } }
  }

  private offerOf(mode: Mode) {
    const record = this.deps.record.all()
    const request: RemovalRequest = {
      mode,
      comfyLocal: this.deps.location.isLocal(),
      setDownloading: this.deps.setRunning(mode),
      record,
      disk: diskFacts(record.map((entry) => entry.path)),
    }
    return removalOffer(request)
  }
}

function describe(file: ListedFile) {
  return { name: basename(file.path), folderKind: basename(dirname(file.path)), bytes: file.bytes, path: file.path, sharedWith: file.sharedWith }
}

function diskFacts(paths: readonly string[]): RemovalRequest['disk'] {
  const facts: Record<string, { bytes: number; mtimeMs: number }> = {}
  for (const path of paths) {
    const stat = statSync(path, { throwIfNoEntry: false })
    if (stat) facts[path] = { bytes: stat.size, mtimeMs: stat.mtimeMs }
  }
  return facts
}
