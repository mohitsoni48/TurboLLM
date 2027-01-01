// Downloads of a mode's default models (MGWF-C-020-030, plan section 4 `model-downloads`): the confirmation's offer
// with a fresh key, the keyed accept (a repeated key adds nothing), the set actions, the `mgwf.download` events at
// most once a second while a set runs, the record of each finished file and the readiness recheck once a set is done.
// It talks to the download manager through the ModelFileDownloads port only.
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DownloadSet, ModeModels } from '../../contract/media-workflows'
import { DownloadError, type DownloadManager, type DownloadRecord, freeBytesAt } from '../../downloads/downloads'
import type { MediaClock } from '../clock'
import type { MediaEventSink } from '../events/media-event-hub'
import { MODES, type Mode } from '../domain/values'
import type { ComfyLocation } from './comfy-location'
import type { DownloadedFiles } from './downloaded-files'
import { DownloadSets, type SetFile } from './download-sets'
import { downloadTarget, missingEntries, type ModeView, modelRoute } from './model-files'
import type { ModelFileEntry } from './domain/workflow-record'
import type { ModeModelsSource, WorkflowCatalog } from './workflow-catalog'
import type { Answered, Refused } from './workflow-editing'

export type ModelFileDownloads = Pick<DownloadManager, 'enqueueGroup' | 'list' | 'pause' | 'resume' | 'cancel'>
export type SetAction = 'pause' | 'resume' | 'cancel' | 'retry'

export interface ModelDownloadsDeps {
  dataDir: string
  catalog: WorkflowCatalog
  files: ModelFileDownloads
  location: ComfyLocation
  record: DownloadedFiles
  events: MediaEventSink
  /** Whether the mode's downloaded files can be removed now (the removal service's offer). */
  removable(mode: Mode): boolean
  log(line: string): void
  /** The media module's clock: progress pacing reads time and schedules its held-back sends through it (DLSF-C-104). */
  clock: MediaClock
}

interface Offered {
  mode: Mode
  files: ModelFileEntry[]
}

const TICK_MS = 1000
const OFFERS_KEPT = 32

export class ModelDownloads implements ModeModelsSource {
  readonly sets: DownloadSets
  private readonly offers = new Map<string, Offered>()
  private readonly accepted = new Set<string>()
  private readonly sent = new Map<Mode, string>()
  private readonly sentAt = new Map<Mode, number>()
  private readonly flushes = new Map<Mode, unknown>()
  private readonly lastState = new Map<Mode, DownloadSet['state']>()
  private readonly recordedRows = new Set<string>()
  private ticker: unknown = null
  /** Set by {@link stop}: a row the stopping download manager still changes restarts no ticker and sends nothing. */
  private stopped = false

  constructor(private readonly deps: ModelDownloadsDeps) {
    this.sets = new DownloadSets(deps.dataDir, deps.log)
  }

  /** The confirmation's content (MGWF-C-020.2): each missing file of the default, the total, the free space, the
   *  destination, and a fresh key. Refused for an imported workflow's files and on the manual route. */
  async offer(mode: Mode): Promise<Answered<Record<string, unknown>>> {
    await this.deps.catalog.capabilities() // follows a backend that became ready, so the missing files are known
    const target = this.targetOf(mode)
    if (!target.ok) return target
    const key = randomUUID()
    this.offers.set(key, { mode, files: target.files })
    for (const old of this.offers.keys()) if (this.offers.size > OFFERS_KEPT) this.offers.delete(old)
    const files = target.files.map((model) => ({ name: model.name, folderKind: model.folderKind, bytes: model.bytes, source: hostOf(model.address), licence: model.licence }))
    const total = target.files.reduce((sum, model) => sum + model.bytes, 0)
    return { ok: true, body: { key, files, total, free: freeBytesAt(target.modelsDir) ?? 0, destination: target.modelsDir } }
  }

