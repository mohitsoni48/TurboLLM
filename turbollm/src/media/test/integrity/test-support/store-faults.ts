// The fault injector of media-store-integrity checks.md (Harness), in the daemon under test and in the test build only:
// it adds no route and no boot option (seam plan section 3.1).
//
// - File calls: the move, rename, link or copy whose destination is `<data>/media/<media ID>`, and the removal of such
//   a path, through `fs/promises` (rename, link, copyFile, cp, rm, unlink) and `fs` (their *Sync forms). The patched
//   functions reach the daemon's ES module imports through `syncBuiltinESMExports`. Calls on any other path, or on
//   another daemon's data folder, pass through uncounted.
// - Record writes: every statement the daemon's database handle prepares that writes `media_items`, and every one that
//   writes a `generation_jobs` row with state `done` (the job's `done` write).
//
// Each armed fault counts its calls from arming, acts on the Nth and is then spent. Every call seen is logged with its
// time, media ID or job ID and outcome. `disarm` puts back only what this injector replaced: a later intercept on the
// same function stays in place and this one becomes a pass-through.
import assert from 'node:assert/strict'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import type { SqlDb, SqlStatement } from '../../../../chat/store/sqlite-adapter'
import { crashImageOf } from '../../test-support/progress-restart'

const requireBuiltin = createRequire(import.meta.url)
const fsModule = requireBuiltin('node:fs') as Record<string, unknown>
const fsPromises = requireBuiltin('node:fs/promises') as Record<string, unknown>

const MEDIA_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ANY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WRITE_VERB = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i
const MEDIA_TABLE = /\bmedia_items\b/i
const JOB_TABLE = /\bgeneration_jobs\b/i
const HELD_DEADLINE_MS = 30_000

/** Moves whose destination is the media path come first, removals of the media path second. */
const ASYNC_MOVES = ['rename', 'link', 'copyFile', 'cp'] as const
const ASYNC_REMOVALS = ['rm', 'unlink'] as const
const SYNC_MOVES = ['renameSync', 'linkSync', 'copyFileSync', 'cpSync'] as const
const SYNC_REMOVALS = ['rmSync', 'unlinkSync'] as const

export type FaultedCall = 'move' | 'remove' | 'record_write' | 'done_write'

export type Fault =
  | { fail: FaultedCall; nth: number; match?: RegExp }
  | { hold: 'before_move' | 'after_move'; nth: number }
  | { crashImageAt: 'before_done_write'; nth: number }
  | { delayMovesMs: number }

export type Outcome = 'ran' | 'failed' | 'held' | 'released' | 'imaged' | 'delayed' | 'not_holdable'

export interface FaultLogEntry {
  at: number
  call: FaultedCall
  /** The function or statement: `rename`, `rmSync`, or the first 60 characters of the SQL. */
  via: string
  mediaId: string | null
  jobId: string | null
  outcome: Outcome
}

interface ArmedFault {
  fault: Fault
  seen: number
  spent: boolean
}

interface Patch {
  target: Record<string, unknown>
  name: string
  previous: unknown
  installed: unknown
}

/** An I/O error shaped as the file system or SQLite raises it. */
export function injectedIoError(call: FaultedCall, via: string, path: string | null): NodeJS.ErrnoException {
  const error = new Error(`EIO: i/o error (injected by the store fault injector), ${via}${path ? ` '${path}'` : ''}`) as NodeJS.ErrnoException & {
    errcode?: number
    errstr?: string
  }
  error.code = call === 'record_write' || call === 'done_write' ? 'SQLITE_IOERR' : 'EIO'
  error.errno = -5
  error.syscall = via
  if (path) error.path = path
  return error
}

export class StoreFaults {
  readonly log: FaultLogEntry[] = []
  private readonly armed: ArmedFault[] = []
  private readonly patches: Patch[] = []
  private readonly gates: (() => void)[] = []
  private readonly heldWaiters: { resolve: (entry: FaultLogEntry) => void; reject: (error: Error) => void }[] = []
  private readonly mediaDir: string
  private active = true
  private image: string | null = null
  private readonly imageWaiters: ((image: string) => void)[] = []

