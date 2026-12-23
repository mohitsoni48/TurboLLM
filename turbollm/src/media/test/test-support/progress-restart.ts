// Restarts for the G2b tests (checks.md: "Restarts use the daemon's real stop, and a hard kill for crash cases").
//
// - rebootOnDataDir boots the real daemon on an existing data directory through the one seam builder
//   (media-boot-seam.ts), with the inert options of test-support/test-daemon.ts and the plan's media boot seam.
// - A hard kill cannot happen inside the test's own process, so a crash is modelled by crashImageOf: a copy of the
//   data directory taken while the daemon runs, which is what a killed daemon leaves on disk (no shutdown work, the
//   SQLite WAL not checkpointed, partial files in place). Only the pid file and the start claim are left out: in a
//   real crash they name a dead process, while here they would name the test's own live one.
import { cpSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpDir } from '../../../test-support/tmp'
import { bootOnUsedFolder, type MediaDaemon, type MediaSeam } from './media-boot-seam'

export type { MediaSeam } from './media-boot-seam'

const NOT_IN_CRASH_IMAGE = new Set(['daemon.pid', 'daemon.lock'])

export type RebootedDaemon = Pick<MediaDaemon, 'origin' | 'dataDir' | 'client' | 'subscribe' | 'stop'>

/** Copies a running daemon's data directory as a hard kill would leave it. */
export function crashImageOf(dataDir: string): string {
  const image = join(tmpDir('tllm-crash-'), 'data')
  cpSync(dataDir, image, { recursive: true, filter: (source) => !NOT_IN_CRASH_IMAGE.has(basename(source)) })
  return image
}

/** Starts the daemon again on `dataDir` (its config.json as the previous run left it). */
export function rebootOnDataDir(dataDir: string, media: MediaSeam): Promise<RebootedDaemon> {
  return bootOnUsedFolder(dataDir, { media: { platform: 'desktop', ...media }, boot: {} })
}
