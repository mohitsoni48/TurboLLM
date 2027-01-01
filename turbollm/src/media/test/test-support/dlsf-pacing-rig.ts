// The media model download pacing rig of downloads-safety (checks.md contract:dlsf-media-progress-pacing): the real
// ModelDownloads of the workflows module, given a `text_to_image` set of two files and doubles for its other
// dependencies, so a test changes download rows itself and counts the `mgwf.download` events the pacing lets through.
// File A starts part-way; file B waits queued with nothing received, so it is part-way only once a test gives it bytes.
//
// The rig always hands ModelDownloads a `clock` (DLSF-C-104, plan section 5.1: `ModelDownloadsDeps.clock`); a build
// without that dependency ignores it and paces on the system clock, which the characterisation tests rely on.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DownloadRecord, DownloadStatus } from '../../../downloads/downloads'
import { type MediaClock, systemClock } from '../../clock'
import type { MediaEvent } from '../../events/media-event-hub'
import { ModelDownloads, type ModelDownloadsDeps, type ModelFileDownloads } from '../../workflows/model-downloads'
import type { WorkflowCatalog } from '../../workflows/workflow-catalog'

export const PACED_MODE = 'text_to_image'
const FILE_BYTES = 10_000_000

/** One `mgwf.download` event the pacing sent: when (on the rig's clock) and what file A and B showed in it. */
export interface SentProgress {
  at: number
  fileA: { state: string; received: number }
  fileB: { state: string; received: number }
}

export interface PacingRig {
  readonly sent: SentProgress[]
  /** File A's row now shows `received` bytes (a part-way change), then the download manager reports a change. */
  receiveA(received: number): void
  /** File A's row ends with `status` (`done`, `paused`, `error`), then the download manager reports a change. */
  endA(status: Exclude<DownloadStatus, 'downloading' | 'queued'>): void
  /** File B's row starts receiving: `received` bytes, then the download manager reports a change. */
  receiveB(received: number): void
  /** Stops the pacing's timers and removes the rig's data folder. */
  close(): void
}

/** A rig whose pacing reads `clock` (DLSF-C-104); the system clock when none is given. */
export function pacingRig(clock: MediaClock = systemClock): PacingRig {
  const dataDir = mkdtempSync(join(tmpdir(), 'dlsf-pacing-'))
  const rows = [row('a', dataDir, 'downloading', 1), row('b', dataDir, 'queued', 0)]
  const sent: SentProgress[] = []
  const deps = {
    dataDir,
    catalog: catalogDouble(),
    files: listOnly(rows),
    location: { modelsDir: () => dataDir, isLocal: () => true },
    record: { add: () => undefined } as unknown as ModelDownloadsDeps['record'],
    events: { publish: (event: MediaEvent) => noteSent(event, clock, sent), publishPreview: () => undefined },
    removable: () => false,
    log: () => undefined,
    clock,
  }
  const downloads = new ModelDownloads(deps)
  downloads.sets.add(PACED_MODE, rows.map((r) => ({ name: r.name, folderKind: 'checkpoints', dest: r.dest, bytes: FILE_BYTES })), false, 'dlsf-pacing-set')
  const change = (index: number, update: Partial<DownloadRecord>): void => {
    rows[index] = { ...rows[index], ...update }
    downloads.rowsChanged()
  }
  return {
    sent,
    receiveA: (received) => change(0, { received, status: 'downloading' }),
    endA: (status) => change(0, { status, received: status === 'done' ? FILE_BYTES : rows[0].received }),
    receiveB: (received) => change(1, { received, status: 'downloading' }),
    close() {
      downloads.stop()
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
}

function noteSent(event: MediaEvent, clock: MediaClock, sent: SentProgress[]): void {
  if (event.name !== 'mgwf.download' || event.data.mode !== PACED_MODE) return
  const files = event.data.files as { name: string; state: string; received: number }[]
  const of = (name: string) => {
    const file = files.find((f) => f.name === name)
    return { state: file?.state ?? 'absent', received: file?.received ?? -1 }
  }
  sent.push({ at: clock.now(), fileA: of('a.safetensors'), fileB: of('b.safetensors') })
}

function row(name: string, dataDir: string, status: DownloadStatus, received: number): DownloadRecord {
  return {
    id: `dl-${name}`,
    name: `${name}.safetensors`,
    repo: '',
    url: `http://models.dlsf.test/${name}.safetensors`,
    dest: join(dataDir, 'models', 'checkpoints', `${name}.safetensors`),
    total: FILE_BYTES,
    received,
    status,
    error: null,
    bytesPerSec: 0,
    createdAt: new Date(0).toISOString(),
    group: `media-models:${PACED_MODE}`,
  }
}

/** The download manager port, reading the rig's rows; the set actions are not part of pacing. */
function listOnly(rows: readonly DownloadRecord[]): ModelFileDownloads {
  const unused = (): never => {
    throw new Error('the pacing rig drives rows itself; no set action is expected')
  }
  return { list: () => [...rows], enqueueGroup: unused, pause: unused, resume: unused, cancel: unused }
}

/** The catalog calls pacing makes when a set's state changes: republish, and recheck once a set is done. */
function catalogDouble(): WorkflowCatalog {
  const calls = { publish: () => undefined, recheck: () => Promise.resolve() }
  // ModelDownloads reads only these two members of the catalog on the paths the rig drives.
  return calls as unknown as WorkflowCatalog
}
