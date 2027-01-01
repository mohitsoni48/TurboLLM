// The composer's reading of what was typed (MGCH-C-010, MGCH-C-011, MGCH-C-012): a leading `/image` or `/video` asks
// for forced media output, any other leading `/<skill>` or an `@<skill>` mention turns that skill on, and the `/`
// suggestion list offers the two commands above the skills. Pure: the composer and its hook call these.

export type GenerationCommand = 'image' | 'video'

const COMMANDS: readonly GenerationCommand[] = ['image', 'video']

/** What the composer shows instead of sending, as a string key and its argument. */
export interface ComposerNotice {
  key: 'mgch.command.needs_prompt' | 'mgch.input.one_image'
  command: string
}

export type ComposerCheck = { sends: true } | { sends: false; notice: ComposerNotice }

const LEADING_TOKEN = /^\/(\S+)(?:\s+|$)/

/** The command a message's first token names, when it is exactly `/image` or `/video`. */
export function leadingCommand(text: string): GenerationCommand | null {
  const name = LEADING_TOKEN.exec(text)?.[1]
  return COMMANDS.find((command) => command === name) ?? null
}

/** The prompt after a leading command: the text with the command and the spaces after it removed. */
export function commandPrompt(text: string): string {
  return text.replace(LEADING_TOKEN, '').trim()
}

/** Whether a message may be sent as typed, or the notice the composer shows instead (MGCH-C-010.3, MGCH-C-010.5). */
export function composerCheck({ text, imageCount }: { text: string; imageCount: number }): ComposerCheck {
  const command = leadingCommand(text)
  if (!command) return { sends: true }
  const typed = `/${command}`
  if (!commandPrompt(text)) return { sends: false, notice: { key: 'mgch.command.needs_prompt', command: typed } }
  if (imageCount > 1) return { sends: false, notice: { key: 'mgch.input.one_image', command: typed } }
  return { sends: true }
}

/** The `/` suggestion list: the two commands first, then every skill a command does not shadow (MGCH-C-012). */
export function slashEntries(skillIds: readonly string[]): string[] {
  const skills = skillIds.filter((id) => !(COMMANDS as readonly string[]).includes(id))
  return [...COMMANDS, ...skills].map((id) => `/${id}`)
}

/** What a message's leading token does: a command, a skill the token or an `@` mention turns on, and the text sent. */
export function leadingToken({ text, skillIds }: { text: string; skillIds: readonly string[] }): {
  command: GenerationCommand | null
  skillsTurnedOn: string[]
  text: string
} {
  const command = leadingCommand(text)
  if (command) return { command, skillsTurnedOn: [], text }
  const slashed = LEADING_TOKEN.exec(text)?.[1]
  if (slashed && skillIds.includes(slashed)) return { command: null, skillsTurnedOn: [slashed], text: text.replace(LEADING_TOKEN, '') }
  const mentioned = /^@(\S+)/.exec(text)?.[1]
  const skillsTurnedOn = mentioned && skillIds.includes(mentioned) ? [mentioned] : []
  return { command: null, skillsTurnedOn, text }
}
