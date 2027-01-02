// The seams the Computer tests drive, and fakes for them. The seam plan (computer-use/browser-agent, windows-node)
// names the modules, ports and functions; the signatures here are the test author's, and production code matches them
// structurally.
//
// Modules, all under src/computer/:
//   availability.ts       evaluateAvailability(input) -> { offered, startAvailable, texts }
//   browser-choice.ts     chooseBrowser({ os, installed: BrowserId[], profileBrowser }) -> { browser, text, missing }
//   limits.ts             new RunBudget(): takeUnusable() -> 'no-action' | null, takeAction() -> 'step-limit' | null,
//                         counted
//   timing.ts             new RunTimer(clock): startReply(), endReply(), startWaiting(), endWaiting(),
//                         ended() -> 'reply-limit' | 'time-limit' | null (whichever was reached first)
//   navigation-policy.ts  decideNavigation({ url, task, own: OwnAddressList }) -> { decision }
//   risk.ts               assessRisk(input) -> { asks, signals }
//   redaction.ts          redactRun(fields, typedValues) -> fields
//   computer-service.ts   createComputerService(ComputerPorts) -> ComputerService
//   agent-model.ts        createAgentModel(deps) -> AgentModel (the adapter over Manager, scanner, callChatUpstream)
//   browser-locator.ts    createBrowserLocator() -> BrowserLocator
//   browser-launcher.ts   createBrowserLauncher({ extraArgs }) -> BrowserLauncher
// boot.ts: BootOptions.computer?: Partial<ComputerPorts> (tests only) replaces the named ports.
//
// Model tool calls (one per reply is performed): open_url{url}, go_back, click{ref}, type{ref,text},
// select{ref,value}, press_key{key,ref?}, scroll{direction}, wait, answer_dialog{accept},
// ask_user{question,needs:'answer'|'window'}, finish{answer}. Each may carry reason and risky:boolean.
// Step.action is the tool name; a refused step's result and the next model input carry: denied, blocked or missing.
// Page content sits between two marker lines carrying the same random token (12 characters or more, with a digit),
// new per request.
//
// HTTP under /api/v1/computer:
//   GET /                -> Overview            GET /events   SSE; any event means "read again"
//   POST /runs {task}    -> { id }              GET /runs     -> { runs: RunSummary[] } newest first
//   GET /runs/:id        -> Run                 POST /runs/:id/stop
//   POST /runs/:id/requests/:requestId { action: 'allow'|'deny'|'continue'|'answer', text? }
//   DELETE /runs/:id     DELETE /runs           GET /runs/:id/pictures/:name        DELETE /browser-data
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type Desktop, type DesktopAction, type DesktopObservation, type DesktopResult, type DesktopWindow, sameWindow } from '../../computer/desktop'

export type BrowserId = 'chrome' | 'edge' | 'chromium'

export interface InstalledBrowser {
  id: BrowserId
  executable: string
}

export interface PrimaryModel {
  key: string
  name: string
  chat: boolean
  vision: boolean
}

export interface ToolCall {
  name: string
  /** JSON text, as OpenAI tool calls carry it. */
  arguments: string
}

export interface ModelReply {
  content: string
  toolCalls: ToolCall[]
}

export interface ModelInput {
  messages: unknown[]
  tools?: unknown[]
}

export interface AgentModel {
  primary(): PrimaryModel | null
  complete(input: ModelInput, signal: AbortSignal): Promise<ModelReply>
  /** Keeps the model loaded until the returned function is called. */
  hold(): () => void
  /** Called when the model is unloaded, replaced or its engine stops. Returns the unsubscribe. */
  onLost(listener: () => void): () => void
}

export interface PageElement {
  ref: string
  kind: 'button' | 'link' | 'field' | 'select'
  name: string
  accessibleName?: string
  field?: { type?: string; autocomplete?: string; label?: string }
  form?: { method: 'get' | 'post'; action?: string; searchRole?: boolean; singleSearchBox?: boolean }
}

export interface PageObservation {
  url: string
  title: string
  text: string
  elements: PageElement[]
  dialog?: { kind: 'alert' | 'confirm' | 'prompt'; message: string }
}

export type PageAction =
  | { type: 'open'; url: string }
  | { type: 'back' }
  | { type: 'click'; ref: string }
  | { type: 'type'; ref: string; text: string }
  | { type: 'select'; ref: string; value: string }
  | { type: 'key'; key: string; ref?: string }
  | { type: 'scroll'; direction: string }
  | { type: 'wait' }
  | { type: 'dialog'; accept: boolean }

