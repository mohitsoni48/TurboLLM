import type { DiveStep } from '../../lib/dive-queries'

type Keys = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>

/** The keys held down, as the program names a shortcut; null while only Ctrl, Shift and so on are down. */
export function shortcutFrom(e: Keys): string | null {
  const key = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3)
    : /^Digit\d$/.test(e.code) ? e.code.slice(5)
    : /^(F\d{1,2}|Space|Home|End|Insert|PageUp|PageDown|Arrow(Up|Down|Left|Right))$/.test(e.code) ? e.code : null
  if (!key) return null
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', key].filter(Boolean).join('+')
}

export const shortcutShown = (s: string): string => s.replace('Super', 'Windows').replaceAll('+', ' + ')

/** With its target, and what it is called when there is none: which program or website it was is not kept. */
const ACTIONS: Record<string, [string, string]> = {
  click: ['Click', 'Click'], type: ['Type in', 'Type'], key: ['Press keys in', 'Press keys'], scroll: ['Scroll', 'Scroll'],
  open_app: ['Open', 'Open a program'], open_site: ['Open', 'Open a website'], switch_window: ['Switch to', 'Switch to another window'],
  ask_user: ['Ask about', 'Ask you something'], answer: ['Answer about', 'Answer a question'], none: ['Nothing done', 'Nothing done'],
}

export function stepText({ action, target }: DiveStep): string {
  const [withTarget, alone] = ACTIONS[action] ?? [action, action]
  return target ? `${withTarget} “${target}”` : alone
}
