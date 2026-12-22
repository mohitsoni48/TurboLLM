// contract:mgch-tool-offer (MGCH-C-001.1, .4, .5, .6) on a real daemon: the tool definitions the chat model receives
// with each availability configuration, a per-chat allowed tools list, and remote credentials with and without
// media:generate; plus the `size` mapping of MGCH-C-101 (SF-23: `<w>x<h>` and the workflow preset names).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WorkflowCapabilities } from '../../../contract/media-workflows'
import { ChatMediaRig, REMOTE_CHAT_GRANT, REMOTE_MEDIA_GRANT } from './test-support/chat-media-rig'
import type { OfferedTool } from './test-support/model-script'
import { FEATURE_DEADLINE_MS, GENERATE_IMAGE, GENERATE_VIDEO, IMAGE_TOOL_FIELDS, jobRecord, partJob, sendToolTurn } from './test-support/tool-flow'

/** A tool every chat of the test daemon is offered besides the generate tools (web_search, the checks' example, is
 *  offered only with a search provider set up, which the test daemon has not). */
const OTHER_TOOL = 'fetch_url'

/** Sends "hello" to `convId` and returns the tools the model's request listed. */
async function toolsOfferedOn(rig: ChatMediaRig, convId: string, sender: Parameters<ChatMediaRig['send']>[2] = {}): Promise<OfferedTool[]> {
  const before = rig.script.requests.length
  const turn = await rig.send(convId, { content: 'hello', output: 'auto' }, sender).finished()
  assert.equal(turn.json, null, `${rig.opts.criterion}: the send was refused: ${turn.status} ${JSON.stringify(turn.json)}`)
  await rig.script.waitForRequests(before + 1)
  return rig.script.requests[before].tools
}

function assertGenerateTool(tools: OfferedTool[], name: string, fields: readonly string[], criterion: string): void {
  const tool = tools.find((t) => t.name === name)
  assert.ok(tool, `${criterion}: ${name} is not among the offered tools [${tools.map((t) => t.name).join(', ')}]`)
  assert.deepEqual(tool.parameters.required, ['prompt'], `${criterion}: ${name} requires exactly prompt`)
  assert.deepEqual(Object.keys(tool.parameters.properties ?? {}).sort(), [...fields].sort(), `${criterion}: ${name} fields`)
}

function assertBothOffered(tools: OfferedTool[], criterion: string): void {
  assertGenerateTool(tools, GENERATE_IMAGE, IMAGE_TOOL_FIELDS, criterion)
  assertGenerateTool(tools, GENERATE_VIDEO, [...IMAGE_TOOL_FIELDS, 'length_s'], criterion)
}

test('MGCH-C-001.1 a chat that allows tools offers generate_image and generate_video, prompt required, length_s on video only (backend ready)', async (t) => {
  const criterion = 'MGCH-C-001.1'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const chat = await rig.conversation()
  const tools = await toolsOfferedOn(rig, chat)
  assertBothOffered(tools, criterion)
})

test('MGCH-C-001.6 the generate tools are still offered with the backend not_configured, stopped_startable and unreachable', async (t) => {
  const criterion = 'MGCH-C-001.6'
  const unconfigured = await ChatMediaRig.boot(t, { criterion, backend: 'comfyui', comfyUrl: '' })
  const availability = await unconfigured.client.availability()
  assert.equal(availability.body.state, 'not_configured', `${criterion}: precondition, no ComfyUI address reads not_configured`)
  assertBothOffered(await toolsOfferedOn(unconfigured, await unconfigured.conversation()), `${criterion} not_configured`)

  const rig = await ChatMediaRig.boot(t, { criterion })
  const chat = await rig.conversation()
  for (const state of ['stopped_startable', 'unreachable']) {
    rig.backend.availabilityState = { state }
    assertBothOffered(await toolsOfferedOn(rig, chat), `${criterion} ${state}`)
  }
})

