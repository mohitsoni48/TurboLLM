// mgch_tool_offer over the planned domain/tool-offer.ts and domain/tool-definitions.ts: which generate tools a turn
// offers the model, and the fields each one's JSON schema declares. Availability is never an input of the offer
// (plan section 2), so cases that differ only in availability (to-004, to-005) must give the same offer as to-001.
// Revision 20: each description carries `value:mgch.tool.shown_note` (MGCH-C-008.1), and the offer takes the turn's
// withheld set, the generate tools whose calls expired or were declined earlier in the turn (MGCH-C-092, plan section
// 2: `offeredGenerateTools(settings, withheldThisTurn)`). Earlier turns are never an input (to-012).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'

type GenerateToolName = 'generate_image' | 'generate_video'

interface TurnToolSettings {
  chatAllowsTools: boolean
  modelSupportsTools: boolean
  allowedTools: string[] | null
  hasMediaGenerate: boolean
}

interface GenerateToolDefinition {
  name: GenerateToolName
  description: string
  parameters: { type: 'object'; properties: Record<string, unknown>; required: string[] }
}

type OfferedGenerateTools = (turn: TurnToolSettings, withheldThisTurn: ReadonlySet<GenerateToolName>) => GenerateToolName[]
type GenerateToolDefinitionOf = (name: GenerateToolName) => GenerateToolDefinition

interface OfferInput {
  chat_allows_tools: boolean
  model_supports_tools: boolean
  allowed_tools: string[] | null
  has_media_generate: boolean
  availability: string
  earlier_in_turn?: { tool: GenerateToolName; answer: 'expired' | 'declined' | 'allowed' }[]
  earlier_turns?: { tool: GenerateToolName; answer: string }[]
}

type OfferedSchema = { required: string[]; fields: string[]; note?: string }

/** The answers that withhold a generate tool for the rest of its turn (MGCH-C-092). */
const WITHHOLDING_ANSWERS = new Set(['expired', 'declined'])

const vectors = loadChatVectors<OfferInput, { offered: Partial<Record<GenerateToolName, OfferedSchema>> }>('mgch_tool_offer')

/** The schema's field names compared as a set: the vector lists them in the spec's order, the schema may not. */
function asFieldSet(schema: OfferedSchema): Omit<OfferedSchema, 'note'> {
  return { required: [...schema.required].sort(), fields: [...schema.fields].sort() }
}

function withheldIn(input: OfferInput): ReadonlySet<GenerateToolName> {
  return new Set((input.earlier_in_turn ?? []).filter((earlier) => WITHHOLDING_ANSWERS.has(earlier.answer)).map((earlier) => earlier.tool))
}

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    const criterion = chatCaseCriteria(vectors, entry)
    const offeredGenerateTools = await seamFunction<OfferedGenerateTools>('chat/media/domain/tool-offer.ts', 'offeredGenerateTools', criterion)
    const generateToolDefinition = await seamFunction<GenerateToolDefinitionOf>('chat/media/domain/tool-definitions.ts', 'generateToolDefinition', criterion)
    const names = offeredGenerateTools(
      {
        chatAllowsTools: entry.input.chat_allows_tools,
        modelSupportsTools: entry.input.model_supports_tools,
        allowedTools: entry.input.allowed_tools,
        hasMediaGenerate: entry.input.has_media_generate,
      },
      withheldIn(entry.input),
    )
    const offered: Partial<Record<GenerateToolName, Omit<OfferedSchema, 'note'>>> = {}
    for (const name of names) {
      const definition = generateToolDefinition(name)
      assert.equal(definition.name, name, `${criterion}: the definition of ${name} names itself`)
      offered[name] = asFieldSet({ required: definition.parameters.required, fields: Object.keys(definition.parameters.properties) })
      const note = (entry.expect.offered[name] as OfferedSchema | undefined)?.note
      if (note !== undefined) assert.ok(definition.description.includes(note), `${criterion}: the description of ${name} carries the shown note: ${JSON.stringify(definition.description)}`)
    }
    const expected = Object.fromEntries(Object.entries(entry.expect.offered).map(([name, schema]) => [name, asFieldSet(schema as OfferedSchema)]))

    assert.deepEqual({ offered }, { offered: expected })
  })
}
