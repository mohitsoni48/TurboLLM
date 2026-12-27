// One run from Start to its end state. It owns the run's record, the pending request, the limits and everything that
// ends a run; step-performer.ts carries out the actions. Every save passes through redaction.
import { ignore } from './ignore'
import { randomUUID } from 'node:crypto'
import type { PendingRequest, Run, RunEndReason, RunState, RunStep } from '../contract/computer'
import { parseReply } from './actions'
import type { Desktop, DesktopObservation } from './desktop'
import { parseScreenReply } from './desktop-actions'
import { DesktopPerformer } from './desktop-performer'
import { buildScreenModelInput } from './desktop-prompt'
import { RunBudget } from './limits'
import type {
  ComputerPorts, ControlledBrowser, InstalledBrowser, ModelInput, ModelReply, PageObservation, PrimaryModel,
} from './ports'
import { buildModelInput, type HistoryEntry } from './prompt'
import { redactText, TypedSecrets } from './redaction'
import type { RunRepository } from './run-repository'
import { StepPerformer } from './step-performer'
import { RunTimer } from './timing'
import type { BrowserWindow } from './browser-window'

/** What a run works in: the browser it opens, or this machine's own screen. */
export type RunPlace = { target: 'browser'; browser: InstalledBrowser } | { target: 'screen' }

export interface RunContext {
  ports: ComputerPorts
  repository: RunRepository
  window: BrowserWindow
  /** Something about the run changed: tell whoever is watching. */
  changed: (runId: string) => void
  /** The run is over and no longer active. */
  ended: (session: RunSession) => void
}

/** Thrown to leave the loop of a run that has ended. */
export class RunOver extends Error {}

export interface UserAnswer {
  action: 'allow' | 'deny' | 'continue' | 'answer'
  text: string
}

interface Waiting {
  request: PendingRequest
  answered: Promise<UserAnswer>
  settle: (answer: UserAnswer) => void
}

const ACCEPTS: Record<PendingRequest['kind'], readonly UserAnswer['action'][]> = {
  approval: ['allow', 'deny'], question: ['answer'], continue: ['continue'],
}

export class RunSession {
  readonly id: string
  readonly budget = new RunBudget()
  private readonly timer: RunTimer
  private readonly controller = new AbortController()
  private readonly history: HistoryEntry[] = []
  private readonly secrets = new TypedSecrets()
  /** The run as it happened. It leaves this class only through `redactedRecord`. */
  private readonly record: Run
  private waiting: Waiting | null = null
  private readonly release: (() => void)[] = []

  constructor(
    private readonly context: RunContext,
    readonly task: string,
    private readonly model: PrimaryModel,
    private readonly place: RunPlace,
  ) {
    const { clock } = context.ports
    this.id = `${clock.now().toString(36)}-${randomUUID().slice(0, 8)}`
    this.timer = new RunTimer(clock)
    this.record = {
      id: this.id, task, model: model.name, target: place.target, state: 'running', startedAt: clock.now(), endedAt: null,
      reason: null, answer: null, steps: [], pending: null,
    }
  }

  get over(): boolean {
    return this.record.endedAt !== null
  }

  /** The run as it is now, with the request the user is asked. */
  view(): Run {
    return { ...this.redactedRecord(), pending: this.waiting?.request ?? null }
  }

  start(): void {
    const { repository, ports } = this.context
    repository.create(this.record)
    this.release.push(
      ports.model.hold(),
      ports.model.onLost(() => this.end('failed', 'model-lost')),
      this.context.window.onClosedByUser(() => this.end('stopped')),
    )
    this.context.changed(this.id)
    void this.drive()
  }

  /** The first end wins; nothing is performed after it. */
  end(state: RunState, reason: RunEndReason | null = null): void {
    if (this.over) return
    this.waiting = null
    this.record.state = state
    this.record.reason = reason
    this.record.endedAt = this.context.ports.clock.now()
    this.controller.abort()
    const ended = this.redactedRecord()
    try {
      this.context.repository.save(ended)
    } catch (e) {
      console.warn(`[computer] a run's end could not be saved (${(e as NodeJS.ErrnoException).code ?? 'unknown'})`)
      this.context.repository.keepUnsaved(ended)
    }
    for (const release of this.release.splice(0)) release()
    this.context.ended(this)
    this.context.changed(this.id)
  }

