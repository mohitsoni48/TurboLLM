// mgch_tool_policy over the EXISTING resolveToolPolicy (tools/tool-policy.ts), which the plan keeps: generate calls
// follow the ordinary approval rule. characterisation: these cases pass before the feature and must keep passing.
// They are not vacuous: adding generate_image or generate_video to ALWAYS_ASK_TOOLS fails tp-002, tp-003 and tp-004,
// while the contrast case tp-007 keeps run_python asking under a chat allow and auto-allow.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveToolPolicy, type ToolPolicy } from '../../../tools/tool-policy'
import { chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'

interface PolicyInput {
  tool: string
  global: ToolPolicy | null
  chat: 'allow' | 'deny' | null
  auto_allow: boolean
}

const vectors = loadChatVectors<PolicyInput, { policy: ToolPolicy }>('mgch_tool_policy')

for (const entry of vectors.cases) {
  test(`${chatVectorTestName(vectors, entry)} (characterisation)`, () => {
    const { tool, global, chat, auto_allow } = entry.input
    const globalPolicies: Record<string, ToolPolicy> = global === null ? {} : { [tool]: global }
    const chatOverrides: Record<string, 'allow' | 'deny'> = chat === null ? {} : { [tool]: chat }

    assert.deepEqual({ policy: resolveToolPolicy(tool, globalPolicies, chatOverrides, auto_allow) }, entry.expect)
  })
}

test('MGCH-C-002.4 vector:mgch_tool_policy/tp-008 an allow saved for another chat does not reach this one (characterisation)', () => {
  const otherChatOverrides: Record<string, 'allow' | 'deny'> = { generate_image: 'allow' }
  const thisChatOverrides: Record<string, 'allow' | 'deny'> = {}

  assert.equal(resolveToolPolicy('generate_image', {}, otherChatOverrides, false), 'allow', 'the other chat is allowed')
  assert.equal(resolveToolPolicy('generate_image', {}, thisChatOverrides, false), 'ask', 'this chat still asks')
})