  private constructor(private readonly dataDir: string) {
    this.mediaDir = resolve(join(dataDir, 'media'))
  }

  /** Interposes on the daemon whose data folder is `dataDir` and whose database handle is `db`; disarmed when `t`
   *  ends, whatever the test's outcome. */
  static install(t: TestContext, daemon: { dataDir: string; deps: { db: { handle: SqlDb } } }): StoreFaults {
    const faults = new StoreFaults(daemon.dataDir)
    faults.interposeFiles()
    faults.interposeStatements(daemon.deps.db.handle)
    t.after(() => faults.disarm())
    return faults
  }

  /** Arms one fault; its count starts now. Answers the log position at arming, for `mediaIds(since)`. */
  arm(fault: Fault): number {
    this.armed.push({ fault, seen: 0, spent: false })
    return this.log.length
  }

  /** Resolves with the log entry of the first call held after now (or already held and not yet released). */
  held(deadlineMs = HELD_DEADLINE_MS): Promise<FaultLogEntry> {
    const waiting = this.log.find((entry) => entry.outcome === 'held' && !this.wasReleased(entry))
    if (waiting) return Promise.resolve(waiting)
    return new Promise<FaultLogEntry>((resolveHeld, rejectHeld) => {
      const timer = setTimeout(() => rejectHeld(new Error(`no call was held within ${deadlineMs} ms; fault log: ${this.describeLog()}`)), deadlineMs)
      this.heldWaiters.push({
        resolve: (entry) => {
          clearTimeout(timer)
          resolveHeld(entry)
        },
        reject: (error) => {
          clearTimeout(timer)
          rejectHeld(error)
        },
      })
    })
  }

  /** Lets every held call go on. */
  releaseAll(): void {
    for (const release of this.gates.splice(0)) release()
  }

  /** The crash image taken by a `crashImageAt` fault, once it has been taken. */
  imaged(deadlineMs = HELD_DEADLINE_MS): Promise<string> {
    if (this.image) return Promise.resolve(this.image)
    return new Promise<string>((resolveImage, rejectImage) => {
      const timer = setTimeout(() => rejectImage(new Error(`no crash image was taken within ${deadlineMs} ms; fault log: ${this.describeLog()}`)), deadlineMs)
      this.imageWaiters.push((image) => {
        clearTimeout(timer)
        resolveImage(image)
      })
    })
  }

  /** The log entries with `outcome` for `call`; fails naming the log when there is none (a fault that never fired). */
  fired(call: FaultedCall, outcome: Outcome, what: string, since = 0): FaultLogEntry[] {
    const entries = this.log.slice(since).filter((entry) => entry.call === call && entry.outcome === outcome)
    assert.ok(entries.length > 0, `${what}: the fault injector shows no ${call} ${outcome}; log: ${this.describeLog()}`)
    return entries
  }

  /** Media IDs of the moves into place the log saw from position `since`, in order, each once. */
  movedIds(since = 0): string[] {
    return unique(this.log.slice(since).filter((entry) => entry.call === 'move' && entry.mediaId).map((entry) => entry.mediaId as string))
  }

  /** Media IDs any call logged from position `since` named (moves, removals, record writes), each once: the IDs the
   *  store gave an attempt that began there. */
  mediaIds(since = 0): string[] {
    return unique(this.log.slice(since).flatMap((entry) => (entry.mediaId ? [entry.mediaId] : [])))
  }

  describeLog(): string {
    return JSON.stringify(this.log.map((e) => `${e.call}:${e.via}:${e.mediaId ?? e.jobId ?? '-'}:${e.outcome}`))
  }

  /** Releases every held call, ends every armed fault and puts back what this injector replaced. */
  disarm(): void {
    if (!this.active) return
    this.active = false
    this.releaseAll()
    for (const waiter of this.heldWaiters.splice(0)) waiter.reject(new Error('the fault injector was disarmed before any call was held'))
    for (const patch of this.patches.splice(0).reverse()) {
      if (patch.target[patch.name] === patch.installed) restoreProperty(patch)
    }
    syncBuiltinESMExports()
  }

