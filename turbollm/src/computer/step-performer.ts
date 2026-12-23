// Carries out one usable action: names its target, decides whether it may run or must ask, performs it once and
// records the step. TurboLLM decides what is risky from the action and the real element, never from the model.
import { isIP } from 'node:net'
import type { PendingRequest, RiskSignal } from '../contract/computer'
import { type AgentAction, pageAction } from './actions'
import { ignore } from './ignore'
import { activationOf } from './keys'
import { bareHost } from './net-address'
import { decideNavigation, webAddress } from './navigation-policy'
import type {
  ActResult, ComputerPorts, ControlledBrowser, DocumentRequest, PageElement, PageObservation,
} from './ports'
import type { HistoryEntry } from './prompt'
import { assessRisk, isSensitiveField, readable } from './risk'
import type { RunSession } from './run-session'

type Actionable = Exclude<AgentAction, { tool: 'ask_user' | 'finish' }>

/** A step as far as it is known when the action is over. */
interface Outcome {
  target: string
  result: string
  decision?: 'allow' | 'deny'
  answer?: string
}

interface Attempt {
  action: Actionable
  page: PageObservation
  element?: PageElement
  picture: Uint8Array
}

function refOf(action: AgentAction): string | undefined {
  return 'ref' in action ? action.ref : undefined
}

function elementOf(action: AgentAction, page: PageObservation): PageElement | undefined {
  const ref = refOf(action)
  if (ref) return page.elements.find((e) => e.ref === ref)
  return action.tool === 'press_key' ? page.elements.find((e) => e.focused) : undefined
}

function targetName({ action, page, element }: Attempt): string {
  if (action.tool === 'open_url') return action.url
  if (action.tool === 'go_back') return 'previous page'
  if (action.tool === 'answer_dialog') return page.dialog?.message ?? ''
  if (action.tool === 'scroll') return action.direction
  if (!element) return action.tool === 'press_key' ? action.key : ''
  return element.name || element.accessibleName || element.field?.label || `unnamed ${element.kind}`
}

function riskKind(action: Actionable): string {
  if (action.tool === 'press_key') return activationOf(action.key) ? 'key' : 'other-key'
  return action.tool === 'answer_dialog' ? 'dialog' : action.tool
}

/** A click submits from a button. Enter also submits from a field and from a box to tick. */
function submittedForm(action: Actionable, element?: PageElement): PageElement['form'] {
  const form = element?.form
  if (action.tool === 'press_key') {
    const pressed = activationOf(action.key)
    return pressed === 'Enter' || (pressed && !form?.byEnterOnly) ? form : undefined
  }
  const clicks = action.tool === 'click' && element?.kind !== 'field' && element?.kind !== 'select'
  return clicks && !form?.byEnterOnly ? form : undefined
}

function signalsOf({ action, page, element }: Attempt): RiskSignal[] {
  const kind = riskKind(action)
  return assessRisk({
    action: kind,
    control: element && { kind: element.kind, name: element.name, accessibleName: element.accessibleName },
    field: element?.field && { ...element.field, label: element.field.label ?? readable(element.name) },
    submitsForm: submittedForm(action, element),
    dialog: action.tool === 'answer_dialog' && page.dialog ? { kind: page.dialog.kind, accept: action.accept } : undefined,
    modelMarks: action.risky ? 'risky' : undefined,
  }).signals
}

/** What an approval is bound to: the page address, the element itself and any dialog. */
function binding(page: PageObservation, action: Actionable): string {
  const element = elementOf(action, page)
  return JSON.stringify([page.url, element && { ...element, focused: undefined }, page.dialog])
}

function outcomeOf(result: ActResult): string {
  if (result.ok) return 'done'
  return result.note === 'blocked' ? 'blocked' : `failed: ${result.note ?? 'the action did not work'}`
}

const sensitiveValue = (action: Actionable, element?: PageElement): string | null => {
  if (!element?.field || !isSensitiveField(element.field)) return null
  if (action.tool === 'type') return action.text
  return action.tool === 'select' ? action.value : null
}

export class StepPerformer {
  /** While an agent action runs: the address it was allowed to reach, and whether the user allowed it. */
  private granted: { url?: string; approved: boolean } | null = null

  constructor(
    private readonly run: RunSession,
    private readonly window: ControlledBrowser,
    private readonly ports: ComputerPorts,
  ) {}

  async perform(action: Exclude<AgentAction, { tool: 'finish' }>, page: PageObservation, picture: Uint8Array): Promise<void> {
    if (action.tool === 'ask_user') return this.askUser(action, picture)
    const attempt = { action, page, picture, element: elementOf(action, page) }
    const outcome = await this.attempt(attempt)
    await this.record(action, outcome)
  }

  /** The page load waiting for the user: a second one is refused, not asked over the first. */
  private held: Promise<unknown> | null = null

  /** Settles once no page load is waiting for the user. */
  async loadsAnswered(): Promise<void> {
    await this.held?.catch(ignore)
  }

