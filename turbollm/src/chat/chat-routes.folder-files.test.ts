// Files in chat folders through the real chat routes (GitHub #341): which turns are offered read_folder_file, what the
// model reads with it, how big a read may be (sized from the turn's upstream: ADR-376, ADR-420), and that deleting a
// folder takes its files off disk while its chats stay. The engine, local or a linked host, is a fetch double.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Hono } from 'hono'
import { registerChatRoutes } from './chat-routes.js'
import { ConversationStore } from './db.js'
import type { Deps } from '../deps.js'
import { FolderFileBlobs } from './folder-files/folder-file-blobs'
import { FolderFileService } from './folder-files/folder-file-service'
import { resultBudget } from '../sandbox/run-python'
import { chatRegistries } from '../test-support/chat-registries'
import { tmpDir } from '../test-support/tmp'
import { ToolRegistry } from '../tools/tool-registry'

const READ = 'read_folder_file'
const REMOTE = { linkId: 'lnk1', baseUrl: 'https://rig.trycloudflare.com', token: 'tllm-hostsecret', modelKey: 'qwen3-35b' }
const REMOTE_MODEL = `rig/${REMOTE.modelKey}`
const HOST_NATIVE_CTX = 8192

interface EngineRequest {
  tools?: Array<{ function: { name: string; description: string } }>
  messages?: Array<{ role: string; content: unknown }>
}