  /** Starts the missing files of a confirmation once per key (MGWF-C-021): files present or already downloading are
   *  not fetched again; the disk rule applies to the whole set, and a refusal starts nothing. */
  async accept(mode: Mode, key: string): Promise<Answered<Record<string, unknown>>> {
    await this.deps.catalog.capabilities()
    // From here to the end nothing awaits: two accepts of one key cannot both pass this check.
    if (this.accepted.has(key)) return { ok: true, body: { started: [] } }
    const target = this.targetOf(mode)
    if (!target.ok) return target
    const asked = this.offers.get(key)
    const askedNames = asked?.mode === mode ? new Set(asked.files.map((model) => model.name)) : null
    const files = target.files.filter((model) => askedNames === null || askedNames.has(model.name))
    const setFiles: SetFile[] = files.map((model) => ({ name: model.name, folderKind: model.folderKind, bytes: model.bytes, dest: join(target.modelsDir, model.folderKind, model.name) }))
    let created: DownloadRecord[]
    try {
      created = this.deps.files.enqueueGroup({
        root: target.modelsDir,
        group: `media-models:${mode}`,
        files: files.map((model, i) => ({ name: model.name, url: model.address, dest: setFiles[i].dest, bytes: model.bytes, sha256: model.sha256 })),
      })
    } catch (error) {
      if (error instanceof DownloadError && error.code === 'insufficient_disk') return { ok: false, status: 507, code: 'mgwf.download.insufficient_disk', params: error.params }
      throw error
    }
    this.accepted.add(key)
    this.sets.add(mode, setFiles, this.isUnfinished(mode), key)
    this.deps.log(`[workflows] download ${mode}: accepted, started ${created.map((r) => r.name).join(', ') || 'nothing new'}`)
    this.rowsChanged()
    return { ok: true, body: { started: created.map((r) => r.name) } }
  }

  /** Pause, Resume, Cancel download or Try again on every file of the mode's set that the action applies to. */
  action(mode: Mode, action: SetAction): Answered<Record<string, unknown>> {
    const set = this.sets.of(mode)
    if (!set) return { ok: false, status: 404, code: 'mgwf.download.no_set', params: { mode } }
    const rows = this.deps.files.list()
    const latest = set.files.map((file) => [...rows].reverse().find((row) => row.dest === file.dest)).filter((row): row is DownloadRecord => row !== undefined)
    try {
      for (const row of latest) this.apply(row, action)
    } catch (error) {
      if (error instanceof DownloadError && error.code === 'insufficient_disk') return { ok: false, status: 507, code: 'mgwf.download.insufficient_disk', params: error.params }
      throw error
    }
    this.deps.log(`[workflows] download ${mode}: ${action}`)
    this.rowsChanged()
    return { ok: true, body: { mode, action } }
  }

  /** The model side of a mode's row (ModeModelsSource). */
  modelsOf(mode: Mode, view: ModeView): ModeModels {
    const set = this.sets.of(mode)
    const download = set ? this.sets.view(set, this.deps.files.list()) : null
    return { ...modelRoute(mode, view, this.deps.location.isLocal()), download, removable: this.deps.removable(mode) }
  }

  /** The download manager changed a row: record finished files, send each changed set, follow a set that ended. */
  rowsChanged(): void {
    if (this.stopped) return
    const rows = this.deps.files.list()
    let running = false
    for (const mode of this.sets.modes()) {
      const set = this.sets.of(mode)
      if (!set) continue
      const view = this.sets.view(set, rows)
      this.recordFinished(set.files, rows)
      this.send(mode, view)
      running ||= view.state === 'downloading'
      this.followState(mode, view.state)
    }
    this.tick(running)
  }

  stop(): void {
    this.stopped = true
    this.tick(false)
    for (const timer of this.flushes.values()) this.deps.clock.clearTimeout(timer)
    this.flushes.clear()
  }

  private apply(row: DownloadRecord, action: SetAction): void {
    const files = this.deps.files
    if (action === 'pause' && (row.status === 'downloading' || row.status === 'queued')) files.pause(row.id)
    else if (action === 'resume' && row.status === 'paused') files.resume(row.id)
    else if (action === 'retry' && row.status === 'error') files.resume(row.id)
    else if (action === 'cancel' && row.status !== 'done' && row.status !== 'cancelled') files.cancel(row.id)
  }

