// Carries out one screen action: names what it would touch, decides whether it may run or must ask, performs it once
// and records the step with a picture of the screen. The run, the approval request and the step record are the
// browser's; only what the action reaches is different.
import type { PendingRequest, RiskSignal } from '../contract/computer'
import type { Desktop, DesktopObservation } from './desktop'
import { desktopAction, type ScreenStepAction } from './desktop-actions'
import { assessDesktopRisk, typesIntoSecret } from './desktop-risk'
import type { HistoryEntry } from './prompt'
import type { RunSession } from './run-session'

interface Outcome {
  target: string
  result: string
  decision?: 'allow' | 'deny'
  answer?: string
}

/** What a step says it touches, in words the user reads. */
export function screenTarget(action: ScreenStepAction, observation: DesktopObservation): string {
  switch (action.tool) {
    case 'screen_click':
    case 'screen_double_click':
      return `the screen at ${action.x}, ${action.y}`
    case 'screen_type':
      return observation.window ? `the focused field in ${observation.window.title || observation.window.app}` : 'the focused field'
    case 'screen_key':
      return action.key
    case 'screen_scroll':
      return action.direction
    case 'ask_user':
      return action.question
    case 'wait':
      return 'a moment'
  }
}

/** What an approval is bound to: the window the action lands in and where on the screen it goes. */
const binding = (observation: DesktopObservation, action: ScreenStepAction): string =>
  JSON.stringify([observation.window?.id ?? null, action.tool, 'x' in action ? [action.x, action.y] : null])

export class DesktopPerformer {
  constructor(
    private readonly run: RunSession,
    private readonly desktop: Desktop,
  ) {}

  async perform(action: ScreenStepAction, observation: DesktopObservation, picture: Uint8Array): Promise<void> {
    if (action.tool === 'ask_user') return this.askUser(action, picture)
    if (action.tool === 'wait') {
      await this.run.live(new Promise((resolve) => setTimeout(resolve, 700)))
      return this.record(action, { target: 'a moment', result: 'done' })
    }
    const target = screenTarget(action, observation)
    const secret = action.tool === 'screen_type' && typesIntoSecret(observation.window)
    const { asks, signals } = assessDesktopRisk({
      tool: action.tool, key: 'key' in action ? action.key : undefined, text: 'text' in action ? action.text : undefined, window: observation.window, modelMarks: action.risky,
    })
    if (!asks) return this.record(action, { target, result: await this.act(action, secret) })
    const answer = await this.run.ask(this.approval(action, observation, target, signals, secret, picture))
    if (answer.action !== 'allow') return this.record(action, { target, result: 'denied', decision: 'deny' })
    if (await this.changed(observation, action)) {
      return this.record(action, { target, result: 'changed', decision: 'allow' })
    }
    return this.record(action, { target, result: await this.act(action, secret), decision: 'allow' })
  }

  /** Whether the window or the place the user was asked about is no longer what the screen shows. */
  private async changed(before: DesktopObservation, action: ScreenStepAction): Promise<boolean> {
    const now = await this.run.live(this.desktop.observe())
    return binding(now, action) !== binding(before, action)
  }

  private approval(
    action: ScreenStepAction, observation: DesktopObservation, target: string, risks: RiskSignal[], secret: boolean,
    picture: Uint8Array,
  ): Omit<PendingRequest, 'id'> {
    const text = action.tool === 'screen_type' ? action.text : undefined
    return {
      kind: 'approval',
      site: observation.window?.title || observation.window?.app || 'This screen',
      target,
      risks,
      ...(text === undefined ? {} : { text, sensitive: secret }),
      picture: this.requestPicture(picture),
    }
  }

  private requestPicture(png: Uint8Array): string {
    const name = `request-${this.run.nextStep}.png`
    this.run.savePicture(name, png)
    return name
  }

  private async act(action: ScreenStepAction, secret: boolean): Promise<string> {
    const command = desktopAction(action)
    if (!command) return 'failed: unknown action'
    // Text typed into a window TurboLLM reads as sensitive leaves the run's record before it is typed.
    if (action.tool === 'screen_type' && secret) this.run.typedSensitive(action.text)
    this.run.ensureLive()
    const result = await this.run.live(this.desktop.act(command))
    return result.ok ? 'done' : `failed: ${result.note ?? 'the action did not work'}`
  }

  private async askUser(action: Extract<ScreenStepAction, { tool: 'ask_user' }>, picture: Uint8Array): Promise<void> {
    const kind = action.needs === 'window' ? 'continue' : 'question'
    const reply = await this.run.ask({ kind, question: action.question, picture: this.requestPicture(picture) })
    const answer = kind === 'question' ? reply.text : undefined
    await this.record(action, { target: action.question, result: 'answered', ...(answer === undefined ? {} : { answer }) })
  }

  private async record(action: ScreenStepAction, outcome: Outcome): Promise<void> {
    const png = await this.run.live(this.desktop.screenshot())
    const name = `${this.run.nextStep}.png`
    this.run.savePicture(name, png)
    const entry: HistoryEntry = { action: action.tool, result: outcome.result, target: outcome.target, reason: action.reason, answer: outcome.answer }
    this.run.addStep({ ...outcome, action: action.tool, reason: action.reason, picture: name }, entry)
  }
}