  private wasReleased(held: FaultLogEntry): boolean {
    return this.log.some((entry) => entry.outcome === 'released' && entry.at >= held.at && entry.mediaId === held.mediaId && entry.call === held.call)
  }

  private interposeFiles(): void {
    for (const name of ASYNC_MOVES) this.patch(fsPromises, name, (previous) => this.asyncFileCall('move', name, previous, 1))
    for (const name of ASYNC_REMOVALS) this.patch(fsPromises, name, (previous) => this.asyncFileCall('remove', name, previous, 0))
    for (const name of SYNC_MOVES) this.patch(fsModule, name, (previous) => this.syncFileCall('move', name, previous, 1))
    for (const name of SYNC_REMOVALS) this.patch(fsModule, name, (previous) => this.syncFileCall('remove', name, previous, 0))
    syncBuiltinESMExports()
  }

  private interposeStatements(db: SqlDb): void {
    this.patch(db as unknown as Record<string, unknown>, 'prepare', (previous) => {
      const prepare = previous as (sql: string) => SqlStatement
      return (sql: string) => {
        const statement = prepare.call(db, sql)
        if (!this.active || !WRITE_VERB.test(sql)) return statement
        if (MEDIA_TABLE.test(sql)) return this.watchedStatement(statement, sql, 'record_write')
        if (JOB_TABLE.test(sql)) return this.watchedStatement(statement, sql, 'done_write')
        return statement
      }
    })
  }

  private patch(target: Record<string, unknown>, name: string, wrap: (previous: unknown) => unknown): void {
    const previous = target[name]
    if (typeof previous !== 'function') return
    const installed = wrap(previous)
    this.patches.push({ target, name, previous: Object.getOwnPropertyDescriptor(target, name), installed })
    target[name] = installed
  }

  private asyncFileCall(call: 'move' | 'remove', via: string, previous: unknown, pathArgument: number) {
    const original = previous as (...args: unknown[]) => Promise<unknown>
    return async (...args: unknown[]) => {
      const mediaId = this.active ? this.mediaIdOfPath(args[pathArgument]) : null
      if (!mediaId) return original(...args)
      const action = this.claim(call)
      const entry = (outcome: Outcome) => this.record({ call, via, mediaId, jobId: null, outcome })
      if (action?.kind === 'fail') {
        entry('failed')
        throw injectedIoError(call, via, String(args[pathArgument]))
      }
      if (action?.kind === 'delay') {
        entry('delayed')
        await new Promise((done) => setTimeout(done, action.ms))
      }
      if (action?.kind === 'before_move') await this.holdHere(entry)
      const result = await original(...args)
      entry('ran')
      if (action?.kind === 'after_move') await this.holdHere(entry)
      return result
    }
  }

  private syncFileCall(call: 'move' | 'remove', via: string, previous: unknown, pathArgument: number) {
    const original = previous as (...args: unknown[]) => unknown
    return (...args: unknown[]) => {
      const mediaId = this.active ? this.mediaIdOfPath(args[pathArgument]) : null
      if (!mediaId) return original(...args)
      const action = this.claim(call)
      const entry = (outcome: Outcome) => this.record({ call, via, mediaId, jobId: null, outcome })
      if (action?.kind === 'fail') {
        entry('failed')
        throw injectedIoError(call, via, String(args[pathArgument]))
      }
      if (action && action.kind !== 'delay') {
        const notHoldable = entry('not_holdable')
        for (const waiter of this.heldWaiters.splice(0)) waiter.reject(new Error(`${via} of ${mediaId} is synchronous, so it cannot be held: ${JSON.stringify(notHoldable)}`))
      }
      const result = original(...args)
      entry('ran')
      return result
    }
  }

