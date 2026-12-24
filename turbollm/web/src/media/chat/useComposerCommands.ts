// The composer's media generation commands, out of the chat screen (plan R5): the `/` and `@` suggestion list with the
// two commands above the skills (MGCH-C-011, MGCH-C-012, MGCH-C-018), the local check of a leading /image or /video
// and its notice (MGCH-C-010), and the forced send itself, made with a request key and followed until its part is
// stored, never holding the composer (SF-21). A refused send keeps nothing and says why (MGCH-C-023, MGCH-W-003.2).
import { type KeyboardEvent, useState } from 'react'
import { trailingMentionQuery } from '../../lib/skill-mentions'
import { composerCheck, type GenerationCommand, leadingCommand } from './composer-commands'
import { useMgchText } from './mgch-strings'
import { useForcedSend } from './useForcedSend'

export interface Suggestion {
  key: string
  testId: 'chat.composer.suggestion.image' | 'chat.composer.suggestion.video' | 'chat.composer.suggestion.skill'
  token: string
  hint?: string
  command?: GenerationCommand
  skill?: { id: string; name: string }
}

interface SkillOption {
  id: string
  name: string
  description?: string
}

const COMMANDS: readonly GenerationCommand[] = ['image', 'video']

function suggestionsFor(input: string, skills: readonly SkillOption[], enabledSkillIds: readonly string[], t: ReturnType<typeof useMgchText>): Suggestion[] {
  const slash = /^\/([a-z0-9-]*)$/i.exec(input)
  const mention = trailingMentionQuery(input)
  if (!slash && mention === null) return []
  const query = (slash?.[1] ?? mention ?? '').toLowerCase()
  const matches = (skill: SkillOption) => !query || skill.id.includes(query) || skill.name.toLowerCase().includes(query)
  const commands: Suggestion[] = slash
    ? COMMANDS.filter((command) => command.startsWith(query)).map((command) => ({
        key: `command-${command}`,
        testId: command === 'image' ? 'chat.composer.suggestion.image' : 'chat.composer.suggestion.video',
        token: t(`mgch.command.${command}`),
        hint: t(`mgch.command.${command}_hint`),
        command,
      }))
    : []
  const skillEntries: Suggestion[] = skills
    .filter((skill) => matches(skill) && !(slash && (COMMANDS as readonly string[]).includes(skill.id)))
    .map((skill) => ({
      key: `skill-${skill.id}`,
      testId: 'chat.composer.suggestion.skill',
      token: `${slash ? '/' : '@'}${skill.id}${enabledSkillIds.includes(skill.id) ? ' · already on' : ''}`,
      hint: skill.description || undefined,
      skill,
    }))
  return [...commands, ...skillEntries]
}

type ListKey = 'next' | 'previous' | 'complete' | 'choose' | 'dismiss'

/** What a key does to the open list, or undefined when the key is not the list's. Enter on a command already typed in
 *  full is the composer's: it sends, and the check says what is missing (MGCH-C-011.2). */
function listKeyOf(event: KeyboardEvent<HTMLTextAreaElement>, current: Suggestion, input: string): ListKey | undefined {
  switch (event.key) {
    case 'ArrowDown': return 'next'
    case 'ArrowUp': return 'previous'
    case 'Tab': return 'complete'
    case 'Enter': return event.shiftKey || isTypedInFull(current, input) ? undefined : 'choose'
    case 'Escape': return 'dismiss'
    default: return undefined
  }
}

/** Whether the input already is the suggested command's token, so choosing it would add nothing but a space. */
function isTypedInFull(suggestion: Suggestion, input: string): boolean {
  return suggestion.command !== undefined && input === `/${suggestion.command}`
}

export function useComposerCommands({ input, setInput, skills, enabledSkillIds, live, onSkillChosen }: {
  input: string
  setInput: (text: string) => void
  skills: readonly SkillOption[]
  enabledSkillIds: readonly string[]
  live: boolean
  /** A skill chosen from the list: the screen turns it on and completes its token. */
  onSkillChosen: (skill: { id: string; name: string }) => void
}) {
  const t = useMgchText()
  const [notice, setNotice] = useState<{ text: string; forInput: string } | null>(null)
  const [index, setIndex] = useState(0)
  const forced = useForcedSend()

  const shownNotice = notice && notice.forInput === input ? notice.text : null
  const suggestions = live || shownNotice ? [] : suggestionsFor(input, skills, enabledSkillIds, t)
  const open = suggestions.length > 0
  const highlighted = Math.min(index, suggestions.length - 1)
  const slash = input.startsWith('/')

  const choose = (suggestion: Suggestion) => {
    setIndex(0)
    if (suggestion.command) setInput(`/${suggestion.command} `)
    else if (suggestion.skill) onSkillChosen(suggestion.skill)
  }

  /** The list's keys while it is open; true when the key was the list's. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>, complete: (suggestion: Suggestion) => void, dismiss: () => void): boolean => {
    const key = open ? listKeyOf(event, suggestions[highlighted], input) : undefined
    if (!key) return false
    const actions: Record<ListKey, () => void> = {
      next: () => setIndex(Math.min(highlighted + 1, suggestions.length - 1)),
      previous: () => setIndex(Math.max(highlighted - 1, 0)),
      complete: () => complete(suggestions[highlighted]),
      choose: () => choose(suggestions[highlighted]),
      dismiss,
    }
    actions[key]()
    event.preventDefault()
    return true
  }

  /** Whether `text` may go out as typed; otherwise the notice says why (MGCH-C-010.3, MGCH-C-010.5). */
  const check = (text: string, imageCount: number): boolean => {
    const result = composerCheck({ text, imageCount })
    if (result.sends) {
      setNotice(null)
      return true
    }
    setNotice({ text: t(result.notice.key, { command: result.notice.command }), forInput: input })
    return false
  }

  /** The composer's forced send of what was typed: a refusal's reason becomes the notice on the restored text. */
  const sendTyped = async (convId: string, text: string, command: GenerationCommand, images: string[]): Promise<boolean> => {
    const outcome = await forced.sendForced(convId, { content: text, output: command, ...(images.length ? { images } : {}) })
    setNotice(outcome.accepted ? null : { text: outcome.message, forInput: text })
    return outcome.accepted
  }

  return {
    suggestions,
    open,
    highlighted,
    slash,
    setHighlighted: setIndex,
    choose,
    onKeyDown,
    notice: shownNotice,
    check,
    sendForced: forced.sendForced,
    sendTyped,
    pendingSend: forced.pending,
    forcedCommand: leadingCommand,
  }
}
