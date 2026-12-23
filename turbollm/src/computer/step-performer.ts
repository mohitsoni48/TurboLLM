// Carries out one usable action: names its target, decides whether it may run or must ask, performs it once and
// records the step. TurboLLM decides what is risky from the action and the real element, never from the model.
import { isIP } from 'node:net'
import type { PendingRequest, RiskSignal } from '../contract/computer'
import { type Actionable, isSecret, type Judged, reachesSomething, signalsOf } from './action-signals'
import { judgementOf, UNREADABLE } from './action-target'
import { type AgentAction, pageAction } from './actions'
import { ignore } from './ignore'
import { characterOf } from './keys'
import { bareHost } from './net-address'
import { decideNavigation, webAddress } from './navigation-policy'
import type {
  ActionTarget, ActResult, ComputerPorts, ControlledBrowser, DocumentRequest, PageElement, PageObservation,
} from './ports'
import type { HistoryEntry } from './prompt'
import { REDACTED } from './redaction'
import { isSearch } from './risk'
import type { RunSession } from './run-session'

/** A step as far as it is known when the action is over. */
interface Outcome {
  target: string
  result: string
  decision?: 'allow' | 'deny'
  answer?: string
}

interface Attempt extends Judged {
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

function targetName({ action, page, element, target }: Attempt): string {
  if (action.tool === 'open_url') return action.url
  if (action.tool === 'go_back') return 'previous page'
  if (action.tool === 'answer_dialog') return page.dialog?.message ?? ''
  if (action.tool === 'scroll') return action.direction
  if (!element) return action.tool === 'press_key' ? target?.name || keyShown(action.key, isSecret({ target })) : ''
  return element.name || element.accessibleName || element.field?.label || `unnamed ${element.kind}`
}

/** A character of a secret is not written down as the name of what it was pressed on. */
const keyShown = (key: string, secret: boolean) => (secret && characterOf(key) !== null ? REDACTED : key)

/** The text the action gives to the page, if it gives any. */
function textGiven(action: Actionable): string | undefined {
  if (action.tool === 'type') return action.text
  if (action.tool === 'select') return action.value
  return action.tool === 'press_key' ? characterOf(action.key) ?? undefined : undefined
}

/** Whether what the action reaches belongs to a search form, which may then send itself. */
const onSearchForm = ({ element, target }: Judged) =>
  [element?.form, ...(target?.controls ?? []).map((control) => control.form)].some((form) => !!form && isSearch(form))

/** What an approval is bound to: the page address, the element itself and any dialog. */
function binding(page: PageObservation, action: Actionable): string {
  const element = elementOf(action, page)
  return JSON.stringify([page.url, element && { ...element, focused: undefined }, page.dialog])
}

function outcomeOf(result: ActResult): string {
  if (result.ok) return 'done'
  return result.note === 'blocked' ? 'blocked' : `failed: ${result.note ?? 'the action did not work'}`
}

export class StepPerformer {
  /** While an agent action runs: the address it was allowed to reach, whether the user allowed it, and whether it
   *  works a search form. */
  private granted: { url?: string; approved: boolean; search: boolean } | null = null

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
    // What the user does in the window themselves is not asked about. A page's own move is nobody's say-so.
    if (!granted && !request.embedded && request.byUser) return true
    const { decision } = await this.navigation(request.url)
    if (decision === 'block') return false
    const stays = webAddress(request.from)?.origin === webAddress(request.url)?.origin
    const local = decision === 'ask' && !stays && request.url !== granted?.url
    if (idle) return this.allowsWhileWaiting(request, local)
    // A submission the page's markup did not reveal (a script calling form.submit()). Into a frame it counts only
    // while an action of the agent's runs: frames send forms of their own.
    const unapproved = request.embedded ? granted?.approved === false : !granted?.approved
    const sends = request.method !== 'GET' || (!!request.sentForm && !granted?.search)
    if (!local && !(sends && unapproved)) return true
    return this.asksToLoad(request.url, local ? 'local-address' : 'form')
  }

