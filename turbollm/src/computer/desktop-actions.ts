// The fixed set of things the agent can do on the screen, and reading one of them out of a model reply. A screen has
// no page to name elements on, so an action says where it goes in the pixels of the screenshot the model was given.
import type { ToolName } from '../contract/computer'
import type { ModelReply } from './ports'

/** The longest text one action may type, and the widest coordinate one may name. */
export const MAX_TYPED = 4_000
const MAX_COORD = 20_000

export type ScreenTool = Extract<ToolName, 'screen_click' | 'screen_double_click' | 'screen_type' | 'screen_key' | 'screen_scroll'>
export type ScreenAction =
  & { reason: string; risky: boolean }
  & (
    | { tool: 'screen_click'; x: number; y: number; button: 'left' | 'right' }
    | { tool: 'screen_double_click'; x: number; y: number }
    | { tool: 'screen_type'; text: string }
    | { tool: 'screen_key'; key: string }
    | { tool: 'screen_scroll'; direction: 'up' | 'down' }
    | { tool: 'wait' }
    | { tool: 'ask_user'; question: string; needs: 'answer' | 'window' }
    | { tool: 'finish'; answer: string }
  )

export type ScreenStepAction = Exclude<ScreenAction, { tool: 'finish' }>

interface ScreenToolSpec {
  description: string
  params: Record<string, 'string' | 'number' | 'boolean'>
  optional?: string[]
  values?: Record<string, readonly string[]>
}

const TOOLS: Record<ScreenTool | 'wait' | 'ask_user' | 'finish', ScreenToolSpec> = {
  screen_click: { description: 'Click a point of the screen, in pixels of the screenshot.', params: { x: 'number', y: 'number', button: 'string' }, optional: ['button'], values: { button: ['left', 'right'] } },
  screen_double_click: { description: 'Double-click a point of the screen.', params: { x: 'number', y: 'number' } },
  screen_type: { description: 'Type text at the place that has the keyboard focus.', params: { text: 'string' } },
  screen_key: { description: 'Press one key or a combination, such as Return, Tab, Escape or ctrl+s.', params: { key: 'string' } },
  screen_scroll: { description: 'Scroll the screen.', params: { direction: 'string' }, values: { direction: ['up', 'down'] } },
  wait: { description: 'Wait a moment for the screen to change.', params: {} },
  ask_user: {
    description: 'Ask the user a question (needs "answer"), or ask them to do something on the screen such as signing in (needs "window").',
    params: { question: 'string', needs: 'string' }, optional: ['needs'], values: { needs: ['answer', 'window'] },
  },
  finish: { description: 'End the task with your answer.', params: { answer: 'string' } },
}

function definition(name: string, spec: ScreenToolSpec) {
  const properties = Object.fromEntries(Object.entries(spec.params).map(([param, type]) =>
    [param, { type, ...(spec.values?.[param] ? { enum: spec.values[param] } : {}) }]))
  Object.assign(properties, {
    reason: { type: 'string', description: 'Why you do this, in one short sentence.' },
    risky: { type: 'boolean', description: 'True if this could send, delete, buy, install or otherwise not be undone.' },
  })
  const required = Object.keys(spec.params).filter((param) => !spec.optional?.includes(param))
  return { type: 'function', function: { name, description: spec.description, parameters: { type: 'object', properties, required } } }
}

export const SCREEN_TOOL_DEFINITIONS = Object.entries(TOOLS).map(([name, spec]) => definition(name, spec))

/** The keys a screen action may press, by the names a model writes them. */
const BASE_KEYS: Record<string, string> = {
  return: 'Return', enter: 'Return', tab: 'Tab', escape: 'Escape', esc: 'Escape', space: 'space',
  backspace: 'BackSpace', delete: 'Delete', del: 'Delete', insert: 'Insert', home: 'Home', end: 'End',
  pageup: 'Page_Up', 'page up': 'Page_Up', pagedown: 'Page_Down', 'page down': 'Page_Down',
  up: 'Up', down: 'Down', left: 'Left', right: 'Right', menu: 'Menu', print: 'Print',
}

const MODIFIERS: Record<string, string> = {
  ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', super: 'super', cmd: 'super', meta: 'super',
}

/** A key as the desktop takes it ('ctrl+s'), or null for anything not on the list. */
export function normalizeKey(key: string): string | null {
  const parts = key.toLowerCase().split('+').map((part) => part.trim()).filter(Boolean)
  const base = parts.pop()
  if (!base) return null
  const modifiers: string[] = []
  for (const part of parts) {
    const modifier = MODIFIERS[part]
    if (!modifier) return null
    if (!modifiers.includes(modifier)) modifiers.push(modifier)
  }
  const named = BASE_KEYS[base] ?? (/^f([1-9]|1[0-2])$/.test(base) ? base.toUpperCase() : /^[a-z0-9]$/.test(base) ? base : null)
  if (!named) return null
  return [...modifiers, named].join('+')
}

/** A press that submits or activates what has the focus: Return or Space, with or without modifiers. */
export const isActivatingKey = (key: string): boolean => ['Return', 'space'].includes(normalizeKey(key)?.split('+').at(-1) ?? '')

