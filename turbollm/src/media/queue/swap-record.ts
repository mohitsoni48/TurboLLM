// The durable swap record (MGEN-C-060.3, MGEN-C-060.5, MGEN-C-109): the chat model the queue unloaded, with its load
// options, written before the queue takes the GPU and cleared once the model is loaded again or a user's load took its
// place. A daemon stopped mid-swap reloads it at the next start instead of "Load the last model at startup".
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { StartOpts } from '../../engines/manager'
import { writeFileAtomicSync } from '../../util/atomic-write'

export class SwapRecord {
  readonly path: string

  constructor(dataDir: string) {
    this.path = join(dataDir, 'media', 'swap-record.json')
  }

  /** The recorded model and options, or null when none is recorded or the file cannot be read. */
  read(): StartOpts | null {
    if (!existsSync(this.path)) return null
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as { opts?: StartOpts }
      return parsed.opts?.model && parsed.opts.engine ? parsed.opts : null
    } catch (error) {
      console.warn(`[media] the swap record ${this.path} is unreadable, so it is ignored: ${String(error)}`)
      return null
    }
  }

  write(opts: StartOpts): void {
    mkdirSync(dirname(this.path), { recursive: true })
    writeFileAtomicSync(this.path, JSON.stringify({ opts }))
  }

  clear(): void {
    rmSync(this.path, { force: true })
  }
}
