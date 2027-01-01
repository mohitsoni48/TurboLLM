// mgch_composer_check, mgch_slash_list and mgch_leading_token over the planned pure web module
// web/src/media/chat/composer-commands.ts (seam plan section 2, web): the composer's local check of a leading
// /image or /video, the `/` suggestion list, and what a leading token or an @ mention turns on. Same vector files
// as the reference implementations in tools/reference/.
import { describe, expect, it } from 'vitest'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from '../../test/mgch-spec'

type Command = 'image' | 'video'

interface ComposerCheckInput {
  text: string
  imageCount: number
}

type ComposerCheck = { sends: true } | { sends: false; notice: { key: string; command: string } }

interface LeadingTokenInput {
  text: string
  skillIds: readonly string[]
}

interface LeadingToken {
  command: Command | null
  skillsTurnedOn: string[]
  text: string
}

interface ComposerCommands {
  composerCheck?: (input: ComposerCheckInput) => ComposerCheck
  slashEntries?: (skillIds: readonly string[]) => string[]
  leadingToken?: (input: LeadingTokenInput) => LeadingToken
}

const PLANNED_MODULE = './composer-commands.ts'
const PLANNED_MODULES = import.meta.glob<ComposerCommands>('./composer-commands.ts')

async function plannedFunction<K extends keyof ComposerCommands>(name: K, criteria: string): Promise<NonNullable<ComposerCommands[K]>> {
  const load = PLANNED_MODULES[PLANNED_MODULE]
  expect(load, `${criteria}: the planned seam web/src/media/chat/composer-commands.ts is missing`).toBeDefined()
  const found = (await load())[name]
  expect(found, `${criteria}: web/src/media/chat/composer-commands.ts has no exported function ${name}`).toBeTypeOf('function')
  return found as NonNullable<ComposerCommands[K]>
}

const composerChecks = loadChatVectors<{ text: string; image_count: number }, { sends: boolean; notice?: { key: string; command: string } }>('mgch_composer_check')
const slashLists = loadChatVectors<{ skill_ids: string[] }, { entries: string[] }>('mgch_slash_list')
const leadingTokens = loadChatVectors<{ text: string; skill_ids: string[] }, { command: Command | null; skills_turned_on: string[]; text: string }>('mgch_leading_token')

describe('mgch_composer_check (web composer-commands.ts)', () => {
  for (const entry of composerChecks.cases) {
    it(chatVectorTestName(composerChecks, entry), async () => {
      const composerCheck = await plannedFunction('composerCheck', chatCaseCriteria(composerChecks, entry))

      expect(composerCheck({ text: entry.input.text, imageCount: entry.input.image_count })).toEqual(entry.expect)
    })
  }
})

describe('mgch_slash_list (web composer-commands.ts)', () => {
  for (const entry of slashLists.cases) {
    it(chatVectorTestName(slashLists, entry), async () => {
      const slashEntries = await plannedFunction('slashEntries', chatCaseCriteria(slashLists, entry))

      expect(slashEntries(entry.input.skill_ids)).toEqual(entry.expect.entries)
    })
  }
})

describe('mgch_leading_token (web composer-commands.ts)', () => {
  for (const entry of leadingTokens.cases) {
    it(chatVectorTestName(leadingTokens, entry), async () => {
      const leadingToken = await plannedFunction('leadingToken', chatCaseCriteria(leadingTokens, entry))

      const found = leadingToken({ text: entry.input.text, skillIds: entry.input.skill_ids })

      expect({ command: found.command, skills_turned_on: found.skillsTurnedOn, text: found.text }).toEqual(entry.expect)
    })
  }
})