/** Combinations that only copy, select, undo, save or move around. Any other one with ctrl, alt or super can do what
 *  nobody here can tell, such as ctrl+m, which is Return in a terminal. */
const HARMLESS_COMBINATION = /^(?:ctrl\+[acsz]|ctrl\+(?:shift\+)?(?:Up|Down|Left|Right|Home|End|Page_Up|Page_Down))$/

/** Whether a press, other than one that activates, may go without asking. The key is as normalizeKey writes it. */
export function isHarmlessKey(key: string): boolean {
  const parts = key.split('+')
  const base = parts.pop()
  if (!base || base === 'Delete') return false
  const modifiers = parts.sort()
  if (modifiers.some((modifier) => modifier !== 'shift')) return HARMLESS_COMBINATION.test([...modifiers, base].join('+'))
  // shift+Insert pastes whatever the clipboard holds.
  return !(base === 'Insert' && modifiers.length > 0)
}

/** The character a press types into what has the focus, or null. The key is as normalizeKey writes it. */
export function typedCharacter(key: string): string | null {
  const parts = key.split('+')
  const base = parts.pop() ?? ''
  if (parts.some((modifier) => modifier !== 'shift')) return null
  if (base === 'space') return ' '
  if (base.length !== 1) return null
  return parts.length > 0 ? base.toUpperCase() : base
}

/** Whether text holds a control character other than tab and line breaks: a keyboard would take it as a shortcut,
 *  such as paste. Not a Unicode property in a pattern, which the Android app's runtime cannot parse. */
function holdsShortcut(text: string): boolean {
  return [...text].some((character) => {
    const code = character.charCodeAt(0)
    return (code < 32 && !'\t\n\r'.includes(character)) || (code >= 127 && code < 160)
  })
}

function argumentsOf(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text || '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

const coordinate = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_COORD ? value : null

/** The arguments the tool takes, or null when a required one is missing or of the wrong kind. */
function checked(name: string, args: Record<string, unknown>): Record<string, unknown> | null {
  const spec = TOOLS[name as keyof typeof TOOLS]
  const out: Record<string, unknown> = {}
  for (const [param, type] of Object.entries(spec.params)) {
    const value = args[param]
    const fits = typeof value === type && (!spec.values?.[param] || spec.values[param].includes(value as string))
    if (fits) out[param] = value
    else if (!spec.optional?.includes(param)) return null
  }
  return out
}

/** The first tool call of a reply, when it names a screen tool with usable arguments. Text is never an action. */
export function parseScreenReply(reply: ModelReply): { action: ScreenAction | null; ignored: number } {
  const [first] = reply.toolCalls
  if (!first || !Object.hasOwn(TOOLS, first.name)) return { action: null, ignored: 0 }
  const args = argumentsOf(first.arguments)
  const params = args && checked(first.name, args)
  if (!args || !params) return { action: null, ignored: 0 }
  const common = { reason: typeof args.reason === 'string' ? args.reason : '', risky: args.risky === true }
  const ignored = reply.toolCalls.length - 1
  switch (first.name) {
    case 'screen_click':
    case 'screen_double_click': {
      const [x, y] = [coordinate(params.x), coordinate(params.y)]
      if (x === null || y === null) return { action: null, ignored: 0 }
      const tool = first.name
      return tool === 'screen_click'
        ? { action: { ...common, tool, x, y, button: params.button === 'right' ? 'right' : 'left' }, ignored }
        : { action: { ...common, tool, x, y }, ignored }
    }
    case 'screen_type': {
      const text = params.text
      if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TYPED || holdsShortcut(text)) return { action: null, ignored: 0 }
      return { action: { ...common, tool: 'screen_type', text }, ignored }
    }
    case 'screen_key': {
      const key = typeof params.key === 'string' ? normalizeKey(params.key) : null
      if (!key) return { action: null, ignored: 0 }
      return { action: { ...common, tool: 'screen_key', key }, ignored }
    }
    case 'screen_scroll':
      return { action: { ...common, tool: 'screen_scroll', direction: params.direction === 'up' ? 'up' : 'down' }, ignored }
    case 'wait':
      return { action: { ...common, tool: 'wait' }, ignored }
    case 'ask_user': {
      const question = typeof params.question === 'string' ? params.question : ''
      if (!question) return { action: null, ignored: 0 }
      return { action: { ...common, tool: 'ask_user', question, needs: params.needs === 'window' ? 'window' : 'answer' }, ignored }
    }
    default:
      return { action: { ...common, tool: 'finish', answer: typeof params.answer === 'string' ? params.answer : '' }, ignored }
  }
}

/** What the desktop is told to do. Asking the user and finishing are not the desktop's. */
export function desktopAction(action: ScreenAction): import('./desktop').DesktopAction | null {
  switch (action.tool) {
    case 'screen_click': return { type: 'click', x: action.x, y: action.y, button: action.button }
    case 'screen_double_click': return { type: 'double_click', x: action.x, y: action.y }
    case 'screen_type': return { type: 'type', text: action.text }
    case 'screen_key': return { type: 'key', key: action.key }
    case 'screen_scroll': return { type: 'scroll', direction: action.direction, amount: 3 }
    default: return null
  }
}

export const isScreenTool = (name: string): boolean => Object.hasOwn(TOOLS, name)