export interface ActResult {
  ok: boolean
  note?: string
}

export interface ControlledBrowser {
  observe(): Promise<PageObservation>
  act(action: PageAction): Promise<ActResult>
  /** PNG bytes, sensitive fields covered. */
  screenshot(): Promise<Uint8Array>
  close(): Promise<void>
  /** The window was closed by someone else. */
  onClosed(listener: () => void): void
}

export interface BrowserLocator {
  installed(): InstalledBrowser[] | Promise<InstalledBrowser[]>
}

export interface BrowserLauncher {
  launch(options: { browser: InstalledBrowser; profileDir: string }): Promise<ControlledBrowser>
}

export interface Clock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface OwnAddressList {
  appPort: number
  enginePorts: number[]
  publishedHosts: string[]
  machineNames: string[]
}

export interface ComputerPorts {
  /** The config store: its directory is the data folder, daemon.experimental.computer the setting. */
  store: unknown
  model: AgentModel
  desktopAvailable: () => boolean
  desktop: Desktop
  locator: BrowserLocator
  launcher: BrowserLauncher
  ownAddresses: () => OwnAddressList
  resolver: (host: string) => Promise<string[]>
  clock: Clock
}

export interface ComputerService {
  /** At start: runs that never ended read interrupted. */
  markInterrupted(): void | Promise<void>
  shutdown(): Promise<void>
}

export type RunState =
  | 'running' | 'waiting_approval' | 'waiting_user' | 'finished' | 'failed' | 'stopped' | 'interrupted'

export interface Step {
  n: number
  answer?: string
  action: string
  target: string
  result: string
  reason: string
  decision?: 'allow' | 'deny'
  picture?: string
}

export interface PendingRequest {
  id: string
  kind: 'approval' | 'question' | 'continue'
  site?: string
  target?: string
  risks?: string[]
  text?: string
  sensitive?: boolean
  question?: string
  picture?: string
}

export interface Run {
  id: string
  target?: string
  task: string
  model: string
  state: RunState
  startedAt: number
  endedAt: number | null
  reason: string | null
  answer: string | null
  steps: Step[]
  pending: PendingRequest | null
}

export interface Overview {
  offered: boolean
  screenAvailable?: boolean
  screenNote?: string
  startAvailable: boolean
  texts: string[]
  browser: { id: BrowserId } | null
  missingBrowser?: BrowserId
  activeRun: Run | null
}

// ── Fakes ──

export function call(name: string, args: Record<string, unknown> = {}): ModelReply {
  return { content: '', toolCalls: [{ name, arguments: JSON.stringify(args) }] }
}
export const click = (ref: string, extra: Record<string, unknown> = {}) => call('click', { ref, ...extra })
export const finish = (answer = 'done') => call('finish', { answer })
export const prose = (content = 'I would click the button.'): ModelReply => ({ content, toolCalls: [] })
export const many = (n: number, reply: ModelReply): ModelReply[] => Array.from({ length: n }, () => reply)

export interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
}
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

export type Scripted = ModelReply | Deferred<ModelReply> | ((input: ModelInput) => ModelReply)

export class ScriptedModel implements AgentModel {
  model: PrimaryModel | null = { key: 'fixture-model', name: 'Fixture Model', chat: true, vision: false }
  script: Scripted[] = []
  inputs: ModelInput[] = []
  aborted = 0
  holds = 0
  released = 0
  private lost = new Set<() => void>()

  primary(): PrimaryModel | null {
    return this.model
  }

  complete(input: ModelInput, signal: AbortSignal): Promise<ModelReply> {
    this.inputs.push(structuredClone(input))
    const next = this.script.shift() ?? deferred<ModelReply>()
    if (typeof next === 'function') return Promise.resolve(next(input))
    const reply = 'promise' in next ? next.promise : Promise.resolve(next)
    return new Promise((resolve, reject) => {
      const abort = () => { this.aborted++; reject(new DOMException('aborted', 'AbortError')) }
      if (signal.aborted) return abort()
      signal.addEventListener('abort', abort, { once: true })
      void reply.then(resolve)
    })
  }

  hold(): () => void {
    this.holds++
    return () => { this.released++ }
  }

  onLost(listener: () => void): () => void {
    this.lost.add(listener)
    return () => { this.lost.delete(listener) }
  }

  lose(): void {
    this.model = null
    for (const listener of [...this.lost]) listener()
  }
}

export const button = (ref: string, name: string, extra: Partial<PageElement> = {}): PageElement =>
  ({ ref, kind: 'button', name, ...extra })
