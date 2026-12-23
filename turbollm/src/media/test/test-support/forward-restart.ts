// A daemon restart for the media flows (checks.md, Harness: "Restarts use the daemon's real stop, and a hard kill for
// crash cases"): the running daemon is closed and a new one is booted on the same data directory, reading the same
// config.json, through the one seam builder (media-boot-seam.ts). With no change given, the replacement boots with
// every seam of the first boot: the same backend instances, clock, platform, workflows, gallery, nsfw and other boot
// options (test-support TSUP-C-020.2, TSUP-C-020.4). In-process, a hard kill cannot be had: close() stands in for it,
// and a test that needs a crash says so. The new daemon binds a new free loopback port, so its origin differs.
import { bootOnUsedFolder, type MediaDaemon, type MediaSeam, mergeSeams, type OtherBootOptions } from './media-boot-seam'

export type { MediaSeam } from './media-boot-seam'

/** Stops `daemon` and boots its replacement on the same data directory with its seams, changed by `media` and
 *  `boot` where given. The replacement's background judging of pending items waits for the caller's first event
 *  subscription (media-boot-seam.ts, bootOnUsedFolder). */
export async function restartMediaDaemon(daemon: MediaDaemon, media: Partial<MediaSeam> = {}, boot: OtherBootOptions = {}): Promise<MediaDaemon> {
  await daemon.stop()
  return bootOnUsedFolder(daemon.dataDir, mergeSeams(daemon.seam, { media, boot }))
}

/** Boots a daemon on an existing data directory (its config.json as the last run saved it), on the desktop platform
 *  unless `media` says otherwise; its background judging waits for the caller's first event subscription. */
export function bootOnDataDir(dataDir: string, media: MediaSeam = {}, boot: OtherBootOptions = {}): Promise<MediaDaemon> {
  return bootOnUsedFolder(dataDir, { media: { platform: 'desktop', ...media }, boot })
}
