// The fixed set of things the agent can do, and reading one of them out of a model reply.
import type { ToolName } from '../contract/computer'
import type { ModelReply, PageAction } from './ports'

export type AgentAction =
  & { reason: string; risky: boolean }
  & (
    | { tool: 'open_url'; url: string }
    | { tool: 'go_back' }
    | { tool: 'click'; ref: string }
    | { tool: 'type'; ref: string; text: string }
    | { tool: 'select'; ref: string; value: string }
    | { tool: 'press_key'; key: string; ref?: string }
    | { tool: 'scroll'; direction: string }
    | { tool: 'wait' }
    | { tool: 'answer_dialog'; accept: boolean }
    | { tool: 'ask_user'; question: string; needs: 'answer' | 'window' }
    | { tool: 'finish'; answer: string }
  )

export type ParsedReply = { action: AgentAction; ignored: number } | { action: null }

type ParamType = 'string' | 'boolean'

interface ToolSpec {
  description: string
  params: Record<string, ParamType>
  optional?: string[]
  values?: Record<string, readonly string[]>
}

/** The browser's own tools. The screen has its own set in desktop-actions.ts. */
type BrowserTool = Exclude<ToolName, `screen_${string}`>

const TOOLS: Record<BrowserTool, ToolSpec> = {
  open_url: { description: 'Open a web address.', params: { url: 'string' } },
  go_back: { description: 'Go back one page.', params: {} },
  click: { description: 'Click an element of the page.', params: { ref: 'string' } },
  type: { description: 'Replace the text of a field.', params: { ref: 'string', text: 'string' } },
  select: { description: 'Choose an entry from a list.', params: { ref: 'string', value: 'string' } },
  press_key: { description: 'Press a key, on an element or on the focused one.', params: { key: 'string', ref: 'string' }, optional: ['ref'] },
  scroll: { description: 'Scroll the page.', params: { direction: 'string' }, values: { direction: ['up', 'down', 'left', 'right'] } },
  wait: { description: 'Wait a moment for the page.', params: {} },
  answer_dialog: { description: 'Accept or dismiss the open page dialog.', params: { accept: 'boolean' } },
  ask_user: {
    description: 'Ask the user a question (needs "answer"), or ask them to do something in the window such as signing in (needs "window").',
    params: { question: 'string', needs: 'string' }, optional: ['needs'], values: { needs: ['answer', 'window'] },
  },
  finish: { description: 'End the task with your answer.', params: { answer: 'string' } },
}

function definition(name: string, spec: ToolSpec) {
  const properties = Object.fromEntries(Object.entries(spec.params).map(([param, type]) =>
    [param, { type, ...(spec.values?.[param] ? { enum: spec.values[param] } : {}) }]))
  Object.assign(properties, {
    reason: { type: 'string', description: 'Why you do this, in one short sentence.' },
    risky: { type: 'boolean', description: 'True if this could send, delete, buy, install or otherwise not be undone.' },
  })
  const required = Object.keys(spec.params).filter((param) => !spec.optional?.includes(param))
  return { type: 'function', function: { name, description: spec.description, parameters: { type: 'object', properties, required } } }
}

export const TOOL_DEFINITIONS = Object.entries(TOOLS).map(([name, spec]) => definition(name, spec))

function argumentsOf(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text || '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** The arguments the tool takes, or null when a required one is missing or of the wrong kind. */
function checked(spec: ToolSpec, args: Record<string, unknown>): Record<string, unknown> | null {
  const out: Record<string, unknown> = {}
  for (const [param, type] of Object.entries(spec.params)) {
    const value = args[param]
    const fits = typeof value === type && (!spec.values?.[param] || spec.values[param].includes(value as string))
    if (fits) out[param] = value
    else if (!spec.optional?.includes(param)) return null
  }
  return out
}

/** A model may write an element's name as the page outline shows it, in one pair of square brackets. */
const bareName = (ref: string): string => ref.replace(/^\[(.+)\]$/, '$1')

/** The first tool call of a reply, when it names a listed tool with usable arguments. Text is never an action. */
export function parseReply(reply: ModelReply): ParsedReply {
  const [first] = reply.toolCalls
  if (!first || !Object.hasOwn(TOOLS, first.name)) return { action: null }
  const args = argumentsOf(first.arguments)
  const params = args && checked(TOOLS[first.name as BrowserTool], args)
  if (!args || !params) return { action: null }
  if (first.name === 'ask_user') params.needs ??= 'answer'
  if (typeof params.ref === 'string') params.ref = bareName(params.ref)
  const action = {
    ...params, tool: first.name, reason: typeof args.reason === 'string' ? args.reason : '', risky: args.risky === true,
  } as AgentAction
  return { action, ignored: reply.toolCalls.length - 1 }
}

const PAGE_ACTIONS: { [T in BrowserTool]?: (action: Extract<AgentAction, { tool: T }>) => PageAction } = {
  open_url: (a) => ({ type: 'open', url: a.url }),
  go_back: () => ({ type: 'back' }),
  click: (a) => ({ type: 'click', ref: a.ref }),
  type: (a) => ({ type: 'type', ref: a.ref, text: a.text }),
  select: (a) => ({ type: 'select', ref: a.ref, value: a.value }),
  press_key: (a) => ({ type: 'key', key: a.key, ...(a.ref ? { ref: a.ref } : {}) }),
  scroll: (a) => ({ type: 'scroll', direction: a.direction }),
  wait: () => ({ type: 'wait' }),
  answer_dialog: (a) => ({ type: 'dialog', accept: a.accept }),
}

/** What the browser is told to do. Asking the user and finishing are not the browser's. */
export function pageAction(action: AgentAction): PageAction | null {
  const build = PAGE_ACTIONS[action.tool] as ((a: AgentAction) => PageAction) | undefined
  return build ? build(action) : null
}