  /** Asked by the browser before the agent's tab, or a frame inside it, loads a document that may need the user. */
  async allowsDocument(request: DocumentRequest): Promise<boolean> {
    const granted = this.granted
    const idle = !granted && this.run.view().state !== 'running'
    // The tab is moving while nothing of the agent's runs and it waits for the user: that is the user's own doing.
    if (idle && !request.embedded) return true
    const { decision } = await this.navigation(request.url)
    if (decision === 'block') return false
    const stays = webAddress(request.from)?.origin === webAddress(request.url)?.origin
    const local = decision === 'ask' && !stays && request.url !== granted?.url
    // A page can add a frame at any moment. One that cannot be asked about now is not loaded.
    if (idle) return !local
    // A submission the page's markup did not reveal (a script calling form.submit()). Into a frame it counts only
    // while an action of the agent's runs: frames send forms of their own.
    const unapproved = request.embedded ? granted?.approved === false : !granted?.approved
    const submits = request.method !== 'GET' && unapproved
    if (!local && !submits) return true
    return this.asksToLoad(request.url, local ? 'local-address' : 'form')
  }

  private async asksToLoad(url: string, risk: RiskSignal): Promise<boolean> {
    if (this.held !== null) return false
    const asked = this.run.ask({ kind: 'approval', site: url, target: url, risks: [risk] })
    this.held = asked
    try {
      return (await asked).action === 'allow'
    } finally {
      this.held = null
    }
  }

  private async askUser(action: Extract<AgentAction, { tool: 'ask_user' }>, picture: Uint8Array): Promise<void> {
    const kind = action.needs === 'window' ? 'continue' : 'question'
    const reply = await this.run.ask({ kind, question: action.question, picture: this.requestPicture(picture) })
    const answer = kind === 'question' ? reply.text : undefined
    await this.record(action, { target: action.question, result: 'answered', ...(answer === undefined ? {} : { answer }) })
  }

  private async attempt(attempt: Attempt): Promise<Outcome> {
    const { action, element } = attempt
    const ref = refOf(action)
    if (ref && !element) return { target: ref, result: 'missing' }
    const target = targetName(attempt)
    const navigation = action.tool === 'open_url' ? await this.navigation(action.url) : null
    if (navigation?.decision === 'block') return { target, result: 'blocked' }
    const signals = signalsOf(attempt)
    if (navigation?.decision === 'ask') signals.push('local-address')
    if (signals.length === 0) return { target, result: await this.act(action, element, false) }
    const answer = await this.run.ask(this.approval(attempt, target, signals))
    if (answer.action !== 'allow') return { target, result: 'denied', decision: 'deny' }
    const now = await this.run.live(this.window.observe())
    if (binding(now, action) !== binding(attempt.page, action)) return { target, result: 'changed', decision: 'allow' }
    return { target, result: await this.act(action, element, true), decision: 'allow' }
  }

  private approval(attempt: Attempt, target: string, signals: RiskSignal[]): Omit<PendingRequest, 'id'> {
    const { action, page, element } = attempt
    const text = action.tool === 'type' ? action.text : action.tool === 'select' ? action.value : undefined
    return {
      kind: 'approval',
      site: action.tool === 'open_url' ? action.url : page.url,
      target,
      risks: signals,
      ...(text === undefined ? {} : { text, sensitive: !!element?.field && isSensitiveField(element.field) }),
      picture: this.requestPicture(attempt.picture),
    }
  }

  private requestPicture(png: Uint8Array): string {
    const name = `request-${this.run.nextStep}.png`
    this.run.savePicture(name, png)
    return name
  }

  private async act(action: Actionable, element: PageElement | undefined, approved: boolean): Promise<string> {
    const value = sensitiveValue(action, element)
    if (value !== null) this.run.typedSensitive(value)
    const command = pageAction(action)
    if (!command) return 'failed: unknown action'
    this.run.ensureLive()
    this.granted = { approved, ...(command.type === 'open' ? { url: command.url } : {}) }
    try {
      return outcomeOf(await this.run.live(this.window.act(command)))
    } finally {
      this.granted = null
    }
  }

  private async record(action: Exclude<AgentAction, { tool: 'finish' }>, outcome: Outcome): Promise<void> {
    const png = await this.run.live(this.window.screenshot())
    const name = `${this.run.nextStep}.png`
    this.run.savePicture(name, png)
    const entry: HistoryEntry = { action: action.tool, result: outcome.result, target: outcome.target, reason: action.reason, answer: outcome.answer }
    this.run.addStep({ ...outcome, action: action.tool, reason: action.reason, picture: name }, entry)
  }

  private async navigation(url: string): Promise<{ decision: 'allow' | 'ask' | 'block' }> {
    const host = bareHost(webAddress(url)?.hostname ?? '')
    // A name that resolves nowhere is judged by how it is written; the browser will report that it failed.
    const resolved = host && !isIP(host) ? await this.run.live(this.ports.resolver(host).catch(() => [])) : []
    return decideNavigation({ url, task: this.run.task, own: this.ports.ownAddresses(), resolved })
  }
}