/** Round 1 calls read_folder_file on `fileName` (when given); later rounds answer in text. Records every request. */
function scriptedEngine(t: TestContext, fileName?: string) {
  const original = globalThis.fetch
  const requests: EngineRequest[] = []
  const sse = (...chunks: unknown[]) => new Response(
    `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`,
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  )
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown; signal?: AbortSignal }) => {
    init?.signal?.throwIfAborted()
    requests.push(JSON.parse(String(init?.body ?? '{}')) as EngineRequest)
    if (requests.length === 1 && fileName) {
      const args = JSON.stringify({ name: fileName })
      return sse(
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: READ, arguments: args } }] } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
      )
    }
    return sse({ choices: [{ index: 0, delta: { content: 'Done reading.' } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  }) as typeof fetch
  t.after(() => { globalThis.fetch = original })
  return {
    requests,
    offered: (i: number) => (requests[i]?.tools ?? []).map((x) => x.function.name),
    toolResultSent: () => requests.flatMap((r) => r.messages ?? []).find((m) => m.role === 'tool')?.content,
  }
}

/** A chat daemon whose local engine has a model of `localCtx` tokens (undefined: it reports none), and one linked
 *  host serving REMOTE_MODEL with a native context of `hostNativeCtx` (default HOST_NATIVE_CTX). */
function routes(t: TestContext, o: { localCtx?: number; hostNativeCtx?: number } = {}) {
  const dir = tmpDir('tllm-chat-folder-files-')
  const store = new ConversationStore(dir)
  const folderFiles = new FolderFileService({ db: store, blobs: new FolderFileBlobs(dir) })
  const cfg = {
    modelDefaults: { maxTokens: 0 },
    gateway: { autoSwap: true },
    daemon: { lanBind: false, autoGenerateTitles: false, experimental: { memory: false }, autoMemoryEnabled: false },
    tools: { toolPolicies: { [READ]: 'allow' }, autoAllowAll: false, chatApprovalWaitMinutes: 0 },
    apiKeys: [],
  }
  const d = {
    ...chatRegistries(),
    db: store,
    folderFiles,
    store: { snapshot: () => cfg, read: () => cfg, update: (fn: (c: never) => void) => fn(cfg as never), dir: () => dir },
    scanner: { list: () => ({ models: [], scanning: false, lastScanAt: '' }), get: () => undefined },
    registry: { active: () => ({ kind: 'llama.cpp', id: 'e1', capabilities: {} }) },
    remoteCatalog: {
      modelOn: (linkId: string, key: string) => (linkId === REMOTE.linkId && key === REMOTE.modelKey
        ? { key, name: 'Qwen3 35B', quant: 'Q4_K_M', nativeCtx: o.hostNativeCtx ?? HOST_NATIVE_CTX, vision: false, loaded: true }
        : undefined),
    },
    modelRouter: {
      route: async () => ({ target: 'http://engine.invalid' }),
      resolveRemoteTarget: (id: string) => (id === REMOTE_MODEL ? { target: REMOTE.baseUrl, remote: REMOTE } : undefined),
    },
    manager: {
      status: () => ({ state: 'running', model: { key: 'gemma-27b', name: 'Gemma 27B', ctx: o.localCtx } }),
      sessionStats: () => ({ activeRequests: 0 }),
      target: () => 'http://engine.invalid',
      currentOpts: () => null,
      generationStart: () => {},
      generationEnd: () => {},
      setLiveGen: () => {},
      recordCompletion: () => {},
    },
    tools: new ToolRegistry({ toolPolicies: {} } as never),
  } as unknown as Deps
  const app = new Hono()
  registerChatRoutes(app, d)
  t.after(() => { store.close() })
  return { app, store, folderFiles, dir }
}

type Harness = ReturnType<typeof routes>

async function folderWithFile(h: Harness, name: string, text: string) {
  const folder = h.store.createFolder('Research')
  const uploaded = await h.folderFiles.upload(folder.id, [{ name, bytes: Buffer.from(text) }])
  assert.equal(uploaded?.stored.length, 1, 'the file was stored')
  return folder
}

const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

async function waitFor<T>(read: () => T | undefined, what: string): Promise<T> {
  for (let i = 0; i < 20_000; i++) {
    const v = read()
    if (v !== undefined) return v
    await new Promise((r) => setImmediate(r))
  }
  throw new Error(`timed out waiting for ${what}`)
}

const reply = (store: ConversationStore, convId: string) => store.getMessages(convId).filter((m) => m.role === 'assistant').at(-1)

/** Sends one message and waits for the reply to finish. */
async function chatTurn(h: Harness, convId: string, model?: string): Promise<void> {
  const sent = h.app.request(`/api/v1/conversations/${convId}/messages`, json({ content: 'what is in my notes?', ...(model ? { model } : {}) }))
  void Promise.resolve(sent).then((r) => r.body?.cancel())
  await waitFor(() => (reply(h.store, convId)?.content === 'Done reading.' ? true : undefined), 'the reply')
}

/** The text the tool handed back, without the header line that says which lines it holds. */
function readBody(result: unknown): string {
  return String(result).split('\n\n').slice(1).join('\n\n')
}

/** 50,000 characters: 500 lines of 99 characters each. */
const LONG_FILE = Array.from({ length: 500 }, (_, i) => `${String(i).padStart(4, '0')} ${'x'.repeat(94)}`).join('\n')

test('folder files: a chat in a folder with a file is offered read_folder_file, and its description names the file', async (t) => {
  const engine = scriptedEngine(t)
  const h = routes(t, { localCtx: 8192 })
  const folder = await folderWithFile(h, 'notes.md', '# Notes\n')
  const conv = h.store.createConversation({ folderId: folder.id })
  await chatTurn(h, conv.id)
  const offered = engine.requests[0].tools?.find((x) => x.function.name === READ)
  assert.ok(offered, 'offered to the model')
  assert.match(offered.function.description, /notes\.md/)
})

test('folder files: not offered to a chat in a folder with no files, in no folder, or whose agent lists no tools', async (t) => {
  const h = routes(t, { localCtx: 8192 })
  const withFile = await folderWithFile(h, 'notes.md', '# Notes\n')
  const chats = {
    'empty folder': h.store.createConversation({ folderId: h.store.createFolder('Empty').id }),
    'no folder': h.store.createConversation(),
    'allowedTools []': h.store.createConversation({ folderId: withFile.id, allowedTools: [] }),
  }
  for (const [why, conv] of Object.entries(chats)) {
    const engine = scriptedEngine(t)
    await chatTurn(h, conv.id)
    assert.equal(engine.offered(0).includes(READ), false, why)
  }
})

test('folder files: the model calling read_folder_file with policy allow gets the file text as the tool result', async (t) => {
  const engine = scriptedEngine(t, 'notes.md')
  const h = routes(t, { localCtx: 8192 })
  const folder = await folderWithFile(h, 'notes.md', 'alpha\nbeta\n')
  const conv = h.store.createConversation({ folderId: folder.id })
  await chatTurn(h, conv.id)
  assert.equal(readBody(engine.toolResultSent()), 'alpha\nbeta')
  assert.equal(readBody(reply(h.store, conv.id)!.toolCalls[0].result), 'alpha\nbeta')
})

test('folder files: a Turbo Link turn sizes a read from the host model\'s context, not the local engine\'s', async (t) => {
  const engine = scriptedEngine(t, 'long.txt')
  const h = routes(t, { localCtx: 131_072 })
  const folder = await folderWithFile(h, 'long.txt', LONG_FILE)
  const conv = h.store.createConversation({ folderId: folder.id })
  await chatTurn(h, conv.id, REMOTE_MODEL)
  const body = readBody(engine.toolResultSent())
  assert.equal(resultBudget(HOST_NATIVE_CTX), 4_096)
  assert.ok(body.length <= 4_096 && body.length > 4_096 - 100, `sized to the host's 8192 tokens, got ${body.length} chars`)
})

test('folder files: a Turbo Link turn never sizes a read past an 8,192-token load, whatever the host model\'s native context', async (t) => {
  const engine = scriptedEngine(t, 'long.txt')
  const h = routes(t, { localCtx: 131_072, hostNativeCtx: 262_144 })
  const folder = await folderWithFile(h, 'long.txt', LONG_FILE)
  const conv = h.store.createConversation({ folderId: folder.id })
  await chatTurn(h, conv.id, REMOTE_MODEL)
  const body = readBody(engine.toolResultSent())
  assert.ok(body.length <= 4_096 && body.length > 4_096 - 100, `capped as an 8192-token load, got ${body.length} chars`)
})

test('folder files: a local turn sizes a read from the local model\'s context, and 20,000 when it reports none', async (t) => {
  for (const [localCtx, budget] of [[8192, 4_096], [undefined, 20_000]] as const) {
    const engine = scriptedEngine(t, 'long.txt')
    const h = routes(t, { localCtx })
    const folder = await folderWithFile(h, 'long.txt', LONG_FILE)
    const conv = h.store.createConversation({ folderId: folder.id })
    await chatTurn(h, conv.id)
    const body = readBody(engine.toolResultSent())
    assert.equal(resultBudget(localCtx), budget)
    assert.ok(body.length <= budget && body.length > budget - 100, `ctx ${localCtx}: expected about ${budget}, got ${body.length}`)
  }
})

test('folder files: deleting a folder keeps its chats, drops its file rows and takes the files off disk', async (t) => {
  const h = routes(t)
  const folder = await folderWithFile(h, 'notes.md', '# Notes\n')
  const [file] = h.store.listFolderFiles(folder.id)
  const blob = join(h.dir, 'folder-files', `${file.id}.${file.ext}`)
  assert.ok(existsSync(blob), 'the blob is on disk before the delete')
  const conv = h.store.createConversation({ folderId: folder.id })

  const res = await h.app.request(`/api/v1/folders/${folder.id}`, { method: 'DELETE' })

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })
  assert.equal(h.store.getConversation(conv.id)?.folderId, null, 'the chat stays, in no folder')
  assert.deepEqual(h.store.listFolderFiles(folder.id), [])
  await waitFor(() => (existsSync(blob) ? undefined : true), 'the blob to go')
})

test('folder files: deleting a folder that does not exist answers 404', async (t) => {
  const h = routes(t)
  const res = await h.app.request('/api/v1/folders/no-such-folder', { method: 'DELETE' })
  assert.equal(res.status, 404)
})
