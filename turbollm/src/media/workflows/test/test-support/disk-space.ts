// The harness's small volume (workflows checks.md, Harness), modelled at the one boundary the disk rule reads: the
// free space `statfs` reports for a folder. A test sets the free bytes of a folder tree (or makes it unreadable) and
// every `statfs` of a path inside it answers that, in this process, for the download manager and the workflow code
// alike; every other path answers as the real file system does. The patch goes through node:fs's CommonJS exports and
// `syncBuiltinESMExports`, so ESM `import { statfsSync } from 'node:fs'` bindings see it too, and `restore` gives the
// real functions back. (Refactor proposal: the manager should take its free-space probe as an injected port.)
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { resolve, sep } from 'node:path'

type Fs = typeof import('node:fs')
const fs = createRequire(import.meta.url)('node:fs') as Fs

/** One-byte blocks, so the free space is exact to the byte (the boundaries of mgwf_download_plan dp-004, dp-005). */
const BLOCK = 1

export class DiskSpace {
  private readonly volumes = new Map<string, number | 'unreadable'>()
  private readonly real = { statfsSync: fs.statfsSync, statfs: fs.statfs, promisesStatfs: fs.promises.statfs }

  /** Starts answering `statfs` for the folders this test sets. */
  static install(): DiskSpace {
    const disk = new DiskSpace()
    disk.patch()
    return disk
  }

  /** Every path inside `folder` reports `bytes` free. */
  setFree(folder: string, bytes: number): this {
    this.volumes.set(resolve(folder), Math.floor(bytes))
    return this
  }

  /** Every `statfs` inside `folder` fails, as on a share whose server does not answer it. */
  setUnreadable(folder: string): this {
    this.volumes.set(resolve(folder), 'unreadable')
    return this
  }

  restore(): void {
    fs.statfsSync = this.real.statfsSync
    fs.statfs = this.real.statfs
    fs.promises.statfs = this.real.promisesStatfs
    syncBuiltinESMExports()
  }

  private patch(): void {
    const answer = (path: unknown) => this.answer(String(path))
    const real = this.real
    fs.statfsSync = ((path: string, options?: unknown) => answer(path) ?? real.statfsSync(path, options as never)) as Fs['statfsSync']
    fs.statfs = ((path: string, ...rest: unknown[]) => {
      const callback = rest[rest.length - 1] as (error: Error | null, stats?: unknown) => void
      let fake: ReturnType<DiskSpace['answer']>
      try {
        fake = answer(path)
      } catch (error) {
        process.nextTick(() => callback(error as Error))
        return
      }
      if (fake) process.nextTick(() => callback(null, fake))
      else (real.statfs as (...a: unknown[]) => void)(path, ...rest)
    }) as Fs['statfs']
    fs.promises.statfs = (async (path: string, options?: unknown) => answer(path) ?? real.promisesStatfs(path, options as never)) as Fs['promises']['statfs']
    syncBuiltinESMExports()
  }

  /** The fake reading for `path`, null when the path is on no volume this test set; throws for an unreadable one. */
  private answer(path: string): import('node:fs').StatsFs | null {
    const target = resolve(path)
    let best: { root: string; free: number | 'unreadable' } | null = null
    for (const [root, free] of this.volumes) {
      if ((target === root || target.startsWith(root + sep)) && (!best || root.length > best.root.length)) best = { root, free }
    }
    if (!best) return null
    if (best.free === 'unreadable') throw Object.assign(new Error(`EIO: i/o error, statfs '${target}'`), { code: 'EIO', syscall: 'statfs' })
    const blocks = Math.floor(best.free / BLOCK)
    return { type: 0, bsize: BLOCK, blocks: blocks * 4 + 1024, bfree: blocks, bavail: blocks, files: 1_000_000, ffree: 1_000_000 }
  }
}
