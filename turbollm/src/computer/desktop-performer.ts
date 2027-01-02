// Carries out one screen action: names what it would touch, decides whether it may run or must ask, performs it once
// and records the step with a picture of the screen. The run, the approval request and the step record are the
// browser's; only what the action reaches is different.
import type { PendingRequest, RiskSignal } from '../contract/computer'
import type { Desktop, DesktopObservation, DesktopWindow } from './desktop'
import { desktopAction, type ScreenStepAction, typedCharacter } from './desktop-actions'
import { assessDesktopRisk, typesIntoSecret } from './desktop-risk'
import type { HistoryEntry } from './prompt'
import { REDACTED } from './redaction'
import type { RunSession } from './run-session'

interface Outcome {
  target: string
  result: string
  decision?: 'allow' | 'deny'
  answer?: string
}

/** An action that reaches a window: everything but waiting and asking the user. */
type WindowAction = Exclude<ScreenStepAction, { tool: 'ask_user' | 'wait' }>

/** An action with the window it was judged by, which is the only one its input may reach. */
interface Judged {
  action: WindowAction
  window: DesktopWindow | null
  /** What it enters goes into a window that holds credentials or payment details. */
  secret: boolean
}

/** The text an action enters into what has the focus, if it enters any. */
function textEntered(action: WindowAction): string | null {
  if (action.tool === 'screen_type') return action.text
  return action.tool === 'screen_key' ? typedCharacter(action.key) : null
}

/** What a step says it touches, in words the user reads. A character of a secret is not written down as the key. */
export function screenTarget({ action, window, secret }: Judged): string {
  switch (action.tool) {
    case 'screen_click':
    case 'screen_double_click':
      return `the screen at ${action.x}, ${action.y}`
    case 'screen_type':
      return window ? `the focused field in ${window.title || window.app}` : 'the focused field'
    case 'screen_key':
      return secret ? REDACTED : action.key
    case 'screen_scroll':
      return action.direction
  }
}

/** A window as the user is asked about it. A web page can have any title, so the program's name stands beside it. */
function windowShown(window: DesktopWindow | null): string {
  if (!window) return 'This screen'
  return window.title && window.app ? `${window.title} (${window.app})` : window.title || window.app
}

const onScreen = ({ screen }: DesktopObservation, { x, y }: { x: number; y: number }): boolean =>
  x < screen.width && y < screen.height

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
    // The pointer would stop at the edge, where a maximised window has its close button.
    if ('x' in action && !onScreen(observation, action)) {
      return this.record(action, { target: `the screen at ${action.x}, ${action.y}`, result: 'failed: that point is outside the screen' })
    }
    const window = await this.run.live(this.reached(action, observation))
    const judged: Judged = { action, window, secret: textEntered(action) !== null && typesIntoSecret(window) }
    const target = screenTarget(judged)
    const { asks, signals } = assessDesktopRisk({
      tool: action.tool, key: 'key' in action ? action.key : undefined, text: 'text' in action ? action.text : undefined, window, modelMarks: action.risky,
    })
    if (!asks) return this.record(action, { target, result: await this.act(judged) })
    const answer = await this.run.ask(this.approval(judged, target, signals, picture))
    if (answer.action !== 'allow') return this.record(action, { target, result: 'denied', decision: 'deny' })
    return this.record(action, { target, result: await this.act(judged), decision: 'allow' })
  }

  /** The window the action's input goes to: the one at the point for a click, the one under the pointer for the
   *  wheel, and for the keyboard the focused one the model was shown. */
  private async reached(action: WindowAction, { pointer, window }: DesktopObservation): Promise<DesktopWindow | null> {
    if (action.tool === 'screen_scroll') return this.desktop.windowAt(pointer.x, pointer.y)
    return 'x' in action ? this.desktop.windowAt(action.x, action.y) : window
  }

  private approval({ action, window, secret }: Judged, target: string, risks: RiskSignal[], picture: Uint8Array): Omit<PendingRequest, 'id'> {
    // A key is named by the target, unless that is hidden.
    const text = action.tool === 'screen_type' || secret ? textEntered(action) : null
    return {
      kind: 'approval',
      site: windowShown(window),
      target,
      risks,
      ...(text === null ? {} : { text, sensitive: secret }),
      picture: this.requestPicture(picture),
    }
  }

  private requestPicture(png: Uint8Array): string {
    const name = `request-${this.run.nextStep}.png`
    this.run.savePicture(name, png)
    return name
  }

  private async act(judged: Judged): Promise<string> {
    const command = desktopAction(judged.action)
    if (!command) return 'failed: unknown action'
    const takeBack = this.keepOut(judged)
    this.run.ensureLive()
    const result = await this.run.live(this.desktop.act(command, judged.window))
    if (result.ok) return 'done'
    takeBack?.()
    return result.changed ? 'changed' : `failed: ${result.note ?? 'the action did not work'}`
  }

  /** Removes what goes into a sensitive window from the run's record before it is entered. A key press returns how to
   *  undo that, for a press that was not made. */
  private keepOut({ action, window, secret }: Judged): (() => void) | undefined {
    const field = window?.id ?? ''
    if (action.tool === 'screen_key' && action.key === 'BackSpace' && typesIntoSecret(window)) {
      return this.run.pressedSensitive(field, (held) => held.slice(0, -1))
    }
    if (!secret) return undefined
    const text = textEntered(action) ?? ''
    if (action.tool === 'screen_key') return this.run.pressedSensitive(field, (held) => held + text)
    this.run.typedSensitive(text, field)
    return undefined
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
