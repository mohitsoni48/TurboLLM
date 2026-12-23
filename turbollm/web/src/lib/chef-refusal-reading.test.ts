// characterisation (RP-32, CHEF-C-010, CHEF-C-011.4, CHEF-C-011.7, CHEF-C-011.8 reader): vector chef_refusal_reading.
// Each web reader of a chat route refusal (the forced send of the composer and panel, the part Retry, and the model
// turn of send, Regenerate and Save & Resend) reads the code, text and fields the vector fixes from the body before
// and after CHEF-C-101. The readers do not change: the pairs of a case before and after share one expectation, and the
// model-turn reader shows the parent's reason once the body carries `message` (rr-013, rr-014). Passes on the base
// commit and after the change.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fakeDaemonTable } from '../test/fake-daemon-table'
import { ApiError } from './api'
import { continueConversation } from './chat-api'
import { GenerationRefusal, retryPart, sendForcedMessage } from './mgch-api'

interface ReadingCase {
  id: string
  note: string
  input: { reader: 'forced_send' | 'part_retry' | 'model_turn'; status: number; body: Record<string, unknown> }
  expect: { code: string; shown: string; fields: string[] }
}

const VECTORS = join(import.meta.dirname, '..', '..', '..', '..', 'specs', 'chat-engine-fixes', 'validation', 'vectors', 'chef_refusal_reading.json')
const CASES = (JSON.parse(readFileSync(VECTORS, 'utf8')) as { cases: ReadingCase[] }).cases

const CRITERION: Record<string, string> = {
  forced_send: 'CHEF-C-011.7',
  part_retry: 'CHEF-C-011.4',
  model_turn: 'CHEF-C-010.2',
}

/** The fake daemon answers every chat route with the case's status and body. */
function answerWith(c: ReadingCase): void {
  fakeDaemonTable().route('test', (request) =>
    request.path.startsWith('/api/v1/conversations/')
      ? new Response(Object.keys(c.input.body).length ? JSON.stringify(c.input.body) : 'Bad gateway', { status: c.input.status, headers: { 'content-type': 'application/json' } })
      : null,
  )
}

/** What the reader took from the refusal: the code it branches on, the text the page shows and the fields it marks. */
async function read(reader: ReadingCase['input']['reader']): Promise<{ code: string; shown: string; fields: string[] }> {
  try {
    if (reader === 'forced_send') await sendForcedMessage('c1', { content: '/image a fox', output: 'image', requestKey: 'k' }, new AbortController().signal)
    else if (reader === 'part_retry') await retryPart('c1', 'm1', 'p1')
    else await continueConversation('c1', new AbortController().signal, undefined, undefined, undefined, 'm1').next()
  } catch (error) {
    if (error instanceof GenerationRefusal) return { code: error.category, shown: error.reason, fields: error.fields.map((f) => f.field) }
    if (error instanceof ApiError) return { code: error.code, shown: error.message, fields: [] }
    throw error
  }
  throw new Error(`the ${reader} reader accepted a refusal`)
}

describe('vector chef_refusal_reading (characterisation)', () => {
  for (const c of CASES) {
    const criterion = Number(c.id.slice(3)) >= 12 ? 'CHEF-C-011.8' : CRITERION[c.input.reader]
    it(`${criterion} ${c.id} ${c.note}`, async () => {
      answerWith(c)
      expect(await read(c.input.reader)).toEqual(c.expect)
    })
  }
})
