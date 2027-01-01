// mgch_send_route over the planned domain/send-route.ts: what the chat API does with a message (the model's turn, a
// forced generation with its mode and prompt, or a refusal before anything is stored) and which rows it stores.
// Skills are not an input of the route (plan section 2).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'

interface SentMessage {
  text: string
  /** The send body's `output`; absent is `auto`. */
  output?: 'auto' | 'image' | 'video'
  imageCount: number
  hasMediaGenerate: boolean
}

type SendRoute = (message: SentMessage) => Record<string, unknown>

interface SendRouteInput {
  text: string
  output?: 'auto' | 'image' | 'video'
  image_count: number
  has_media_generate: boolean
}

const vectors = loadChatVectors<SendRouteInput, Record<string, unknown>>('mgch_send_route')

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    const sendRoute = await seamFunction<SendRoute>('chat/media/domain/send-route.ts', 'sendRoute', chatCaseCriteria(vectors, entry))
    const message: SentMessage = { text: entry.input.text, imageCount: entry.input.image_count, hasMediaGenerate: entry.input.has_media_generate }
    if (entry.input.output !== undefined) message.output = entry.input.output

    assert.deepEqual(sendRoute(message), entry.expect)
  })
}