  /** A page moving its tab while the run waits is held until the user allows it, after what they are asked now. */
  private allowsWhileWaiting(request: DocumentRequest, local: boolean): boolean | Promise<boolean> {
    // A page can add a frame at any moment. One that cannot be asked about now is not loaded.
    if (request.embedded) return !local
    if (local) return this.asksToLoad(request.url, 'local-address')
    // A form sent from a page the user has been working in, as when signing in, is theirs.
    const fetches = request.method === 'GET' && !request.sentForm
    return fetches || request.userActed ? true : this.asksToLoad(request.url, 'form')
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
    const navigation = action.tool === 'open_url' ? await this.navigation(action.url) : null
    if (navigation?.decision === 'block') return { target: targetName(attempt), result: 'blocked' }
    attempt.target = await this.inspect(action)
    // With the browser's account of the focus, the observation's guess at it is not used.
    if (!ref && attempt.target) attempt.element = undefined
    const target = targetName(attempt)
    const signals = signalsOf(attempt)
    if (navigation?.decision === 'ask') signals.push('local-address')
    if (signals.length === 0) return { target, result: await this.act(attempt) }
    const answer = await this.run.ask(this.approval(attempt, target, signals))
    if (answer.action !== 'allow') return { target, result: 'denied', decision: 'deny' }
    if (await this.changed(attempt)) return { target, result: 'changed', decision: 'allow' }
    return { target, result: await this.act(attempt, true), decision: 'allow' }
  }

  /** Whether the page or what the action reaches is no longer what the user was asked about. */
  private async changed({ action, page, target }: Attempt): Promise<boolean> {
    const now = await this.run.live(this.window.observe())
    if (binding(now, action) !== binding(page, action)) return true
    const reaching = await this.inspect(action)
    return (reaching && judgementOf(reaching)) !== (target && judgementOf(target))
  }

  /** What the browser says the action would act on. When it cannot say, the action is asked about. */
  private async inspect(action: Actionable): Promise<ActionTarget | null | undefined> {
    const command = reachesSomething(action) ? pageAction(action) : null
    if (!command || !this.window.inspect) return undefined
    return this.run.live(this.window.inspect(command).catch(() => UNREADABLE))
  }

  private approval(attempt: Attempt, target: string, signals: RiskSignal[]): Omit<PendingRequest, 'id'> {
    const { action, page } = attempt
    const text = textGiven(action)
    return {
      kind: 'approval',
      site: action.tool === 'open_url' ? action.url : page.url,
      target,
      risks: signals,
      ...(text === undefined ? {} : { text, sensitive: isSecret(attempt) }),
      picture: this.requestPicture(attempt.picture),
    }
  }

  private requestPicture(png: Uint8Array): string {
    const name = `request-${this.run.nextStep}.png`
    this.run.savePicture(name, png)
    return name
  }

  private async act(attempt: Attempt, approved = false): Promise<string> {
    const command = pageAction(attempt.action)
    if (!command) return 'failed: unknown action'
    // Kept out of the record before the page has it: nothing saved after this may hold it.
    const takeBack = isSecret(attempt) ? this.keepOut(attempt) : undefined
    this.run.ensureLive()
    const search = onSearchForm(attempt)
    this.granted = { approved, search, ...(command.type === 'open' ? { url: command.url } : {}) }
    try {
      const result = outcomeOf(await this.run.live(this.window.act(command)))
      if (result !== 'done') takeBack?.()
      return result
    } finally {
      this.granted = null
    }
  }

  /** Removes what the action types into a secret field from the run's text. A key press returns how to undo that. */
  private keepOut({ action, element, target }: Attempt): (() => void) | undefined {
    const field = target?.field ?? element?.ref ?? refOf(action) ?? ''
    if (action.tool === 'type') this.run.typedSensitive(action.text, field)
    if (action.tool === 'select') this.run.typedSensitive(action.value)
    if (action.tool !== 'press_key') return undefined
    const character = characterOf(action.key)
    if (character !== null) return this.run.pressedSensitive(field, (held) => held + character)
    return action.key === 'Backspace' ? this.run.pressedSensitive(field, (held) => held.slice(0, -1)) : undefined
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
