// QA probe (not a project test) for MGEN-C-031.1/.6/.7 and MGEN-C-033.1 on paths other than a plain text turn. Each
// request is sent while the chat model is out (a queue swap, or a gate-only hold), checked to be still open (or
// accepted) at a point a refusal would already have arrived, then the hold ends and the request's end is recorded.
// Lines starting "PROBE" are the evidence.
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { hashKey } from '../../../../../turbollm/src/auth'
import type { Config } from '../../../../../turbollm/src/config/config'
import { tmpDir } from '../../../../../turbollm/src/test-support/tmp'
import type { HeldChatTurn, Tracked } from '../../../../../turbollm/src/media/test/test-support/gpu-requests'
import { eventually, GpuRig, type GpuRigOptions } from '../../../../../turbollm/src/media/test/test-support/gpu-rig'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
function wav(samples: number): Buffer {
  const b = Buffer.alloc(44 + samples * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24)
  b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples * 2, 40)
  return b
}
const CLIP = `data:audio/wav;base64,${wav(1600).toString('base64')}`
const EXT_KEY = 'tllm-qaprobeextkeyqaprobeextkeyqaprobe0001'
const EXT_STORE = fileURLToPath(new URL('../../../../../turbollm/src/media/test/test-support/ext-chat-store.ts', import.meta.url))

async function swapped(t: TestContext, opts: Partial<GpuRigOptions> = {}, prepare?: (rig: GpuRig) => Promise<void>) {
  const rig = await GpuRig.boot(t, { criterion: 'QA-probe', ...opts })
  rig.engine.control({ hearsAudio: true })
  await rig.loadModel(rig.models.M)
  await eventually(() => rig.daemon.deps.manager.status().model?.audio === true, 'M hears audio')
  if (prepare) await prepare(rig)
  const job = await rig.submit('swap', { holdBeforeStep: 0 })
  await rig.stage(job, 'rendering')
  await rig.waitUnloaded()
  return { rig, release: async (expectLoad = true) => { rig.backend.release(job); await rig.ended(job); if (expectLoad) await rig.waitLoaded(rig.models.M) } }
}

/** "held" when still open after two later round trips, otherwise what it answered. */
async function heldState(rig: GpuRig, req: Tracked<unknown>): Promise<string> {
  await rig.daemon.client.modelWait(); await rig.daemon.client.modelWait()
  return req.settled ? `answered ${req.describe()}` : 'held'
}
async function chatHeld(turn: HeldChatTurn): Promise<string> {
  const head = await Promise.race([turn.opened, new Promise<null>((r) => setTimeout(() => r(null), 3000))])
  if (!head) return 'no response head in 3 s'
  return head.stream && !turn.settled ? `held (status ${head.status}, open event stream)` : `answered ${turn.describe()}`
}
async function chatEnd(turn: HeldChatTurn): Promise<string> {
  const r = await turn.result
  if (!r.ok) return `client error ${String(r.error)}`
  const v = r.value
  return JSON.stringify({ status: v.status, refusal: v.refusal, error: v.error, reply: v.reply })
}
async function resEnd(req: Tracked<Response>): Promise<{ status: number; body: string }> {
  const r = await req.result
  if (!r.ok) return { status: 0, body: String(r.error) }
  return { status: r.value.status, body: (await r.value.text()).slice(0, 300) }
}

test('probe swap: voice clip send', async (t) => {
  const { rig, release } = await swapped(t)
  const turn = rig.chatStream({ content: '', audio: [CLIP] })
  const during = await chatHeld(turn)
  await release()
  const end = await chatEnd(turn)
  console.log('PROBE swap voice clip send: during=', during, 'end=', end)
  assert.match(during, /^held/); assert.ok(end.includes('"reply":"') && !end.includes('"error":{'), end)
})

test('probe swap: spoken reply send, compared with the same send while loaded', async (t) => {
  let loaded = ''
  const { rig, release } = await swapped(t, {}, async (r) => { const c = r.chatStream({ content: 'say hello', replyAudio: true }); loaded = await chatEnd(c) })
  const turn = rig.chatStream({ content: 'say hello', replyAudio: true })
  const during = await chatHeld(turn)
  await release()
  const end = await chatEnd(turn)
  console.log('PROBE swap spoken reply: loaded-control=', loaded, 'during=', during, 'end=', end)
  assert.match(during, /^held/); assert.ok(!end.includes('model_not_loaded'), end)
})

test('probe swap: image send, answered after the reload', async (t) => {
  const { rig, release } = await swapped(t)
  const turn = rig.chatStream({ content: 'what is this', images: [PNG] })
  const during = await chatHeld(turn)
  await release()
  const end = await chatEnd(turn)
  console.log('PROBE swap image send: during=', during, 'end=', end)
  assert.match(during, /^held/); assert.ok(end.includes('"reply":"') && !end.includes('"error":{'), end)
})

