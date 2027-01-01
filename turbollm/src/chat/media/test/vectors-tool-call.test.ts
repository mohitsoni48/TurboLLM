// mgch_tool_call over the planned domain/tool-call.ts: the job mode of a generate call (the tool plus whether a
// non-empty input_image is given) and the approval text key the approval bar shows with the whole prompt.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'

type GenerateCallMode = (tool: string, args: Record<string, unknown>) => string
type GenerateCallApprovalKey = (tool: string, args: Record<string, unknown>) => string

const vectors = loadChatVectors<{ tool: string; arguments: Record<string, unknown> }, { mode: string; approval: string }>('mgch_tool_call')

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    const criterion = chatCaseCriteria(vectors, entry)
    const generateCallMode = await seamFunction<GenerateCallMode>('chat/media/domain/tool-call.ts', 'generateCallMode', criterion)
    const generateCallApprovalKey = await seamFunction<GenerateCallApprovalKey>('chat/media/domain/tool-call.ts', 'generateCallApprovalKey', criterion)

    assert.deepEqual(
      {
        mode: generateCallMode(entry.input.tool, entry.input.arguments),
        approval: generateCallApprovalKey(entry.input.tool, entry.input.arguments),
      },
      entry.expect,
    )
  })
}
