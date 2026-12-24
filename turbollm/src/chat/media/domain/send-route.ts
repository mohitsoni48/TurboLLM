// What the chat API does with a sent message (MGCH-C-010, MGCH-C-020, MGCH-C-023, MGCH-C-103): the model's turn, a
// forced generation with its mode and prompt, or a refusal before anything is stored. A leading `/image ` or
// `/video ` with output `auto` is the command whatever skills exist; skills are not an input of the route. With output
// `image` or `video`, a leading command naming the same output is not part of the prompt.
import type { GenerateMode } from './tool-call'

export type SendOutput = 'auto' | 'image' | 'video'

export interface SentMessage {
  text: string
  /** The send body's `output`; absent is `auto`. */
  output?: SendOutput
  imageCount: number
  hasMediaGenerate: boolean
}

export const FORCED_ROWS = ['user_message', 'assistant_reply_with_one_generation_part'] as const

export type SendRoute =
  | { route: 'model' }
  | { route: 'forced'; mode: GenerateMode; prompt: string; stored: string[] }
  | { route: 'refused'; category: 'permission_denied'; stored: string[] }
  | { route: 'refused'; category: 'invalid_input'; field: 'prompt' | 'input_image'; stored: string[] }

const COMMAND = /^\/(image|video)(?=\s|$)/

export interface LeadingCommand {
  command: 'image' | 'video'
  prompt: string
}

/** The command a message starts with and its prompt, or null for a message the model answers. */
export function leadingCommand(text: string): LeadingCommand | null {
  const match = COMMAND.exec(text)
  if (!match) return null
  return { command: match[1] as 'image' | 'video', prompt: text.slice(match[0].length).trim() }
}

export function sendRoute(message: SentMessage): SendRoute {
  const forced = forcedOutput(message)
  if (!forced) return { route: 'model' }
  if (!message.hasMediaGenerate) return { route: 'refused', category: 'permission_denied', stored: [] }
  if (forced.prompt === '') return { route: 'refused', category: 'invalid_input', field: 'prompt', stored: [] }
  if (message.imageCount > 1) return { route: 'refused', category: 'invalid_input', field: 'input_image', stored: [] }
  return { route: 'forced', mode: forcedMode(forced.output, message.imageCount === 1), prompt: forced.prompt, stored: [...FORCED_ROWS] }
}

function forcedOutput(message: SentMessage): { output: 'image' | 'video'; prompt: string } | null {
  const command = leadingCommand(message.text)
  if (message.output === 'image' || message.output === 'video') return { output: message.output, prompt: explicitOutputPrompt(message, command) }
  return command ? { output: command.command, prompt: command.prompt } : null
}

/** With output `image` or `video` the text is the prompt, less a leading command naming that same output (MGCH-C-010.1:
 *  the web composer posts `/image a red fox` with output `image`). A command naming the other output is kept as text,
 *  since the explicit output decides the kind (MGCH-C-020). */
function explicitOutputPrompt(message: SentMessage, command: LeadingCommand | null): string {
  if (command && command.command === message.output) return command.prompt
  return message.text.trim()
}

function forcedMode(output: 'image' | 'video', withImage: boolean): GenerateMode {
  if (output === 'video') return withImage ? 'image_to_video' : 'text_to_video'
  return withImage ? 'image_to_image' : 'text_to_image'
}

export interface LeadingToken {
  command: 'image' | 'video' | null
  skillsTurnedOn: string[]
  text: string
}

const LEADING_SKILL = /^\/([a-z0-9-]+)(?:\s+|$)/
const MENTION = /(?:^|\s)@([a-z0-9-]+)(?=$|[\s.,;:!?)\]]|['’])/gi

/** What a leading `/token` and the `@` mentions of a message turn on, given the skills that exist (MGCH-C-018):
 *  `/image` and `/video` win over skills with those IDs and stay in the text; another leading `/<skill-id>` turns the
 *  skill on and is stripped; an `@<skill-id>` mention turns it on and stays. */
export function readLeadingToken(text: string, skillIds: readonly string[]): LeadingToken {
  const command = leadingCommand(text)
  if (command) return { command: command.command, skillsTurnedOn: [], text }
  const known = new Set(skillIds)
  const turnedOn: string[] = []
  let rest = text
  const leading = LEADING_SKILL.exec(text)
  if (leading && known.has(leading[1])) {
    turnedOn.push(leading[1])
    rest = text.slice(leading[0].length)
  }
  for (const match of rest.matchAll(MENTION)) {
    const id = match[1].toLowerCase()
    if (known.has(id) && !turnedOn.includes(id)) turnedOn.push(id)
  }
  return { command: null, skillsTurnedOn: turnedOn, text: rest }
}