test('probe swap: compact', async (t) => {
  const { rig, release } = await swapped(t)
  const db = rig.daemon.deps.db
  const id = db.createConversation({ title: 'long' }).id
  for (let i = 0; i < 8; i++) db.addMessage(id, i % 2 ? 'assistant' : 'user', `${i} ${'Lorem ipsum dolor sit amet. '.repeat(120)}`)
  const req = rig.request(`/api/v1/conversations/${id}/compact`, { body: {} })
  const during = await heldState(rig, req)
  await release()
  const end = await resEnd(req)
  console.log('PROBE swap compact: during=', during, 'end=', JSON.stringify(end))
  assert.equal(during, 'held'); assert.equal(end.status, 200, end.body)
})

test('probe swap: Code session turn', async (t) => {
  let sid = ''; let cid = ''
  const { rig, release } = await swapped(t, {}, async (r) => {
    cid = r.daemon.deps.db.createConversation({ kind: 'code', modelKey: r.models.M.key }).id
    sid = r.daemon.deps.db.createAgentRun({ convId: cid, title: 'probe', allowedTools: [], repoRoot: tmpDir('qa-probe-code-') }).id
  })
  const req = rig.request(`/api/v1/code/sessions/${sid}/messages`, { body: { content: 'hello' } })
  const during = await heldState(rig, req)
  await release()
  const end = await resEnd(req)
  await eventually(() => (rig.daemon.deps.db.getConversation(cid, true)?.messages ?? []).some((m) => m.role === 'assistant' && String(m.content).length > 0), 'Code reply', 15_000).catch(() => undefined)
  const replies = (rig.daemon.deps.db.getConversation(cid, true)?.messages ?? []).filter((m) => m.role === 'assistant').map((m) => String(m.content).slice(0, 60))
  console.log('PROBE swap Code turn: during=', during, 'end=', JSON.stringify(end), 'assistant rows=', JSON.stringify(replies))
  assert.ok(during === 'held' || during.includes('"status":202'), during); assert.equal(end.status, 202, end.body); assert.ok(replies.some((r) => r.length > 0))
})

test('probe swap: External Chat API generate', async (t) => {
  const auth = { authorization: `Bearer ${EXT_KEY}` }
  const configure = (c: Config) => {
    c.api = { ...c.api, ext: { ...c.api?.ext, enabled: true } }
    c.apiKeys.push({ id: 'qa', name: 'qa', hash: hashKey(EXT_KEY), prefix: EXT_KEY.slice(0, 12), createdAt: '', lastUsedAt: null, tenant: 'qa-probe', scopes: ['chats:read', 'chats:write', 'runs:write'] })
    c.chatStore = { kind: 'module', specifier: EXT_STORE, options: { dir: tmpDir('qa-probe-ext-') } }
  }
  const { rig, release } = await swapped(t, { configure })
  const created = await resEnd(rig.request('/api/ext/v1/chats', { body: { owner: 'u1' }, headers: auth }))
  const chatId = JSON.parse(created.body).id as string
  const req = rig.request(`/api/ext/v1/chats/${chatId}/messages/generate`, { body: { content: 'hello', owner: 'u1' }, headers: auth })
  const during = await heldState(rig, req)
  await release()
  const end = await resEnd(req)
  let status = ''
  if (end.status === 202) {
    const runId = JSON.parse(end.body).id as string
    for (let i = 0; i < 300; i++) {
      status = String(JSON.parse((await resEnd(rig.request(`/api/ext/v1/runs/${runId}?owner=u1`, { method: 'GET', headers: auth }))).body).status)
      if (status !== 'queued' && status !== 'streaming') break
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  console.log('PROBE swap External Chat API generate: during=', during, 'end=', JSON.stringify(end), 'run=', status)
  assert.equal(during, 'held'); assert.equal(end.status, 202, end.body); assert.equal(status, 'complete')
})

test('probe reload failure: held image send and held compact end with reload_failed', async (t) => {
  const { rig, release } = await swapped(t)
  const db = rig.daemon.deps.db
  const turn = rig.chatStream({ content: 'what is this', images: [PNG] })
  const conv = turn
  const id = db.createConversation({ title: 'long' }).id
  for (let i = 0; i < 8; i++) db.addMessage(id, i % 2 ? 'assistant' : 'user', `${i} ${'Lorem ipsum dolor sit amet. '.repeat(120)}`)
  const compact = rig.request(`/api/v1/conversations/${id}/compact`, { body: {} })
  const during = [await chatHeld(conv), await heldState(rig, compact)]
  rig.engine.control({ failModels: ['model-m'] })
  await release(false)
  const end = [await chatEnd(turn), JSON.stringify(await resEnd(compact))]
  console.log('PROBE reload failure: during=', JSON.stringify(during), 'end image send=', end[0], 'end compact=', end[1])
  assert.ok(end[0].includes('reload_failed'), end[0]); assert.ok(end[1].includes('reload_failed'), end[1])
})
