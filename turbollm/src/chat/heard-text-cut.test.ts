// The heard cut of a cascade voice reply (ADR-500 decision 6, arch 3.4): the page measures how many Markdown
// characters were heard, the daemon keeps that much, marks the reply interrupted, and only ever shrinks it (ADR-486).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ConversationStore, IN_MEMORY_DATA_DIR, type Message } from './db'
import { applyHeardCharsToSavedReply, applyPendingHeard, cutReplyToHeard, cutToHeardChars } from './heard-text-cut'

const REPLY = 'First sentence. Second sentence. Third one.'
const FIRST_SENTENCE_CHARS = 'First sentence. '.length
const TWO_SENTENCES_CHARS = 'First sentence. Second sentence. '.length

test('the cut keeps the heard characters and drops the trailing space', () => {
  assert.equal(cutToHeardChars(REPLY, FIRST_SENTENCE_CHARS), 'First sentence.')
  assert.equal(cutToHeardChars(REPLY, 0), '')
})

test('a heard length past the end keeps the whole content', () => {
  assert.equal(cutToHeardChars(REPLY, 500), REPLY)
})

test('cutting a reply marks it interrupted and records the heard length', () => {
  const reply = { content: REPLY, stats: { aborted: true } }
  const cut = cutReplyToHeard(reply, FIRST_SENTENCE_CHARS)
  assert.equal(cut.content, 'First sentence.')
  assert.deepEqual(cut.stats, { aborted: true, interrupted: true, heardChars: FIRST_SENTENCE_CHARS })
  assert.equal(reply.content, REPLY, 'the reply given is not changed')
})

test('a cut that keeps everything leaves the reply as it is', () => {
  const reply = { content: REPLY, stats: { aborted: false } }
  assert.equal(cutReplyToHeard(reply, REPLY.length), reply)
})

function savedReply(content: string, stats: Message['stats'] = { aborted: true }): { db: ConversationStore; msg: Message } {
  const db = new ConversationStore(IN_MEMORY_DATA_DIR)
  const conv = db.createConversation({ title: 'Voice' })
  db.addMessage(conv.id, 'user', 'Tell me three things.')
  return { db, msg: db.addMessage(conv.id, 'assistant', content, { stats }) }
}

test('a saved reply is cut, marked and saved', () => {
  const { db, msg } = savedReply(REPLY)
  try {
    assert.equal(applyHeardCharsToSavedReply({ db }, msg, FIRST_SENTENCE_CHARS), 'saved')
    const row = db.getMessage(msg.id)!
    assert.equal(row.content, 'First sentence.')
    assert.equal(row.stats.interrupted, true)
    assert.equal(row.stats.heardChars, FIRST_SENTENCE_CHARS)
    assert.equal(row.stats.aborted, true, 'the other stats are kept')
  } finally {
    db.close()
  }
})

test('a saved cut only ever shrinks: a later, larger report changes nothing', () => {
  const { db, msg } = savedReply(REPLY)
  try {
    applyHeardCharsToSavedReply({ db }, msg, FIRST_SENTENCE_CHARS)
    const cut = db.getMessage(msg.id)!
    assert.equal(applyHeardCharsToSavedReply({ db }, cut, TWO_SENTENCES_CHARS), 'unchanged')
    assert.equal(applyHeardCharsToSavedReply({ db }, cut, FIRST_SENTENCE_CHARS), 'unchanged')
    assert.equal(db.getMessage(msg.id)!.content, 'First sentence.')
  } finally {
    db.close()
  }
})

test('a saved reply heard to the end is left whole and unmarked', () => {
  const { db, msg } = savedReply(REPLY)
  try {
    assert.equal(applyHeardCharsToSavedReply({ db }, msg, REPLY.length), 'unchanged')
    const row = db.getMessage(msg.id)!
    assert.equal(row.content, REPLY)
    assert.equal(row.stats.interrupted, undefined)
  } finally {
    db.close()
  }
})

test('an edited reply is left alone', () => {
  const { db, msg } = savedReply(REPLY)
  try {
    db.updateMessage(msg.id, { edited: true })
    assert.equal(applyHeardCharsToSavedReply({ db }, db.getMessage(msg.id)!, FIRST_SENTENCE_CHARS), 'unchanged')
    assert.equal(db.getMessage(msg.id)!.content, REPLY)
  } finally {
    db.close()
  }
})

test('pending heard lengths cut and mark only the replies they name, and the list given is not changed', () => {
  const messages = [
    { id: 'u1', role: 'user', content: 'Question one.', stats: {} },
    { id: 'a1', role: 'assistant', content: REPLY, stats: { aborted: true } },
    { id: 'u2', role: 'user', content: 'Question two.', stats: {} },
    { id: 'a2', role: 'assistant', content: 'Another reply.', stats: {} },
  ]
  const pending = (id: string) => ({ a1: FIRST_SENTENCE_CHARS, u2: 3 } as Record<string, number>)[id]
  const history = applyPendingHeard(messages, pending)
  assert.equal(history[1].content, 'First sentence.')
  assert.deepEqual(history[1].stats, { aborted: true, interrupted: true, heardChars: FIRST_SENTENCE_CHARS })
  assert.equal(history[0], messages[0])
  assert.equal(history[2], messages[2], 'a user message is never cut')
  assert.equal(history[3], messages[3])
  assert.equal(messages[1].content, REPLY)
  assert.deepEqual(messages[1].stats, { aborted: true })
})

test('an empty reply stopped before anything was heard is marked interrupted (ADR-500: the question is still unanswered)', () => {
  const cut = cutReplyToHeard({ content: '', stats: { aborted: true } }, 0)
  assert.equal(cut.content, '')
  assert.deepEqual(cut.stats, { aborted: true, interrupted: true, heardChars: 0 })
})

test('a saved empty reply with nothing heard is marked, once', () => {
  const { db, msg } = savedReply('')
  try {
    assert.equal(applyHeardCharsToSavedReply({ db }, msg, 0), 'saved')
    const row = db.getMessage(msg.id)!
    assert.equal(row.stats.interrupted, true)
    assert.equal(row.stats.heardChars, 0)
    assert.equal(applyHeardCharsToSavedReply({ db }, row, 0), 'unchanged')
  } finally {
    db.close()
  }
})

test('a smaller report after a saved cut cuts it further', () => {
  const { db, msg } = savedReply(REPLY)
  try {
    applyHeardCharsToSavedReply({ db }, msg, TWO_SENTENCES_CHARS)
    assert.equal(applyHeardCharsToSavedReply({ db }, db.getMessage(msg.id)!, FIRST_SENTENCE_CHARS), 'saved')
    const row = db.getMessage(msg.id)!
    assert.equal(row.content, 'First sentence.')
    assert.equal(row.stats.heardChars, FIRST_SENTENCE_CHARS)
  } finally {
    db.close()
  }
})
