// The chat API driven the way the web composer drives it (real-app check of 49eab8c1): a new chat created with the
// body ChatScreen's first send builds for the Default agent (buildAgentConfig), a plain send with the body sendMessage
// posts, and a typed `/image ` with the body useComposerCommands.sendTyped posts. The other daemon checks of these
// criteria create a bare chat and send `output: 'auto'` or a bare `/image ` text, which the web UI never does.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildAgentConfig } from '../../../../web/src/lib/agent-conversation'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { jobRecord, sendForced, storedMessage } from './test-support/forced-send'
import { GENERATE_IMAGE, GENERATE_VIDEO } from './test-support/tool-flow'

const NO_PERSONALIZATION = { assistantName: '', userName: '', customInstructions: '' }

/** The fields ChatScreen's first send creates a Default agent chat with (`mut.create`), nothing typed in Thread settings. */
function webDefaultChatFields(modelKey: string): Record<string, unknown> {
  const agent = buildAgentConfig('default', undefined, NO_PERSONALIZATION)
  return {
    modelKey,
    systemPrompt: agent.systemPrompt,
    toolPolicy: agent.toolPolicy,
    chatAgentId: 'default',
    skillIds: [],
    allowedTools: agent.allowedTools,
    preserveThinking: true,
  }
}

describe('the chat API as the web composer drives it', () => {
  it('MGCH-C-001.1 (web composer path) a plain send in a new Default agent chat offers generate_image and generate_video', async (t) => {
    const criterion = 'MGCH-C-001.1 (web composer path)'
    const rig = await ChatMediaRig.boot(t, { criterion })
    const chat = await rig.conversation(webDefaultChatFields(rig.engine.models.M.key))

    const turn = await rig.send(chat, { content: 'Please draw a picture of a red fox sitting in fresh snow at sunrise.' }).finished()
    assert.equal(turn.json, null, `${criterion}: the send was refused: ${turn.status} ${JSON.stringify(turn.json)}`)
    await rig.script.waitForRequests(1)

    const offered = rig.script.offered(0)
    assert.ok(offered.includes(GENERATE_IMAGE), `${criterion}: generate_image is offered on the first request [${offered.join(', ')}]`)
    assert.ok(offered.includes(GENERATE_VIDEO), `${criterion}: generate_video is offered on the first request [${offered.join(', ')}]`)
  })

  it('MGCH-C-010.1 (web composer body) /image a red fox sent with output image submits a job with prompt "a red fox"', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-010.1 (web composer body)' })
    const chat = await rig.conversation(webDefaultChatFields(rig.engine.models.M.key))

    const forced = await sendForced(rig, chat, { content: '/image a red fox', output: 'image', requestKey: 'composer-key-1' })
    await rig.ended(forced.jobId)

    const record = await jobRecord(rig, forced.jobId)
    assert.deepEqual({ mode: record.mode, prompt: record.requested.prompt }, { mode: 'text_to_image', prompt: 'a red fox' }, 'the job prompt carries no /image command')
    assert.equal((await storedMessage(rig, chat, forced.userMessageId)).content, '/image a red fox', 'the user message reads as typed (MGCH-C-010.3)')
    assert.equal(rig.backend.accepted.length, 1, 'exactly one job reached the backend')
    assert.equal(rig.script.requests.length, 0, 'the model received no request for a forced send')
  })
})
