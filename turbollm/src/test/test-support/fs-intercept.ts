// fs-intercept (downloads-safety harness): wraps the daemon process's file-system calls on named
// paths so a test can run an action right before or after a chosen call, delay it, or make it fail
// with an errno, and records every matched call in order. It patches the CommonJS `fs` and
// `fs/promises` module objects and then syncs the ESM named exports, so `import { renameSync } from
// 'node:fs'` in daemon code sees the wrapper too; write streams reach it because `fs.WriteStream`
// calls `open`, `write` and `close` on its `fs` option, whose default is the `fs` module object.
//
// `disarm()` restores exactly the functions this intercept replaced, and only while they are still
// its own wrappers, so another helper that patched `fs` before or after it (media-store-integrity's
// fault injector) keeps its own patches.
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const fsModule = require('fs') as Record<string, unknown>
const fsPromises = require('fs/promises') as Record<string, unknown>

const SYNC_AND_CALLBACK_METHODS = [
  'existsSync',
  'statSync',
  'lstatSync',
  'statfsSync',
  'openSync',
  'open',
  'writeSync',
  'write',
  'closeSync',
  'close',
  'fsyncSync',
  'renameSync',
  'rename',
  'linkSync',
  'link',
  'copyFileSync',
  'copyFile',
  'rmSync',
  'rm',
  'unlinkSync',
  'unlink',
  'mkdirSync',
  'mkdir',
  'readFileSync',
  'writeFileSync',
] as const
const PROMISE_METHODS = ['open', 'rename', 'link', 'rm', 'unlink', 'mkdir', 'writeFile', 'copyFile'] as const

export type FsMethod =
  | (typeof SYNC_AND_CALLBACK_METHODS)[number]
  | `promises.${(typeof PROMISE_METHODS)[number]}`

/** Call kinds a rule can name without listing every form of them. */
export const CALL_KINDS = {
  presence: ['existsSync', 'statSync', 'lstatSync'],
  open: ['openSync', 'open', 'promises.open'],
  write: ['writeSync', 'write', 'writeFileSync', 'promises.writeFile'],
  close: ['closeSync', 'close'],
  rename: ['renameSync', 'rename', 'promises.rename'],
  link: ['linkSync', 'link', 'promises.link'],
  removal: ['rmSync', 'rm', 'unlinkSync', 'unlink', 'promises.rm', 'promises.unlink'],
  copy: ['copyFileSync', 'copyFile', 'promises.copyFile'],
  freeSpace: ['statfsSync'],
} as const satisfies Record<string, readonly FsMethod[]>

/** One matched call: the method, its path (the first path argument, or the path an fd was opened
 *  on), the second path of a two-path call, its order, and the errno it was failed with. */
export interface FsCall {
  seq: number
  method: FsMethod
  path: string
  target?: string
  failed?: string
}

export interface FsRule {
  /** Exact path, a path suffix (`b.gguf.part`), or a predicate. */
  path: string | ((path: string) => boolean)
  /** Match the second path of a two-path call (the rename, link or copy destination). */
  onTarget?: boolean
  methods?: readonly FsMethod[]
  /** Runs right before the original call; throwing stands for the process dying there. */
  before?: (call: FsCall) => void
  /** Runs right after the original call succeeded, before its caller sees the result. */
  after?: (call: FsCall) => void
  /** Fails the call with this errno instead of running it. */
  fail?: string
  /** Matched calls let through untouched before the rule acts (0 by default). */
  skip?: number
  /** How many matched calls the rule acts on after `skip`; every one by default. */
  times?: number
  /** Delays a callback- or promise-form call by this long before running it. */
  delayMs?: number
  /** Replaces the call's result (sync forms only), for example a statfs answer. */
  answer?: (call: FsCall) => unknown
}

export interface FsIntercept {
  /** Every call on a path some rule names, in order. */
  readonly calls: readonly FsCall[]
  rule(rule: FsRule): void
  callsOn(path: string | ((path: string) => boolean), methods?: readonly FsMethod[]): FsCall[]
  disarm(): void
}

type AnyFunction = (...args: unknown[]) => unknown

interface ArmedRule extends FsRule {
  seen: number
  acted: number
}

interface Replacement {
  owner: Record<string, unknown>
  name: string
  original: unknown
  wrapper: unknown
}

const TWO_PATH_METHODS: ReadonlySet<string> = new Set([
  'renameSync',
  'rename',
  'linkSync',
  'link',
  'copyFileSync',
  'copyFile',
  'promises.rename',
  'promises.link',
  'promises.copyFile',
])
const FD_METHODS: ReadonlySet<string> = new Set(['writeSync', 'write', 'closeSync', 'close', 'fsyncSync'])
const CALLBACK_METHODS: ReadonlySet<string> = new Set(['open', 'write', 'close', 'rename', 'link', 'copyFile', 'rm', 'unlink', 'mkdir'])

/** Arms an intercept over every method above. Call `disarm()` in `t.after`. */
export function armFsIntercept(): FsIntercept {
  const interceptor = new Interceptor()
  for (const method of SYNC_AND_CALLBACK_METHODS) interceptor.wrap(fsModule, method, method)
  for (const method of PROMISE_METHODS) interceptor.wrap(fsPromises, method, `promises.${method}`)
  syncBuiltinESMExports()
  return interceptor
}

class Interceptor implements FsIntercept {
  readonly calls: FsCall[] = []
  private readonly rules: ArmedRule[] = []
  private readonly pathOfFd = new Map<number, string>()
  private readonly replacements: Replacement[] = []
  private sequence = 0

  rule(rule: FsRule): void {
    this.rules.push({ ...rule, seen: 0, acted: 0 })
  }

