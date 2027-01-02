// Whether an action waits for approval. TurboLLM decides from the action and the real element; a model can only add
// a signal, never remove one, and nothing turns asking off.
import type { RiskSignal } from '../contract/computer'
import { activationOf, characterOf } from './keys'

export interface FieldMarks {
  type?: string
  autocomplete?: string
  label?: string
}

/** An entry of a list or menu, a radio button or a checkbox. */
export interface Choice {
  kind: 'list-entry' | 'menu-entry' | 'radio' | 'checkbox'
  name: string
  accessibleName?: string
}

export interface RiskInput {
  action: string
  /** The key of a key press. Unset means one that activates what it lands on. */
  key?: string
  control?: { kind: string; name: string; accessibleName?: string }
  /** What the action would choose, select or tick. */
  chooses?: Choice
  /** What the action would do cannot be told. */
  unclassified?: boolean
  field?: FieldMarks
  /** Set when this action submits a form. */
  submitsForm?: { method: string; searchRole?: boolean; singleSearchBox?: boolean }
  dialog?: { kind: string; accept: boolean }
  modelMarks?: string
  autoAllow?: boolean
  pageText?: string
}

/** Each risky word with its other forms. */
const WORD_FORMS: Record<string, string> = {
  send: 'sends sent sending', publish: 'publishes published publishing publication',
  delete: 'deletes deleted deleting deletion', remove: 'removes removed removing removal',
  buy: 'buys bought buying', pay: 'pays paid paying payment payments', order: 'orders ordered ordering',
  subscribe: 'subscribes subscribed subscribing subscription subscriptions',
  install: 'installs installed installing installation', post: 'posts posted posting',
  reply: 'replies replied replying', share: 'shares shared sharing', tweet: 'tweets tweeted tweeting',
  checkout: 'checkouts', purchase: 'purchases purchased purchasing',
  donate: 'donates donated donating donation donations', book: 'books booked booking bookings',
  confirm: 'confirms confirmed confirming confirmation', erase: 'erases erased erasing erasure',
  trash: 'trashes trashed trashing', discard: 'discards discarded discarding',
  unsubscribe: 'unsubscribes unsubscribed unsubscribing',
}

const RISKY_NAMES = [
  ...Object.keys(WORD_FORMS), 'submit order', 'place order', 'cancel subscription', 'add to system', 'add to browser',
]

const PHRASE_FORMS: Record<string, string> = {
  submit: 'submits submitted submitting', place: 'places placed placing', cancel: 'cancels canceled cancelled cancelling canceling',
  subscription: 'subscriptions', add: 'adds added adding',
}

const formsOf = (word: string) => [word, ...(WORD_FORMS[word] ?? PHRASE_FORMS[word] ?? '').split(' ')]

/** Characters that change nothing a reader sees, so cannot split a word to hide it. */
const INVISIBLE = /\u00AD|\u034F|[\u0600-\u0605\u061C\u06DD\u070F\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu
/** Spaces, punctuation and symbols. Listed by range, as above, so that letters of every script stay in their word. */
const WORD_BREAK = /[\s!-/:-@[-`{-~\u00A1-\u00BF\u2000-\u2BFF\u3000-\u303F\uD800-\uDFFF\u{1F000}-\u{1FAFF}]+/u

export function readable(name: string): string {
  return name.replace(INVISIBLE, '').trim()
}

function namesRisk(name: string): boolean {
  // An invisible character may stand inside a word or between two: read the name both ways.
  return [readable(name), name.replace(INVISIBLE, ' ')].some(namesRiskyWords)
}

function namesRiskyWords(text: string): boolean {
  const words = text.normalize('NFKC').toLowerCase().split(WORD_BREAK).filter(Boolean)
  return RISKY_NAMES.some((entry) => {
    const phrase = entry.split(' ').map(formsOf)
    return words.some((_, at) => phrase.every((forms, i) => forms.includes(words[at + i])))
  })
}

const SENSITIVE_AUTOCOMPLETE = /(^|\s)(cc-[a-z-]+|one-time-code|current-password|new-password)(\s|$)/i
const SENSITIVE_LABEL = /\b(password|passcode|passphrase|pin|card number|credit card|debit card|cvv|cvc|security code|one[- ]?time (code|password|passcode)|otp|verification code|passport|social security|ssn|national insurance|national id|identity (card|number)|tax id|aadhaar|driver'?s licen[cs]e|iban)\b/i

export function isSensitiveField(field: FieldMarks): boolean {
  if (field.type?.toLowerCase() === 'password') return true
  if (SENSITIVE_AUTOCOMPLETE.test(field.autocomplete ?? '')) return true
  return SENSITIVE_LABEL.test(readable(field.label ?? ''))
}

/** Whether a name TurboLLM did not get from a page (a window's title, a program's name) means a risky action. */
export function mentionsRiskyAction(name: string): boolean {
  return namesRisk(name)
}

/** Whether a name reads as a credential or payment surface, as a sensitive field's label does. */
export function looksSensitive(name: string): boolean {
  return SENSITIVE_LABEL.test(readable(name))
}

function activationSignals({ control, submitsForm }: RiskInput): RiskSignal[] {
  const signals: RiskSignal[] = []
  if (control && control.kind !== 'field') {
    const names = [control.name, control.accessibleName ?? '']
    if (names.some(namesRisk)) signals.push('name')
    if (control.kind === 'button' && !names.some(readable)) signals.push('unnamed-button')
  }
  if (submitsForm && !isSearch(submitsForm)) signals.push('form')
  return signals
}

/** A fetch-only form marked as a search: sending it asks for nothing on that account. */
export function isSearch(form: NonNullable<RiskInput['submitsForm']>): boolean {
  return form.method === 'get' && !!(form.searchRole || form.singleSearchBox)
}

/** A click, or a press of Enter or Space: what acts on the thing it lands on. */
const activates = ({ action, key }: RiskInput) =>
  action === 'click' || (action === 'key' && (key === undefined || activationOf(key) !== null))

const types = ({ action, key }: RiskInput) =>
  action === 'type' || action === 'select' || (action === 'key' && key !== undefined && characterOf(key) !== null)

const choosesRisk = ({ chooses }: RiskInput) =>
  !!chooses && [chooses.name, chooses.accessibleName ?? ''].some(namesRisk)

export function assessRisk(input: RiskInput): { asks: boolean; signals: RiskSignal[] } {
  const { action, field, dialog } = input
  const signals = activates(input) ? activationSignals(input) : []
  if (choosesRisk(input) && !signals.includes('name')) signals.push('name')
  if (activates(input) && input.unclassified) signals.push('unclassified')
  if (types(input) && field && isSensitiveField(field)) signals.push('sensitive-field')
  if (action === 'dialog' && dialog?.kind === 'confirm' && dialog.accept) signals.push('confirm-dialog')
  if (input.modelMarks === 'risky') signals.push('model-marked')
  return { asks: signals.length > 0, signals }
}
