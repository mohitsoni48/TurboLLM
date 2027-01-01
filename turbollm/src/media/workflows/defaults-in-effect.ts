// Per mode, a copy of the default version last in effect and the version decided while the backend was last ready
// (MGWF-C-005, MGWF-C-101), in `<data>/media/workflows/defaults/<mode>.json`, written whole and moved into place.
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicSync } from '../../util/atomic-write'
import type { Mode } from '../domain/values'
import type { WorkflowRecord } from './domain/workflow-record'

export interface DefaultInEffect {
  keptCopy: WorkflowRecord | null
  lastDecision: number | null
}

const NONE: DefaultInEffect = { keptCopy: null, lastDecision: null }

export class DefaultsInEffect {
  private readonly dir: string
  private readonly byMode = new Map<Mode, DefaultInEffect>()

  constructor(dataDir: string, private readonly warn: (line: string) => void) {
    this.dir = join(dataDir, 'media', 'workflows', 'defaults')
  }

  read(mode: Mode): DefaultInEffect {
    const known = this.byMode.get(mode)
    if (known) return known
    const loaded = this.load(mode)
    this.byMode.set(mode, loaded)
    return loaded
  }

  write(mode: Mode, value: DefaultInEffect): void {
    const current = this.read(mode)
    if (current.lastDecision === value.lastDecision && current.keptCopy?.version === value.keptCopy?.version && current.keptCopy !== null) return
    mkdirSync(this.dir, { recursive: true })
    writeFileAtomicSync(join(this.dir, `${mode}.json`), JSON.stringify(value))
    this.byMode.set(mode, value)
  }

  private load(mode: Mode): DefaultInEffect {
    const path = join(this.dir, `${mode}.json`)
    if (!existsSync(path)) return NONE
    try {
      const value = JSON.parse(readFileSync(path, 'utf8')) as DefaultInEffect
      return { keptCopy: keptCopyOf(value.keptCopy), lastDecision: typeof value.lastDecision === 'number' ? value.lastDecision : null }
    } catch (error) {
      this.warn(`[workflows] the kept default of ${mode} is unreadable and is ignored: ${error instanceof Error ? error.message : String(error)}`)
      return NONE
    }
  }
}

/** A kept copy as this build reads it: one written before defaults stated a native size reads as stating none. */
function keptCopyOf(stored: WorkflowRecord | null | undefined): WorkflowRecord | null {
  return stored ? { ...stored, native: stored.native ?? null } : null
}
