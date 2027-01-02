// Whether a screen action waits for approval. A screen has no elements to read, so TurboLLM judges from the action
// itself and the window it lands in, as the desktop reports it; the model can only add a signal, never remove one.
//
// Accepted limit: a click on an ordinary window does not ask, because every pixel of every program is
// unclassifiable and asking on each would make the feature useless. What asks is what can be told apart: a window
// whose name means a risky action, a press of Return or Space, or typed text that does the same, Delete and any key
// combination not known to be harmless, typing or pressing a character into a window that holds credentials or payment
// details, and anything the model marks risky. The run shows every step with its picture so the user can watch, and
// Stop is on screen and on the system-wide hotkey.
import type { RiskSignal } from '../contract/computer'
import type { DesktopWindow } from './desktop'
import { isActivatingKey, isHarmlessKey, typedCharacter } from './desktop-actions'
import { looksSensitive, mentionsRiskyAction, readable } from './risk'

/** Words a window's own name carries that mean something hard to undo, beyond the action names themselves. */
const RISKY_WINDOW = /\b(installer|setup|uninstall|uninstaller|format|wipe|transfer money|bank transfer)\b/i

/** Windows that hold credentials or take a sign-in: what is typed into them is sensitive wherever it goes. */
const SECRET_WINDOW = /\b(1password|bitwarden|keepass|keepassxc|keychain|password manager|authenticator|lastpass|dashlane|nordpass)\b|\b(sign|log)[- ]?in\b/i

export interface DesktopRiskInput {
  /** The tool the model called. */
  tool: string
  /** The key a key press carries, as normalizeKey writes it. */
  key?: string
  /** The text a typing action carries. */
  text?: string
  /** The window the action lands in, when the desktop could say. */
  window: DesktopWindow | null
  /** The model marked the action risky. */
  modelMarks: boolean
}

const namesOf = (window: DesktopWindow | null): string[] => (window ? [window.title, window.app] : [])

/** Whether the window's name means an action that cannot be undone. */
const riskyWindow = (window: DesktopWindow | null): boolean =>
  namesOf(window).some((name) => mentionsRiskyAction(name) || RISKY_WINDOW.test(readable(name)))

/** Whether the window holds credentials, so that anything typed into it is a secret. */
export const typesIntoSecret = (window: DesktopWindow | null): boolean =>
  namesOf(window).some((name) => looksSensitive(name) || SECRET_WINDOW.test(readable(name)))

export function assessDesktopRisk(input: DesktopRiskInput): { asks: boolean; signals: RiskSignal[] } {
  const { tool, key, text, window, modelMarks } = input
  const signals: RiskSignal[] = []
  if (riskyWindow(window)) signals.push('name')
  const pressed = tool === 'screen_key' ? key : undefined
  const activates = pressed !== undefined && isActivatingKey(pressed)
  // A line break in typed text is a press of Enter, a space at its start presses a focused button, and a tab can move
  // to a button that the next character presses.
  if (activates || (tool === 'screen_type' && /^ |[\r\n\t]/.test(text ?? ''))) signals.push('form')
  else if (pressed !== undefined && !isHarmlessKey(pressed)) signals.push('unclassified')
  const enters = tool === 'screen_type' || (pressed !== undefined && typedCharacter(pressed) !== null)
  if (enters && typesIntoSecret(window)) signals.push('sensitive-field')
  if (modelMarks) signals.push('model-marked')
  return { asks: signals.length > 0, signals }
}
