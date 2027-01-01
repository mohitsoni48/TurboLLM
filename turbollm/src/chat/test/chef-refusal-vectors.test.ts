// vector chef_refusal_body (RP-32, CHEF-C-010, CHEF-C-011, CHEF-C-101) against the one chat refusal body builder the
// seam plan names (section 3.6: src/chat/chat-refusal.ts): chatRefusalBody(code, message) for a chat refusal,
// mediaRefusalBody(parentBody) for a media refusal built from the parent's failureBody, and chatRefusalStatus(category)
// for the chat routes' status table. The `chat_before_change` and `media` cases are the parent's body builder, which
// stays unchanged (CHEF-C-011.5, CHEF-C-011.6).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { failureBody, type MediaFailureBody } from '../../media/http/refusal'
import { chefCases } from './test-support/chef-vectors'
import { plannedExport, plannedModule } from './test-support/planned-module'

interface BodyInput {
  route: 'chat' | 'chat_before_change' | 'media'
  show_status?: boolean
  refusal: { kind: 'chat' | 'media'; code?: string; message?: string; category?: string; capability?: string; machine?: string; fields?: { field: string; rule: string }[] }
}

interface BodyExpect {
  error: Record<string, unknown>
  status?: number
}

interface ChatRefusal {
  chatRefusalBody(code: string, message: string): unknown
  mediaRefusalBody(parentBody: MediaFailureBody): unknown
  chatRefusalStatus(category: string): number
}

async function chatRefusal(): Promise<ChatRefusal> {
  const module = await plannedModule<Record<string, unknown>>(new URL('../chat-refusal.ts', import.meta.url), '3.6')
  return {
    chatRefusalBody: plannedExport(module, 'chatRefusalBody', '3.6'),
    mediaRefusalBody: plannedExport(module, 'mediaRefusalBody', '3.6'),
    chatRefusalStatus: plannedExport(module, 'chatRefusalStatus', '3.6'),
  }
}

function parentBody(refusal: BodyInput['refusal']): MediaFailureBody {
  return failureBody(refusal.category ?? '', { capability: refusal.capability, machine: refusal.machine, fields: refusal.fields })
}

const CRITERION: Record<string, string> = {
  'rb-001': 'CHEF-C-010.1',
  'rb-002': 'CHEF-C-010.2',
  'rb-003': 'CHEF-C-011.1',
  'rb-004': 'CHEF-C-011.2',
  'rb-005': 'CHEF-C-011.3',
  'rb-006': 'CHEF-C-011',
  'rb-010': 'CHEF-C-010',
}

describe('vector chef_refusal_body', () => {
  for (const c of chefCases<BodyInput, BodyExpect>('chef_refusal_body').filter((v) => v.input.route === 'chat')) {
    const criterion = c.input.show_status ? 'CHEF-C-011.9' : (CRITERION[c.id] ?? 'CHEF-C-011')
    it(`${criterion} ${c.id} ${c.note}`, async () => {
      const builders = await chatRefusal()
      const { refusal } = c.input
      const body = refusal.kind === 'chat' ? builders.chatRefusalBody(refusal.code ?? '', refusal.message ?? '') : builders.mediaRefusalBody(parentBody(refusal))
      assert.deepEqual(body, { error: c.expect.error })
      if (c.input.show_status) assert.equal(builders.chatRefusalStatus(refusal.category ?? ''), c.expect.status)
    })
  }

  for (const c of chefCases<BodyInput, BodyExpect>('chef_refusal_body').filter((v) => v.input.route !== 'chat')) {
    const criterion = c.input.route === 'media' ? 'CHEF-C-011.6' : 'CHEF-C-011.5'
    it(`${criterion} ${c.id} characterisation: ${c.note}`, () => {
      assert.deepEqual(parentBody(c.input.refusal), { error: c.expect.error })
    })
  }
})