export const passwordField = (ref: string): PageElement =>
  ({ ref, kind: 'field', name: 'Password', field: { type: 'password', label: 'Password' } })

/** One page the test edits; it records what was done to it. */
export class FakePage implements ControlledBrowser {
  url = 'https://example.org/'
  text = 'Fixture page'
  elements: PageElement[] = [button('e1', 'Next page'), button('e2', 'Send'), passwordField('e3')]
  acts: PageAction[] = []
  observations = 0
  closed = false
  onAct: (action: PageAction) => ActResult | Promise<ActResult> | undefined = () => undefined
  private closeListeners: (() => void)[] = []

  async observe(): Promise<PageObservation> {
    this.observations++
    return structuredClone({ url: this.url, title: 'Fixture', text: this.text, elements: this.elements })
  }

  async act(action: PageAction): Promise<ActResult> {
    this.acts.push(action)
    const result = await this.onAct(action)
    if (action.type === 'open' && (!result || result.ok)) this.url = action.url
    return result ?? { ok: true }
  }

  async screenshot(): Promise<Uint8Array> {
    return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, this.observations & 0xff])
  }

  async close(): Promise<void> {
    this.closed = true
  }

  onClosed(listener: () => void): void {
    this.closeListeners.push(listener)
  }

  closeByUser(): void {
    this.closed = true
    for (const listener of this.closeListeners) listener()
  }
}

export class FakeBrowsers implements BrowserLocator, BrowserLauncher {
  ids: BrowserId[] = ['chrome']
  launched: { id: BrowserId; profileDir: string }[] = []
  failWith: Error | null = null
  page = new FakePage()

  installed() {
    return this.ids.map((id) => ({ id, executable: join('fake', id) }))
  }

  async launch({ browser, profileDir }: { browser: { id: BrowserId }; profileDir: string }): Promise<ControlledBrowser> {
    this.launched.push({ id: browser.id, profileDir })
    if (this.failWith) throw this.failWith
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(join(profileDir, `signed-in-with-${browser.id}`), 'session')
    this.page.closed = false
    return this.page
  }
}

export class FakeClock implements Clock {
  private time = Date.UTC(2026, 0, 1)
  private timers = new Map<number, { at: number; fn: () => void }>()
  private nextId = 1

  now = (): number => this.time

  setTimeout = (fn: () => void, ms: number): number => {
    const id = this.nextId++
    this.timers.set(id, { at: this.time + ms, fn })
    return id
  }

  clearTimeout = (handle: unknown): void => {
    this.timers.delete(handle as number)
  }

  advance(ms: number): void {
    const end = this.time + ms
    for (;;) {
      const due = [...this.timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      this.timers.delete(due[0])
      this.time = due[1].at
      due[1].fn()
    }
    this.time = end
  }
}

/** A screen that records what it is asked to do, so a run can be driven without a real desktop. */
export class FakeDesktop implements Desktop {
  /** Set to say why this machine's screen cannot be controlled. */
  reason: string | null = null
  observation: DesktopObservation = {
    screen: { width: 1280, height: 800 },
    pointer: { x: 0, y: 0 },
    window: { id: 'w1', title: 'Notes', app: 'notes' },
  }
  acts: DesktopAction[] = []
  hotkey: 'registered' | 'unsupported' = 'registered'
  shots = 0
  released = 0
  private onPress: (() => void) | null = null

  unsupported(): string | null {
    return this.reason
  }

  async observe(): Promise<DesktopObservation> {
    return this.observation
  }

  /** The window at a point: the observed one, until a test puts another there. */
  at: (x: number, y: number) => DesktopWindow | null = () => this.observation.window

  async windowAt(x: number, y: number): Promise<DesktopWindow | null> {
    return this.at(x, y)
  }

  async act(action: DesktopAction, expected: DesktopWindow | null): Promise<DesktopResult> {
    const { pointer, window } = this.observation
    const reached = 'x' in action ? this.at(action.x, action.y) : action.type === 'scroll' ? this.at(pointer.x, pointer.y) : window
    if (!sameWindow(reached, expected)) return { ok: false, changed: true }
    this.acts.push(action)
    return { ok: true }
  }

  async screenshot(): Promise<Uint8Array> {
    this.shots++
    // A one-pixel PNG: enough for a step to save and the app to fetch.
    return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  }

  async watchStop(onPress: () => void): Promise<'registered' | 'unsupported'> {
    this.onPress = onPress
    return this.hotkey
  }

  release(): void {
    this.released++
    this.onPress = null
  }

  /** Presses the system-wide hotkey, as the desktop would. */
  pressStop(): void {
    this.onPress?.()
  }
}