test('MGCH-C-001.4 a per-chat allowed tools list naming generate_video and one other tool offers generate_video and not generate_image', async (t) => {
  const criterion = 'MGCH-C-001.4'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const created = await rig.conversation({ allowedTools: [GENERATE_VIDEO, OTHER_TOOL] })
  const onCreate = (await toolsOfferedOn(rig, created)).map((tool) => tool.name)
  assert.ok(onCreate.includes(GENERATE_VIDEO), `${criterion}: generate_video offered with the list set at create [${onCreate.join(', ')}]`)
  assert.ok(!onCreate.includes(GENERATE_IMAGE), `${criterion}: generate_image is left out with the list set at create`)

  const patched = await rig.conversation()
  const patch = await rig.patchConversation(patched, { allowedTools: [GENERATE_VIDEO, OTHER_TOOL] })
  assert.equal(patch.status, 200, `${criterion}: PATCH allowedTools answered ${patch.status} ${JSON.stringify(patch.body)}`)
  const onPatch = (await toolsOfferedOn(rig, patched)).map((tool) => tool.name)
  assert.ok(onPatch.includes(GENERATE_VIDEO), `${criterion}: generate_video offered with the list set by PATCH [${onPatch.join(', ')}]`)
  assert.ok(!onPatch.includes(GENERATE_IMAGE), `${criterion}: generate_image is left out with the list set by PATCH`)
})

test('MGCH-C-001.5 a remote credential without media:generate is offered neither generate tool while other tools stay; one with it gets both', async (t) => {
  const criterion = 'MGCH-C-001.5'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const chat = await rig.conversation()
  const without = (await toolsOfferedOn(rig, chat, { caller: rig.remote(REMOTE_CHAT_GRANT) })).map((tool) => tool.name)
  assert.ok(without.includes(OTHER_TOOL), `${criterion}: the chat's other tools are still offered without media:generate [${without.join(', ')}]`)
  assert.ok(!without.includes(GENERATE_IMAGE) && !without.includes(GENERATE_VIDEO), `${criterion}: no generate tool without media:generate [${without.join(', ')}]`)

  const withGrant = await toolsOfferedOn(rig, chat, { caller: rig.remote(REMOTE_MEDIA_GRANT) })
  assert.ok(withGrant.some((tool) => tool.name === OTHER_TOOL), `${criterion}: other tools offered with media:generate`)
  assertBothOffered(withGrant, `${criterion} with media:generate`)
})

test('MGCH-C-001.1 (MGCH-C-101 size, SF-23) a generate_image size "1024x768" requests width 1024 and height 768', async (t) => {
  const criterion = 'MGCH-C-001.1 size'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const chat = await rig.conversation()
  const turn = sendToolTurn(rig, chat, 'a wide fox', { call: GENERATE_IMAGE, args: { prompt: 'fox', size: '1024x768' }, id: 'call_size_wh' })
  const jobId = await partJob(turn, criterion)
  const record = await jobRecord(rig, jobId)
  assert.equal(record.requested.width, 1024, `${criterion}: requested width`)
  assert.equal(record.requested.height, 768, `${criterion}: requested height`)
  await turn.finished()
})

test('MGCH-C-001.1 (MGCH-C-101 size, SF-23) a generate_image size "landscape" requests the landscape preset of the active workflow', async (t) => {
  const criterion = 'MGCH-C-001.1 size preset'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const capabilities = await rig.json<WorkflowCapabilities>('GET', '/api/v1/media-generation/workflows/capabilities')
  assert.equal(capabilities.status, 200, `${criterion}: the workflows capabilities read (MGWF-C-060, SF-20) answered ${capabilities.status}`)
  const mode = capabilities.body.modes.text_to_image
  const workflow = mode.workflows.find((w) => w.id === mode.active)
  const presets = workflow?.presets ?? []
  const landscape = presets.find((p) => p.name === 'landscape')
  const fallback = presets.find((p) => p.default)
  assert.ok(landscape && fallback, `${criterion}: the active text_to_image workflow lists a landscape and a default preset: ${JSON.stringify(workflow)}`)
  assert.notDeepEqual(
    { width: landscape.width, height: landscape.height },
    { width: fallback.width, height: fallback.height },
    `${criterion}: precondition, the landscape preset differs from the default size, so a dropped size cannot pass`,
  )

  const chat = await rig.conversation()
  const turn = sendToolTurn(rig, chat, 'a landscape fox', { call: GENERATE_IMAGE, args: { prompt: 'fox', size: 'landscape' }, id: 'call_size_preset' })
  const jobId = await partJob(turn, criterion)
  const record = await jobRecord(rig, jobId)
  assert.deepEqual({ width: record.requested.width, height: record.requested.height }, { width: landscape.width, height: landscape.height }, `${criterion}: requested size is the landscape preset`)
  await turn.finished(FEATURE_DEADLINE_MS)
})