  /** `work`, or RunOver as soon as the run ends, so nothing that hangs keeps a stopped run going. */
  async live<T>(work: Promise<T>): Promise<T> {
    const { signal } = this.controller
    let onAbort: () => void = ignore
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new RunOver())
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      const value = await Promise.race([work, aborted])
      this.ensureLive()
      return value
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  ensureLive(): void {
    if (this.over) throw new RunOver()
    const limit = this.timer.ended()
    if (!limit) return
    this.end('failed', limit)
    throw new RunOver()
  }

  /** From now on every exact copy of `value` leaves the run's saved text, earlier copies included. `field` is what
   *  it was typed into, when more may be pressed into it. */
  typedSensitive(value: string, field?: number | string): void {
    this.secrets.give(value, field)
    this.save()
  }

  /** The same for a value being typed one key press at a time. Returns how to take the press back. */
  pressedSensitive(field: number | string, edit: (held: string) => string): () => void {
    const takeBack = this.secrets.press(field, edit)
    this.save()
    return () => {
      takeBack()
      this.save()
    }
  }

  savePicture(name: string, png: Uint8Array): void {
    this.saving(() => this.context.repository.savePicture(this.id, name, png))
  }

  addStep(step: Omit<RunStep, 'n'>, entry: HistoryEntry): void {
    this.history.push(entry)
    this.record.steps.push({ n: this.record.steps.length + 1, ...step })
    this.save()
    this.context.changed(this.id)
  }

  get nextStep(): number {
    return this.record.steps.length + 1
  }

  /** Asks the user and waits, however long. Time spent here does not count toward the time limit. */
  async ask(request: Omit<PendingRequest, 'id'>): Promise<UserAnswer> {
    // A page load can ask while the run does: the second request waits its turn, so that neither is lost.
    while (this.waiting) await this.live(this.waiting.answered)
    this.ensureLive()
    let settle: Waiting['settle'] = ignore
    const answered = new Promise<UserAnswer>((resolve) => { settle = resolve })
    this.waiting = { request: { id: randomUUID(), ...request }, answered, settle }
    this.timer.startWaiting()
    this.record.state = request.kind === 'approval' ? 'waiting_approval' : 'waiting_user'
    this.save()
    this.context.changed(this.id)
    return this.live(answered)
  }

  /** False when that request is gone or does not take that answer. The first answer wins. */
  answer(requestId: string, answer: UserAnswer): boolean {
    const waiting = this.waiting
    if (!waiting || waiting.request.id !== requestId || !ACCEPTS[waiting.request.kind].includes(answer.action)) return false
    this.waiting = null
    this.timer.endWaiting()
    this.record.state = 'running'
    this.context.changed(this.id)
    waiting.settle(answer)
    return true
  }

  private redactedRecord(): Run {
    const hidden = (text: string) => redactText(text, this.secrets.values)
    const { task, answer, steps } = this.record
    return {
      ...this.record,
      task: hidden(task),
      answer: answer === null ? null : hidden(answer),
      steps: steps.map((step) => ({
        ...step, target: hidden(step.target), result: hidden(step.result), reason: hidden(step.reason),
        ...(step.answer === undefined ? {} : { answer: hidden(step.answer) }),
      })),
    }
  }

  private save(): void {
    this.saving(() => this.context.repository.save(this.redactedRecord()))
  }

  /** A step that cannot be saved ends the run: nothing more is performed unrecorded. */
  private saving(write: () => void): void {
    this.ensureLive()
    try {
      write()
    } catch (e) {
      console.warn(`[computer] a run could not be saved (${(e as NodeJS.ErrnoException).code ?? 'unknown'})`)
      this.end('failed', 'save-failed')
      throw new RunOver()
    }
  }

  private async drive(): Promise<void> {
    if (this.place.target === 'screen') return this.driveScreen()
    const browser = this.place.browser
    try {
      const window = await this.live(this.context.window.open(browser))
      const performer = new StepPerformer(this, window, this.context.ports)
      window.guard?.((request) => performer.allowsDocument(request))
      try {
        while (!this.over) await this.turn(window, performer)
      } finally {
        window.guard?.(null)
      }
    } catch (e) {
      if (e instanceof RunOver) return
      // The error's text can quote the page, so only its name is logged.
      console.warn(`[computer] the browser failed (${(e as Error).name})`)
      this.end('failed', 'browser-failed')
    }
  }