  callsOn(path: FsRule['path'], methods?: readonly FsMethod[]): FsCall[] {
    return this.calls.filter(
      (call) => (methods === undefined || methods.includes(call.method)) && (matchesPath(path, call.path) || matchesPath(path, call.target)),
    )
  }

  disarm(): void {
    for (const { owner, name, original, wrapper } of this.replacements.reverse()) {
      if (owner[name] === wrapper) owner[name] = original
    }
    this.replacements.length = 0
    this.rules.length = 0
    syncBuiltinESMExports()
  }

  wrap(owner: Record<string, unknown>, name: string, method: FsMethod): void {
    const original = owner[name]
    if (typeof original !== 'function') return
    const interceptor = this
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      return interceptor.invoke(method, original as AnyFunction, this, args)
    }
    owner[name] = wrapper
    this.replacements.push({ owner, name, original, wrapper })
  }

  private invoke(method: FsMethod, original: AnyFunction, self: unknown, args: unknown[]): unknown {
    const { path, target } = this.pathsOf(method, args)
    const active = this.acting(method, path, target)
    const record: FsCall = { seq: ++this.sequence, method, path, ...(target === undefined ? {} : { target }) }
    if (active.length > 0 || this.named(path, target)) this.calls.push(record)
    const run: Invocation = { method, path, active, record, original, self, args, remember: (fd) => this.pathOfFd.set(fd, path) }
    if (CALLBACK_METHODS.has(method)) return invokeWithCallback(run)
    if (method.startsWith('promises.')) return invokeAsPromise(run)
    return invokeSync(run)
  }

  private pathsOf(method: FsMethod, args: unknown[]): { path: string; target?: string } {
    if (FD_METHODS.has(method)) return { path: this.pathOfFd.get(args[0] as number) ?? `<fd ${String(args[0])}>` }
    const path = pathText(args[0])
    return TWO_PATH_METHODS.has(method) ? { path, target: pathText(args[1]) } : { path }
  }

  private named(path: string, target: string | undefined): boolean {
    return this.rules.some((rule) => matchesPath(rule.path, path) || matchesPath(rule.path, target))
  }

  private acting(method: FsMethod, path: string, target: string | undefined): ArmedRule[] {
    return this.rules.filter((rule) => {
      if (rule.methods !== undefined && !rule.methods.includes(method)) return false
      if (!matchesPath(rule.path, rule.onTarget ? target : path)) return false
      rule.seen++
      if (rule.seen <= (rule.skip ?? 0)) return false
      if (rule.times !== undefined && rule.acted >= rule.times) return false
      rule.acted++
      return true
    })
  }
}

interface Invocation {
  method: FsMethod
  path: string
  active: ArmedRule[]
  record: FsCall
  original: AnyFunction
  self: unknown
  args: unknown[]
  remember: (fd: number) => void
}

function invokeSync(run: Invocation): unknown {
  for (const rule of run.active) rule.before?.(run.record)
  const failing = run.active.find((rule) => rule.fail !== undefined)
  if (failing?.fail !== undefined) throw failure(run, failing.fail)
  const answering = run.active.find((rule) => rule.answer !== undefined)
  const result = answering?.answer ? answering.answer(run.record) : run.original.apply(run.self, run.args)
  if (run.method === 'openSync' && typeof result === 'number') run.remember(result)
  for (const rule of run.active) rule.after?.(run.record)
  return result
}

function invokeWithCallback(run: Invocation): undefined {
  const callback = run.args[run.args.length - 1] as AnyFunction
  const rest = run.args.slice(0, -1)
  const go = (): void => {
    try {
      for (const rule of run.active) rule.before?.(run.record)
    } catch (error) {
      callback(error)
      return
    }
    const failing = run.active.find((rule) => rule.fail !== undefined)
    if (failing?.fail !== undefined) {
      callback(failure(run, failing.fail))
      return
    }
    run.original.call(run.self, ...rest, (error: unknown, ...results: unknown[]) => {
      if (error) {
        callback(error)
        return
      }
      if (run.method === 'open' && typeof results[0] === 'number') run.remember(results[0])
      try {
        for (const rule of run.active) rule.after?.(run.record)
      } catch (afterError) {
        callback(afterError)
        return
      }
      callback(null, ...results)
    })
  }
  const delay = delayOf(run.active)
  if (delay > 0) setTimeout(go, delay)
  else go()
  return undefined
}

async function invokeAsPromise(run: Invocation): Promise<unknown> {
  const delay = delayOf(run.active)
  if (delay > 0) await new Promise((done) => setTimeout(done, delay))
  for (const rule of run.active) rule.before?.(run.record)
  const failing = run.active.find((rule) => rule.fail !== undefined)
  if (failing?.fail !== undefined) throw failure(run, failing.fail)
  const result = await (run.original.apply(run.self, run.args) as Promise<unknown>)
  for (const rule of run.active) rule.after?.(run.record)
  return result
}

function failure(run: Invocation, code: string): NodeJS.ErrnoException {
  run.record.failed = code
  return Object.assign(new Error(`${code}: fs-intercept failed ${run.method} '${run.path}'`), {
    code,
    syscall: run.method,
    path: run.path,
  })
}

function delayOf(active: readonly ArmedRule[]): number {
  return Math.max(0, ...active.map((rule) => rule.delayMs ?? 0))
}

function matchesPath(rule: FsRule['path'], value: string | undefined): boolean {
  if (value === undefined) return false
  if (typeof rule === 'function') return rule(value)
  return value === rule || value === resolve(rule) || value.endsWith(rule)
}

function pathText(value: unknown): string {
  if (typeof value === 'string') return resolve(value)
  if (value instanceof URL) return resolve(value.pathname)
  if (Buffer.isBuffer(value)) return resolve(value.toString())
  return String(value)
}