  private targetOf(mode: Mode): { ok: true; files: ModelFileEntry[]; modelsDir: string } | Refused {
    const view = this.deps.catalog.modeView(mode)
    const modelsDir = this.deps.location.modelsDir()
    if (view.active.record.kind === 'imported' && view.active.readiness.state === 'models_missing') return { ok: false, status: 409, code: 'mgwf.manual.reason_imported', params: { mode } }
    if (modelsDir === null) return { ok: false, status: 409, code: 'mgwf.manual.reason_remote', params: { mode } }
    const files = missingEntries(downloadTarget(view))
    if (files.length === 0) return { ok: false, status: 409, code: 'mgwf.download.nothing_missing', params: { mode } }
    return { ok: true, files, modelsDir }
  }

  /** The state of the mode's set, or null when it has none. */
  setState(mode: Mode): DownloadSet['state'] | null {
    const set = this.sets.of(mode)
    return set ? this.sets.view(set, this.deps.files.list()).state : null
  }

  private isUnfinished(mode: Mode): boolean {
    const state = this.setState(mode)
    return state === 'downloading' || state === 'paused' || state === 'failed'
  }

  /** Sends the set when it changed; while a file is part-way, at most once a second (MGWF-C-023.1), the change held
   *  back being sent when the second is up. */
  private send(mode: Mode, view: DownloadSet): void {
    const { files, ...set } = view
    const data = { mode, set, files }
    const text = JSON.stringify(data)
    if (this.sent.get(mode) === text) return
    const wait = (this.sentAt.get(mode) ?? 0) + TICK_MS - this.deps.clock.now()
    if (wait > 0 && files.some((file) => file.received > 0 && file.received < file.total)) {
      this.flushLater(mode, wait)
      return
    }
    this.sent.set(mode, text)
    this.sentAt.set(mode, this.deps.clock.now())
    this.deps.events.publish({ name: 'mgwf.download', credential: null, data })
  }

  private flushLater(mode: Mode, wait: number): void {
    if (this.flushes.has(mode)) return
    const timer = this.deps.clock.setTimeout(() => {
      this.flushes.delete(mode)
      this.rowsChanged()
    }, wait)
    this.flushes.set(mode, timer)
  }

  /** A changed set state is logged and republished; a set that is done rechecks readiness (MGWF-C-029.1). */
  private followState(mode: Mode, state: DownloadSet['state']): void {
    const before = this.lastState.get(mode)
    if (before === state) return
    this.lastState.set(mode, state)
    if (before === undefined && state !== 'downloading') return
    this.deps.log(`[workflows] download ${mode}: ${state}`)
    if (state !== 'done') {
      this.deps.catalog.publish('models')
      return
    }
    void this.deps.catalog.recheck().then(
      () => this.deps.catalog.publish('models'),
      (error: unknown) => this.deps.log(`[workflows] the recheck after ${mode}'s download failed: ${(error as Error).message}`),
    )
  }

  private recordFinished(files: readonly SetFile[], rows: readonly DownloadRecord[]): void {
    for (const file of files) {
      const row = rows.find((r) => r.dest === file.dest && r.status === 'done' && !this.recordedRows.has(r.id))
      if (!row || !existsSync(file.dest)) continue
      this.recordedRows.add(row.id)
      const stat = statSync(file.dest)
      this.deps.record.add({ path: file.dest, bytes: stat.size, mtimeMs: stat.mtimeMs, usedBy: this.modesUsing(file) })
    }
  }

  /** The modes whose default uses a file, by name and folder kind (the shared marks of MGWF-C-031.2). */
  private modesUsing(file: Pick<SetFile, 'name' | 'folderKind'>): Mode[] {
    return MODES.filter((mode) => {
      const { defaultNow } = this.deps.catalog.modeView(mode)
      const records = [defaultNow.record, defaultNow.waiting?.record].filter((r) => r !== undefined)
      return records.some((record) => record.models.some((model) => model.name === file.name && model.folderKind === file.folderKind))
    })
  }

  /** While a set runs, its rows are read again every TICK_MS: a timer on the media clock that each read re-arms
   *  through this method while the set still runs. */
  private tick(running: boolean): void {
    if (running && this.ticker === null) {
      this.ticker = this.deps.clock.setTimeout(() => {
        this.ticker = null
        this.rowsChanged()
      }, TICK_MS)
    } else if (!running && this.ticker !== null) {
      this.deps.clock.clearTimeout(this.ticker)
      this.ticker = null
    }
  }
}

function hostOf(address: string): string {
  try {
    return new URL(address).host
  } catch (error) {
    if (error instanceof TypeError) return address
    throw error
  }
}