  private watchedStatement(statement: SqlStatement, sql: string, call: 'record_write' | 'done_write'): SqlStatement {
    const run = (...params: unknown[]) => {
      const values = parameterValues(params)
      const counts = call === 'record_write' || values.includes('done') || /'done'/.test(sql)
      if (!this.active || !counts) return (statement.run as (...p: unknown[]) => ReturnType<SqlStatement['run']>)(...params)
      const firstId = values.find((value): value is string => typeof value === 'string' && ANY_UUID.test(value)) ?? null
      const ids = call === 'record_write' ? { mediaId: firstId, jobId: null } : { mediaId: null, jobId: firstId }
      const via = sql.replace(/\s+/g, ' ').trim().slice(0, 60)
      const action = this.claim(call, sql)
      if (action?.kind === 'image') {
        this.takeImage()
        this.record({ call, via, ...ids, outcome: 'imaged' })
        throw injectedIoError(call, via, null)
      }
      if (action?.kind === 'fail') {
        this.record({ call, via, ...ids, outcome: 'failed' })
        throw injectedIoError(call, via, null)
      }
      const result = (statement.run as (...p: unknown[]) => ReturnType<SqlStatement['run']>)(...params)
      this.record({ call, via, ...ids, outcome: 'ran' })
      return result
    }
    return new Proxy(statement, {
      get(target, property) {
        if (property === 'run') return run
        const value = Reflect.get(target, property, target) as unknown
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
      },
    })
  }

  /** Counts one call against every armed fault for it and answers the action of the one whose Nth call it is. */
  private claim(call: FaultedCall, sql = ''): { kind: 'fail' | 'image' | 'before_move' | 'after_move' } | { kind: 'delay'; ms: number } | null {
    let action: ReturnType<StoreFaults['claim']> = null
    for (const armed of this.armed) {
      if (armed.spent) continue
      const { fault } = armed
      if ('delayMovesMs' in fault) {
        if (call === 'move' && !action) action = { kind: 'delay', ms: fault.delayMovesMs }
        continue
      }
      if (!faultCounts(fault, call, sql)) continue
      armed.seen++
      if (armed.seen !== fault.nth) continue
      armed.spent = true
      if ('fail' in fault) action = { kind: 'fail' }
      else if ('hold' in fault) action = { kind: fault.hold }
      else action = { kind: 'image' }
    }
    return action
  }

  private async holdHere(entry: (outcome: Outcome) => FaultLogEntry): Promise<void> {
    const held = entry('held')
    const gate = new Promise<void>((release) => this.gates.push(release))
    for (const waiter of this.heldWaiters.splice(0)) waiter.resolve(held)
    if (!this.active) this.releaseAll()
    await gate
    entry('released')
  }

  private takeImage(): void {
    const image = crashImageOf(this.dataDir)
    this.image = image
    for (const waiter of this.imageWaiters.splice(0)) waiter(image)
  }

  private record(entry: Omit<FaultLogEntry, 'at'>): FaultLogEntry {
    const logged = { at: performance.now(), ...entry }
    this.log.push(logged)
    return logged
  }

  private mediaIdOfPath(path: unknown): string | null {
    if (typeof path !== 'string' && !(path instanceof URL)) return null
    const full = resolve(path instanceof URL ? path.pathname : path)
    const name = basename(full)
    return dirname(full) === this.mediaDir && MEDIA_ID.test(name) ? name : null
  }
}

function faultCounts(fault: Exclude<Fault, { delayMovesMs: number }>, call: FaultedCall, sql: string): boolean {
  if ('hold' in fault) return call === 'move'
  if ('crashImageAt' in fault) return call === 'done_write'
  if (fault.fail !== call) return false
  return !fault.match || fault.match.test(sql)
}

function parameterValues(params: unknown[]): unknown[] {
  if (params.length === 1 && params[0] !== null && typeof params[0] === 'object' && !(params[0] instanceof Uint8Array)) {
    return Object.values(params[0] as Record<string, unknown>)
  }
  return params
}

function restoreProperty(patch: Patch): void {
  const descriptor = patch.previous as PropertyDescriptor | undefined
  if (descriptor) Object.defineProperty(patch.target, patch.name, descriptor)
  else delete patch.target[patch.name]
}

function unique(ids: string[]): string[] {
  return [...new Set(ids)]
}
