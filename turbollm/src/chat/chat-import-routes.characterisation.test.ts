// characterisation (R1 of the gallery seam plan): the JSON chat import route as it behaves before it moves out of
// chat-routes.ts into chat-import-routes.ts and gains the archive form. Driven over HTTP on a booted daemon, not through
// registerChatRoutes, so these tests hold the route's answers fixed across the move. They must pass before and after.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { galleryFixtureBytes } from '../media/gallery/test/test-support/gallery-vectors'
import { bootTestDaemon, type TestDaemon } from '../test-support/test-daemon'

interface ImportedMessage {
  role: string
  content: string
  toolCalls?: Record<string, unknown>[] | null
  transcript?: string
}

interface ImportedChat {
  title: string
  modelKey: string
  toolPolicy?: string | null
  messages: ImportedMessage[]
}

async function daemon(t: TestContext): Promise<TestDaemon> {
  const booted = await bootTestDaemon()
  t.after(() => booted.stop())
  return booted
}

async function importBody(d: TestDaemon, body: string): Promise<{ status: number; body: { id?: string; error?: { code: string } } }> {
  const res = await fetch(`${d.origin}/api/v1/conversations/import`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
  return { status: res.status, body: (await res.json()) as { id?: string; error?: { code: string } } }
}

async function imported(d: TestDaemon, body: unknown): Promise<ImportedChat> {
  const answer = await importBody(d, JSON.stringify(body))
  assert.equal(answer.status, 201, `the import answered ${answer.status} ${JSON.stringify(answer.body)}`)
  assert.equal(typeof answer.body.id, 'string')
  const res = await fetch(`${d.origin}/api/v1/conversations/${answer.body.id}`)
  assert.equal(res.status, 200)
  return (await res.json()) as ImportedChat
}

function conversationCount(d: TestDaemon): number {
  return d.deps.db.listConversations(undefined, 'all').length
}

function exportFile(messages: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { turbollm_version: '1.0.0', exported_at: '2026-12-01T12:00:00.000Z', format: 'export', chat_id: 'c1', title: 'Saved chat', model: 'm-1', persona: 'default', messages, settings_snapshot: {}, files_included: false, ...extra }
}

test('R1 characterisation an export file imports its user and assistant turns, title and model, skipping other roles', async (t) => {
  const d = await daemon(t)
  const chat = await imported(d, exportFile([
    { role: 'system', content: 'ignored' },
    { role: 'user', content: 'hello', ts: 'x' },
    { role: 'assistant', content: 'hi', ts: 'y' },
  ]))
  assert.deepEqual({ title: chat.title, model: chat.modelKey }, { title: 'Saved chat', model: 'm-1' })
  assert.deepEqual(chat.messages.map((m) => [m.role, m.content]), [['user', 'hello'], ['assistant', 'hi']])
})

test('R1 characterisation the research persona imports as force_web_search and a debug snapshot imports too', async (t) => {
  const d = await daemon(t)
  const research = await imported(d, exportFile([{ role: 'user', content: 'look it up' }], { persona: 'research' }))
  assert.equal(research.toolPolicy, 'force_web_search')
  const debug = await imported(d, exportFile([{ role: 'user', content: 'debugging' }], { format: 'debug' }))
  assert.deepEqual(debug.messages.map((m) => m.content), ['debugging'])
})

test('R1 characterisation tool calls import without their file references, and a voice message’s words become its text', async (t) => {
  const d = await daemon(t)
  const chat = await imported(d, exportFile([
    { role: 'user', content: '', transcript: 'spoken words' },
    { role: 'assistant', content: 'ran it', tool_calls: [{ id: 'c1', name: 'run_python', args: {}, result: 'ok', files: ['attachment:abc'], outputs: [{ name: 'a.png', file: 'attachment:abc', size: 3 }] }, 'not an object'] },
  ]))
  assert.deepEqual([chat.messages[0]?.content, chat.messages[0]?.transcript], ['spoken words', 'spoken words'])
  const calls = chat.messages[1]?.toolCalls ?? []
  assert.equal(calls.length, 1, 'the non-object tool call is skipped')
  assert.deepEqual({ files: calls[0]?.files, outputs: calls[0]?.outputs, name: calls[0]?.name }, { files: undefined, outputs: undefined, name: 'run_python' })
})

test('R1 characterisation an OpenAI bare array imports without system turns, titled from its first user message cut to 60 characters', async (t) => {
  const d = await daemon(t)
  const long = `${'word '.repeat(20)}end`
  const chat = await imported(d, [
    { role: 'system', content: 'be nice' },
    { role: 'user', content: long },
    { role: 'assistant', content: [{ type: 'text', text: 'part one' }, { type: 'image_url', image_url: {} }, { type: 'text', text: 'part two' }] },
  ])
  assert.equal(chat.title, long.replace(/\s+/g, ' ').slice(0, 60))
  assert.deepEqual(chat.messages.map((m) => [m.role, m.content]), [['user', long], ['assistant', 'part one\npart two']])
})

test('R1 characterisation an OpenAI object imports with its title and model', async (t) => {
  const d = await daemon(t)
  const chat = await imported(d, { title: '  Named  ', model: 'gpt-x', messages: [{ role: 'user', content: 'q' }] })
  assert.deepEqual({ title: chat.title, model: chat.modelKey }, { title: 'Named', model: 'gpt-x' })
})

test('R1 characterisation malformed files are refused 400 invalid_file and create no chat', async (t) => {
  const d = await daemon(t)
  const before = conversationCount(d)
  const cases: [string, string][] = [
    ['not JSON', '{nope'],
    ['a scalar', '42'],
    ['an export without messages', JSON.stringify({ format: 'export', chat_id: 'c', title: 't' })],
    ['an export without chat_id', JSON.stringify({ format: 'export', title: 't', messages: [] })],
    ['an export without title', JSON.stringify({ format: 'export', chat_id: 'c', messages: [] })],
    ['an unrecognised object', JSON.stringify({ hello: 'world' })],
    ['an OpenAI array with no usable turn', JSON.stringify([{ role: 'system', content: 'x' }])],
  ]
  for (const [what, body] of cases) {
    const answer = await importBody(d, body)
    assert.deepEqual({ status: answer.status, code: answer.body.error?.code }, { status: 400, code: 'invalid_file' }, what)
  }
  assert.equal(conversationCount(d), before, 'no chat was created')
})

test('R1 characterisation MGGL-C-041.2 the pre-feature export fixture imports with the same roles and contents in order', async (t) => {
  const d = await daemon(t)
  const chat = await imported(d, JSON.parse(galleryFixtureBytes('pre-feature.turbollm-chat.json').toString('utf8')))
  assert.deepEqual({ title: chat.title, messages: chat.messages.map((m) => [m.role, m.content]) }, { title: 'Fixture chat', messages: [['user', 'hello'], ['assistant', 'hi']] })
})

// TSUP-C-044.2: the answers of the route-table import tests (chat-import.test.ts transcript tests and
// chat-routes.import-files.test.ts) asserted over HTTP on a booted daemon, before those tests are retired.
const OTHER_CHATS_IMAGE = `attachment:${'b'.repeat(64)}.png`

test('TSUP-C-044.2 characterisation tool calls keep id, name, args and result and leave out files and outputs', async (t) => {
  const d = await daemon(t)
  const chat = await imported(d, exportFile([
    { role: 'user', content: 'Plot it' },
    {
      role: 'assistant', content: 'Done',
      tool_calls: [{ id: 't1', name: 'run_python', args: { code: 'plot()' }, result: 'ok', files: [OTHER_CHATS_IMAGE], outputs: [{ name: 'chart.png', file: OTHER_CHATS_IMAGE, size: 8 }] }],
    },
  ]))
  const reply = chat.messages.find((m) => m.role === 'assistant')
  assert.deepEqual(reply?.toolCalls, [{ id: 't1', name: 'run_python', args: { code: 'plot()' }, result: 'ok' }])
})

test('TSUP-C-044.2 characterisation tool call entries that are not objects (null, a number, an array) are skipped', async (t) => {
  const d = await daemon(t)
  const chat = await imported(d, exportFile([
    { role: 'user', content: 'Plot it' },
    { role: 'assistant', content: 'Done', tool_calls: [{ id: 't1', name: 'run_python', args: {}, result: 'ok' }, null, 7, ['x']] },
  ]))
  const reply = chat.messages.find((m) => m.role === 'assistant')
  assert.deepEqual(reply?.toolCalls?.map((call) => call.id), ['t1'])
})

test('TSUP-C-044.2 characterisation no imported message names the other chat’s file', async (t) => {
  const d = await daemon(t)
  const chat = await imported(d, exportFile([
    { role: 'user', content: 'Plot it' },
    { role: 'assistant', content: 'Done', tool_calls: [{ id: 't1', name: 'run_python', args: {}, result: 'ok', files: [OTHER_CHATS_IMAGE], outputs: [{ name: 'chart.png', file: OTHER_CHATS_IMAGE, size: 8 }] }] },
  ]))
  assert.equal(chat.messages.length, 2)
  assert.ok(!JSON.stringify(chat.messages).includes(OTHER_CHATS_IMAGE), 'no message names the other chat’s file')
})

test('TSUP-C-044.2 characterisation transcripts: a voice-only user message takes its words as text, a typed one keeps both, an assistant reply has none', async (t) => {
  const d = await daemon(t)
  const chat = await imported(d, exportFile([
    { role: 'user', content: '', transcript: 'what is the weather' },
    { role: 'assistant', content: 'Sunny.' },
    { role: 'user', content: 'my question', transcript: 'in Berlin' },
  ]))
  assert.deepEqual(chat.messages.map((m) => [m.content, m.transcript]), [
    ['what is the weather', 'what is the weather'],
    ['Sunny.', undefined],
    ['my question', 'in Berlin'],
  ])
})

test('TSUP-C-044.2 characterisation an assistant entry’s transcript is ignored', async (t) => {
  const d = await daemon(t)
  const chat = await imported(d, exportFile([{ role: 'user', content: 'hi' }, { role: 'assistant', content: '', transcript: 'not mine' }]))
  assert.deepEqual([chat.messages[1]?.content, chat.messages[1]?.transcript], ['', undefined])
})

test('TSUP-C-044.2 characterisation a transcript that is not a string (a number, an object) is ignored', async (t) => {
  const d = await daemon(t)
  const chat = await imported(d, exportFile([{ role: 'user', content: '', transcript: 42 }, { role: 'user', content: 'typed', transcript: { words: 'x' } }]))
  assert.deepEqual(chat.messages.map((m) => [m.content, m.transcript]), [['', undefined], ['typed', undefined]])
})
