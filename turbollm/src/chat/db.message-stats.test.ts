// A reply interrupted in a cascade voice conversation keeps how much of it was heard (ADR-500 decision 6) in its
// stats JSON, beside heardMs: no column, no migration.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ConversationStore, IN_MEMORY_DATA_DIR, type MessageStats } from './db'

function storeWithConversation(): { db: ConversationStore; convId: string } {
  const db = new ConversationStore(IN_MEMORY_DATA_DIR)
  return { db, convId: db.createConversation({ title: 'Voice' }).id }
}

test('an interrupted reply reads back its interrupted flag and heard length', () => {
  const { db, convId } = storeWithConversation()
  try {
    const interrupted: Partial<MessageStats> = { aborted: true, interrupted: true, heardChars: 42 }
    const reply = db.addMessage(convId, 'assistant', 'Some heard text.', { stats: interrupted })
    const saved = db.getMessage(reply.id)!
    assert.equal(saved.stats.interrupted, true)
    assert.equal(saved.stats.heardChars, 42)
  } finally {
    db.close()
  }
})

test('a reply saved before the fields existed reads them as undefined', () => {
  const { db, convId } = storeWithConversation()
  try {
    const reply = db.addMessage(convId, 'assistant', 'An old reply.', { stats: { aborted: false } })
    const saved = db.getMessage(reply.id)!
    assert.equal(saved.stats.interrupted, undefined)
    assert.equal(saved.stats.heardChars, undefined)
  } finally {
    db.close()
  }
})

test('a voice reply reads back its voice mark (ADR-501 d5); a typed one has none', () => {
  const { db, convId } = storeWithConversation()
  try {
    const voiceStats: Partial<MessageStats> = { aborted: false, ctxUsed: 1400, voice: true }
    const voiceReply = db.addMessage(convId, 'assistant', 'Paris.', { stats: voiceStats })
    const typedReply = db.addMessage(convId, 'assistant', 'Paris.', { stats: { aborted: false } })
    assert.equal(db.getMessage(voiceReply.id)!.stats.voice, true)
    assert.equal(db.getMessage(typedReply.id)!.stats.voice, undefined)
  } finally {
    db.close()
  }
})
