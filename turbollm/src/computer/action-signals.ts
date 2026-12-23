// Why an action must be asked about: from the element the model named and from the browser's own account of what the
// action reaches. One signal from either is enough.
import type { RiskSignal } from '../contract/computer'
import type { AgentAction } from './actions'
import { activationOf } from './keys'
import type { ActionTarget, PageElement, PageObservation, TargetControl } from './ports'
import { assessRisk, isSensitiveField, readable } from './risk'

export type Actionable = Exclude<AgentAction, { tool: 'ask_user' | 'finish' }>

export interface Judged {
  action: Actionable
  page: PageObservation
  element?: PageElement
  /** The browser's own account of what the action reaches. */
  target?: ActionTarget | null
}

/** A key that types one character into whatever has the focus. */
const typesACharacter = (action: Actionable) =>
  action.tool === 'press_key' && !activationOf(action.key) && [...action.key].length === 1

/** A scroll, a wait or a key that only moves about needs no account of what it reaches. */
export const reachesSomething = (action: Actionable) =>
  ['click', 'type', 'select'].includes(action.tool)
  || (action.tool === 'press_key' && (!!activationOf(action.key) || typesACharacter(action)))

export const isSecret = ({ element, target }: Pick<Judged, 'element' | 'target'>) =>
  (!!element?.field && isSensitiveField(element.field)) || !!target?.sensitive

function riskKind(action: Actionable): string {
  if (action.tool === 'press_key') return activationOf(action.key) ? 'key' : 'other-key'
  return action.tool === 'answer_dialog' ? 'dialog' : action.tool
}

/** A click submits from a button. Enter also submits from a field and from a box to tick. */
function submittedForm(action: Actionable, element?: Pick<PageElement, 'kind' | 'form'>): PageElement['form'] {
  const form = element?.form
  if (action.tool === 'press_key') {
    const pressed = activationOf(action.key)
    return pressed === 'Enter' || (pressed && !form?.byEnterOnly) ? form : undefined
  }
  const clicks = action.tool === 'click' && element?.kind !== 'field' && element?.kind !== 'select'
  return clicks && !form?.byEnterOnly ? form : undefined
}

function controlSignals(action: Actionable, control: Pick<PageElement, 'kind' | 'name' | 'accessibleName' | 'form'>): RiskSignal[] {
  return assessRisk({
    action: riskKind(action),
    control: { kind: control.kind, name: control.name, accessibleName: control.accessibleName },
    submitsForm: submittedForm(action, control),
  }).signals
}

const inspected = (action: Actionable, { kind, names, form }: TargetControl) =>
  controlSignals(action, { kind, name: names.join(' | '), form })

/** What only the browser's account can tell. */
function targetSignals(action: Actionable, target: ActionTarget): RiskSignal[] {
  const kind = riskKind(action)
  const controls = target.controls.flatMap((control) => inspected(action, control))
  const typing = kind === 'type' || kind === 'select' || typesACharacter(action)
  const typed: RiskSignal[] = typing && target.sensitive ? ['sensitive-field'] : []
  const unknown: RiskSignal[] = (kind === 'click' || kind === 'key') && target.unclassified ? ['unclassified'] : []
  return [...controls, ...typed, ...unknown]
}

export function signalsOf({ action, page, element, target }: Judged): RiskSignal[] {
  const general = assessRisk({
    action: riskKind(action),
    field: element?.field && { ...element.field, label: element.field.label ?? readable(element.name) },
    dialog: action.tool === 'answer_dialog' && page.dialog ? { kind: page.dialog.kind, accept: action.accept } : undefined,
    modelMarks: action.risky ? 'risky' : undefined,
  }).signals
  const found = [
    ...(element ? controlSignals(action, element) : []),
    ...(target ? targetSignals(action, target) : []),
    ...general,
  ]
  return [...new Set(found)]
}
