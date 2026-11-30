// The public message shape (dto.ts): `include=attachments` is documented as data: URIs (openapi.ts MessageInput), so
// an image the chat store keeps as a file reference (chat/attachments.ts) goes out read back to its data URI.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { test } from 'node:test'
import { AttachmentStore } from '../chat/attachments'
import type { ToolCallRecord } from '../chat/db'
import { tmpDir } from '../test-support/tmp'
import { PUBLIC_TOOL_CALL_FIELDS, toMessageDTO, type HeavyField } from './dto'
import { publicSink } from './generation'
import { buildOpenApiDocument } from './openapi'
import type { ChatMessage } from '../chat/store/types'

/** A stored tool call with every field set: Required, so a field added to ToolCallRecord must be added here too, and
 *  the tests below then show whether it reaches the wire. */
const everyField: Required<ToolCallRecord> = {
  id: 'call_1', name: 'run_python', args: { code: 'print(1)' }, result: '1', error: 'none',
  files: [`attachment:${'c'.repeat(64)}.png`],
  outputs: [{ name: 'chart.png', sandboxName: 'chart.png', file: `attachment:${'c'.repeat(64)}.png`, size: 3 }],
  notKept: ['big.csv'], diff: '-a\n+b', patch: '@@', firstChangedLine: 1, subagent: true, reverted: true,
}

const REF = `attachment:${'a'.repeat(64)}.png`
const GONE = `attachment:${'b'.repeat(64)}.png`
const files = { inline: async (a: string) => (a === REF ? 'data:image/png;base64,iVBORw0KGgo=' : a === GONE ? null : a) }

const message = (attachments: string[]) => ({
  id: 'm1', chatId: 'c1', seq: 1, role: 'user', content: 'look', status: 'complete', version: 1,
  createdAt: '2026-10-31T00:00:00.000Z', edited: false, attachments,
}) as unknown as ChatMessage

test('include=attachments: references read back to data URIs, inline ones as they are, a missing file left out', async () => {
  const dto = await toMessageDTO(message([REF, 'data:image/jpeg;base64,AAAA', GONE]), new Set<HeavyField>(['attachments']), files)
  assert.deepEqual(dto.attachments, ['data:image/png;base64,iVBORw0KGgo=', 'data:image/jpeg;base64,AAAA'])
})

test('include=attachments for another tenant: a reference string it posted is returned as stored, never read from disk', async () => {
  let reads = 0
  const dto = await toMessageDTO(message([REF]), new Set<HeavyField>(['attachments']), { inline: async (a) => { reads++; return a } }, 'acme')
  assert.deepEqual(dto.attachments, [REF])
  assert.equal(reads, 0)
})

test('without include=attachments no file is read', async () => {
  let reads = 0
  const dto = await toMessageDTO(message([REF]), new Set<HeavyField>(), { inline: async (a) => { reads++; return a } })
  assert.equal(dto.attachments, undefined)
  assert.equal(reads, 0)
})

test('include=attachments leaves out a file made for download: the field carries images and clips only (GitHub #52)', async () => {
  const dir = tmpDir('tllm-dto-download-')
  try {
    const store = new AttachmentStore(dir)
    const csv = await store.saveFile(Buffer.from('a,b\n1,2\n'), 'csv')
    const dto = await toMessageDTO(message([csv!, 'data:image/jpeg;base64,AAAA']), new Set<HeavyField>(['attachments']), store)
    assert.deepEqual(dto.attachments, ['data:image/jpeg;base64,AAAA'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('include=tool_calls sends only the public fields of a tool call, whatever else the stored record carries (GitHub #52)', async () => {
  const m = { ...message([]), toolCalls: [everyField] } as unknown as ChatMessage
  const dto = await toMessageDTO(m, new Set<HeavyField>(['tool_calls']), files)
  assert.deepEqual(dto.tool_calls, [{ id: 'call_1', name: 'run_python', args: { code: 'print(1)' }, result: '1', error: 'none' }])
})

test('include=tool_calls leaves out a stored entry that is not a tool call object', async () => {
  const m = { ...message([]), toolCalls: ['call_1', null, [everyField], { id: 'call_2', name: 'fetch_url', args: {} }] } as unknown as ChatMessage
  const dto = await toMessageDTO(m, new Set<HeavyField>(['tool_calls']), files)
  assert.deepEqual(dto.tool_calls, [{ id: 'call_2', name: 'fetch_url', args: {} }])
})

test('a run streams a tool call with the same public fields and its status, and the other events as they are (GitHub #52)', async () => {
  const sent: Array<{ event: string; data: unknown }> = []
  const sink = publicSink((ev) => { sent.push(ev) })
  await sink({ event: 'tool_call', data: { ...everyField, status: 'done' } })
  await sink({ event: 'tool_call', data: 'not a call' })
  await sink({ event: 'delta', data: { delta: 'hi' } })
  await sink({ event: 'progress', data: { pct: 50 } })
  assert.deepEqual(sent, [
    { event: 'tool_call', data: { id: 'call_1', name: 'run_python', args: { code: 'print(1)' }, result: '1', error: 'none', status: 'done' } },
    { event: 'delta', data: { delta: 'hi' } },
  ])
})

test('the OpenAPI document names exactly the public tool-call fields, and no others', () => {
  const message = buildOpenApiDocument('1.0.0').components.schemas.Message as { properties: { tool_calls: { items: { properties: object; additionalProperties: boolean } } } }
  const toolCall = message.properties.tool_calls.items
  assert.deepEqual(Object.keys(toolCall.properties).sort(), [...PUBLIC_TOOL_CALL_FIELDS].sort())
  assert.equal(toolCall.additionalProperties, false)
})