  /** A screen run: the same limits, requests and step record, with the screen as what the model is shown. */
  private async driveScreen(): Promise<void> {
    const { desktop } = this.context.ports
    try {
      const why = desktop.unsupported()
      if (why) {
        this.history.push({ action: 'note', result: why })
        return this.end('failed', 'screen-failed')
      }
      // Before the wait: a stop during registration must still release it.
      this.release.push(() => desktop.release())
      const hotkey = await this.live(desktop.watchStop(() => this.end('stopped')))
      if (hotkey === 'unsupported') {
        this.history.push({ action: 'note', result: 'the system-wide stop hotkey is not available here; use Stop' })
      }
      const performer = new DesktopPerformer(this, desktop)
      while (!this.over) await this.screenTurn(desktop, performer)
    } catch (e) {
      if (e instanceof RunOver) return
      // The error's text can quote what was on the screen, so only its name is logged.
      console.warn(`[computer] the screen failed (${(e as Error).name})`)
      this.end('failed', 'screen-failed')
    }
  }

  /** One look at the screen, one reply, at most one action. */
  private async screenTurn(desktop: Desktop, performer: DesktopPerformer): Promise<void> {
    this.ensureLive()
    const observation = await this.live(desktop.observe())
    const picture = await this.live(desktop.screenshot())
    const reply = await this.replyScreen(observation, picture)
    const parsed = reply ? parseScreenReply(reply) : { action: null, ignored: 0 }
    if (!parsed.action) {
      if (this.budget.takeUnusable()) return this.end('failed', 'no-action')
      this.history.push({ action: 'reply', result: 'unusable: call exactly one of the listed tools' })
      return
    }
    const { action, ignored } = parsed
    if (action.tool === 'finish') {
      this.budget.takeFinish()
      this.record.answer = action.answer
      return this.end('finished')
    }
    if (this.budget.takeAction()) return this.end('failed', 'step-limit')
    await performer.perform(action, observation, picture)
    if (ignored > 0) this.history.push({ action: 'note', result: 'only the first tool call of your reply was performed' })
  }

  /** One observation, one reply, at most one action. */
  private async turn(window: ControlledBrowser, performer: StepPerformer): Promise<void> {
    this.ensureLive()
    const page = await this.live(window.observe())
    const picture = await this.live(window.screenshot())
    const reply = await this.reply(page, picture)
    // Nothing is done while a page load waits for the user.
    await this.live(performer.loadsAnswered())
    const parsed = reply ? parseReply(reply) : { action: null }
    if (!parsed.action) {
      if (this.budget.takeUnusable()) return this.end('failed', 'no-action')
      this.history.push({ action: 'reply', result: 'unusable: call exactly one of the listed tools' })
      return
    }
    const { action, ignored } = parsed
    if (action.tool === 'finish') {
      this.budget.takeFinish()
      this.record.answer = action.answer
      return this.end('finished')
    }
    if (this.budget.takeAction()) return this.end('failed', 'step-limit')
    await performer.perform(action, page, picture)
    if (ignored > 0) this.history.push({ action: 'note', result: 'only the first tool call of your reply was performed' })
  }

  private async replyScreen(observation: DesktopObservation, picture: Uint8Array): Promise<ModelReply | null> {
    const input = buildScreenModelInput({
      task: this.task, history: this.history, observation, picture: this.model.vision ? picture : null,
    })
    return this.askModel(input)
  }

  /** The model's reply, or null when the engine answered with an error. */
  private async reply(page: PageObservation, picture: Uint8Array): Promise<ModelReply | null> {
    const input = buildModelInput({ task: this.task, history: this.history, page, picture: this.model.vision ? picture : null })
    return this.askModel(input)
  }

  /** Sends one request to the model inside the reply limit, whatever the run is working in. */
  private async askModel(input: ModelInput): Promise<ModelReply | null> {
    const { model, clock } = this.context.ports
    this.timer.startReply()
    const deadline = this.timer.deadline()
    const watchdog = deadline && clock.setTimeout(() => {
      const limit = this.timer.ended()
      if (limit) this.end('failed', limit)
    }, deadline.at - clock.now())
    try {
      return await this.live(model.complete(input, this.controller.signal))
    } catch (e) {
      if (e instanceof RunOver || this.over) throw new RunOver()
      return null
    } finally {
      clock.clearTimeout(watchdog)
      this.timer.endReply()
    }
  }
}
