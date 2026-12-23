// The stores' starting states the corpus cases and flows need, built through the daemon's own routes where a route
// makes them (a chat, a turn, a Regenerate, a Code session, an External Chat API chat), and through the store where
// only another process makes them (a Code conversation's pending approval, a routine run's conversation). Also the
// store probe of checks.md: a chat's messages and variant groups read straight from the store, and the attachment
// folder's file list.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { waitForToolApproval } from '../../../tools/approval-gate'
import { pcm16ToWav } from '../../../engines/audio-reply/wav'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import { HOST, type Caller, type RtmdDaemon } from './rtmd-daemon'

export { MCP_AGENT_ID, PLAIN_AGENT_ID } from './rtmd-daemon'
import type { Step } from './scripted-engine'
import type { ScriptedCodeRunner } from './scripted-code-runner'
import { SseReader } from './sse'

export const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
/** A tenth of a second of 16 kHz mono silence: a voice clip the send route accepts. */
export const VOICE_CLIP = `data:audio/wav;base64,${pcm16ToWav(Buffer.alloc(1_600 * 2, 3), 16_000).toString('base64')}`

export interface TurnIds {
  convId: string
  userId: string
  replyId: string
}

/** A chat's messages as the store holds them, for comparing before and after a request. */
export interface StoreView {
  messages: { id: string; role: string; content: string; variantGroup: string | null; isActive: boolean }[]
  variantGroups: Record<string, { id: string; isActive: boolean; content: string }[]>
}

/** The send route's body cap on the base commit: eight voice clips of 44 MiB and 64 MiB besides (RTMD_SEND_BODY_CAP). */
export const SEND_BODY_CAP = 8 * 44 * 1024 * 1024 + 64 * 1024 * 1024
const LONG_TEXT = 'A long message that fills the context. '.repeat(250)

export class Fixtures {
  readonly sendCap = SEND_BODY_CAP
  private readonly pending: (() => Promise<void>)[] = []

  constructor(readonly rtmd: RtmdDaemon) {}

  /** Runs `step` at the next settleLater: what lets a held turn or compaction finish after the case's answer. */
  later(step: () => Promise<void>): void {
    this.pending.push(step)
  }

  async settleLater(): Promise<void> {
    for (const step of this.pending.splice(0)) await step()
  }

  /** Date reads the fixed clock and the process the fixed zone until the next settleLater: what keeps an answer that
   *  names a day (the Code heatmap ending today, an export's dated file name) the same on every day it replays. */
  fixedDayUntilSettled(): void {
    const resetClock = this.rtmd.fixedClock()
    const resetZone = this.rtmd.fixedZone()
    this.later(async () => {
      resetClock()
      resetZone()
    })
  }

  /** One send with these body fields, read to its end. */
  async sendWith(convId: string, body: Record<string, unknown>): Promise<void> {
    const res = await this.rtmd.call(HOST, `/api/v1/conversations/${convId}/messages`, { method: 'POST', body })
    assert.equal(res.status, 200, `the send to ${convId} answered ${res.status}`)
    await new SseReader(res).rest()
  }

  /** A chat long enough to compact: six messages of some 9,700 characters each (store fixture). */
  async longChat(): Promise<string> {
    const id = await this.conversation({ title: 'Long chat' })
    for (let i = 0; i < 6; i++) this.rtmd.db.addMessage(id, i % 2 === 0 ? 'user' : 'assistant', `${i}: ${LONG_TEXT}`)
    return id
  }

  /** Starts `POST /compact` on `convId` with its summary call paused at `pause`; the returned step lets it end. */
  async pausedCompaction(convId: string, pause: string): Promise<() => Promise<void>> {
    this.rtmd.engine.next('other', { steps: [{ pause }, { text: 'A summary.' }] })
    const answer = this.rtmd.call(HOST, `/api/v1/conversations/${convId}/compact`, { method: 'POST', body: {} })
    await this.rtmd.engine.reached(pause)
    return async () => {
      this.rtmd.engine.release(pause)
      await (await answer).text()
    }
  }

  /** `POST /api/v1/conversations` as the host; the new chat's ID. */
  async conversation(fields: Record<string, unknown> = {}): Promise<string> {
    const created = await this.rtmd.json<{ id: string }>(HOST, '/api/v1/conversations', { method: 'POST', body: { title: 'rtmd chat', ...fields } })
    assert.equal(created.status, 201, `creating a chat answered ${created.status} ${JSON.stringify(created.body)}`)
    return created.body.id
  }

  /** Chats titled `titles`, made a second apart on the fixed clock so a list orders them one way. */
  async conversationsInOrder(titles: string[]): Promise<string[]> {
    const reset = this.rtmd.fixedClock()
    try {
      const ids: string[] = []
      for (const title of titles) {
        ids.push(await this.conversation({ title }))
        this.rtmd.advanceClock(1_000)
      }
      return ids
    } finally {
      reset()
    }
  }

  /** One send to `convId` read to its end; the question's and reply's IDs from its `meta`. */
  async turn(convId: string, content = 'Hello there', caller: Caller = HOST): Promise<TurnIds> {
    const res = await this.rtmd.call(caller, `/api/v1/conversations/${convId}/messages`, { method: 'POST', body: { content } })
    assert.equal(res.status, 200, `the send to ${convId} answered ${res.status}`)
    const frames = await new SseReader(res).rest()
    const meta = frames.find((frame) => 'event' in frame && frame.event === 'meta')
    assert.ok(meta && 'data' in meta, `the send streamed no meta frame: ${JSON.stringify(frames)}`)
    const data = meta.data as { userMessageId: string; assistantMessageId: string }
    return { convId, userId: data.userMessageId, replyId: data.assistantMessageId }
  }

  /** A new chat holding one question and its reply. */
  async chatWithTurn(content = 'Hello there'): Promise<TurnIds> {
    return this.turn(await this.conversation(), content)
  }

  /** A Regenerate of the chat's last reply read to its end; the new reply's ID. */
  async regenerate(convId: string): Promise<string> {
    const res = await this.rtmd.call(HOST, `/api/v1/conversations/${convId}/continue`, { method: 'POST', body: { regenerate: true } })
    assert.equal(res.status, 200, `the Regenerate of ${convId} answered ${res.status}`)
    const frames = await new SseReader(res).rest()
    const meta = frames.find((frame) => 'event' in frame && frame.event === 'meta')
    return (meta as { data: { assistantMessageId: string } }).data.assistantMessageId
  }

  /** A chat ending on a question and its reply, the reply in a variant group of two (a Regenerate made earlier). */
  async chatWithVariants(): Promise<TurnIds & { firstReplyId: string }> {
    const turn = await this.chatWithTurn()
    const replyId = await this.regenerate(turn.convId)
    return { ...turn, firstReplyId: turn.replyId, replyId }
  }

  /** A chat whose earlier question has an inactive version (an edit made earlier), ending on a question and reply. */
  async chatWithInactiveQuestion(): Promise<TurnIds & { inactiveQuestionId: string }> {
    const first = await this.chatWithTurn('First question')
    const edited = await this.rtmd.json(HOST, `/api/v1/conversations/${first.convId}/messages/${first.userId}`, { method: 'PUT', body: { content: 'First question, edited' } })
    assert.equal(edited.status, 200, `editing the question answered ${edited.status}`)
    const second = await this.turn(first.convId, 'Second question')
    return { ...second, inactiveQuestionId: first.userId }
  }

  /** Starts a send whose reply pauses at `pause` after its first text; the stream is read up to the pause. */
  async pausedTurn(convId: string, pause = 'paused-turn', caller: Caller = HOST): Promise<{ reader: SseReader; ids: TurnIds; release(): Promise<void> }> {
    this.rtmd.engine.next('turn', { steps: pausedSteps(pause) })
    const res = await this.rtmd.call(caller, `/api/v1/conversations/${convId}/messages`, { method: 'POST', body: { content: 'A question the engine pauses on' } })
    assert.equal(res.status, 200, `the paused send answered ${res.status}`)
    const reader = new SseReader(res)
    const [meta] = await reader.take(1)
    await this.rtmd.engine.reached(pause)
    const data = (meta as { data: { userMessageId: string; assistantMessageId: string } }).data
    return {
      reader,
      ids: { convId, userId: data.userMessageId, replyId: data.assistantMessageId },
      release: async () => {
        this.rtmd.engine.release(pause)
        await reader.rest()
      },
    }
  }

  /** A folder named `name`; its ID. */
  async folder(name = 'rtmd folder'): Promise<string> {
    const created = await this.rtmd.json<{ id: string }>(HOST, '/api/v1/folders', { method: 'POST', body: { name } })
    assert.equal(created.status, 201)
    return created.body.id
  }

  /** A stored memory fact; its ID. */
  memoryFact(text = 'The user works as a nurse.'): string {
    return this.rtmd.db.addMemoryFact({ factText: text }).id
  }

  /** A Code session's conversation, as the Code create route stores one (store fixture). */
  codeConversation(): string {
    const conv = this.rtmd.db.createConversation({ kind: 'code' })
    this.rtmd.db.addMessage(conv.id, 'user', 'A Code task')
    return conv.id
  }

  /** A chat routine run's conversation on the agent `agentId`, holding its question (store fixture). */
  routineRunConversation(agentId: string): { convId: string; questionId: string } {
    const conv = this.rtmd.db.createConversation({ kind: 'agent', agentId, title: 'Routine run' })
    const question = this.rtmd.db.addMessage(conv.id, 'user', 'The routine question')
    this.rtmd.db.addMessage(conv.id, 'assistant', 'The routine answer')
    return { convId: conv.id, questionId: question.id }
  }

  /** A tool call of `convId` waiting on its approval, as a Code session's ask-mode call registers one. */
  pendingApproval(convId: string, toolName: string, callId = `call_rtmd_${Math.random().toString(36).slice(2, 10)}`): { callId: string; decision: Promise<'allow' | 'deny'>; cancel(): void } {
    const abort = new AbortController()
    const decision = waitForToolApproval(`${convId}:${callId}`, abort.signal, toolName).catch(() => 'deny' as const)
    this.rtmd.atStop(() => abort.abort())
    return { callId, decision, cancel: () => abort.abort() }
  }

  /** A scratch git repository for a Code session: one commit on `main`, with a fixed author and date. */
  repository(): string {
    const dir = tmpDir('tllm-rtmd-repo-')
    const env = { ...process.env, GIT_AUTHOR_DATE: '2026-03-04T05:06:07Z', GIT_COMMITTER_DATE: '2026-03-04T05:06:07Z' }
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=rtmd', '-c', 'user.email=rtmd@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, env, stdio: 'pipe' })
    git('init', '-q', '-b', 'main')
    writeFileAtomicSync(join(dir, 'README.md'), '# rtmd\n')
    git('add', 'README.md')
    git('commit', '-q', '-m', 'Initial commit')
    return dir
  }

  /** The repository of the session last made by codeSession. */
  lastRepository = ''

  /** `POST /api/v1/code/sessions` as the host; the session's and its conversation's IDs. */
  async codeSession(task = 'A Code task', fields: Record<string, unknown> = {}): Promise<{ sessionId: string; convId: string }> {
    this.lastRepository = this.repository()
    const created = await this.rtmd.json<{ sessionId: string; convId: string }>(HOST, '/api/v1/code/sessions', { method: 'POST', body: { repoRoot: this.lastRepository, task, ...fields } })
    assert.equal(created.status, 201, `creating a Code session answered ${created.status} ${JSON.stringify(created.body)}`)
    return created.body
  }

  /** A Code session that has run one turn of the scripted Code runner to its end. */
  async codeSessionWithTurn(runner: ScriptedCodeRunner): Promise<{ sessionId: string; convId: string }> {
    const session = await this.codeSession()
    await this.codeTurn(session.sessionId, runner, {})
    return session
  }

  /** Posts a turn to the session and reads its stream to the end (the turn finished). */
  async codeTurn(sessionId: string, runner: ScriptedCodeRunner, body: Record<string, unknown>): Promise<void> {
    const before = runner.turns
    const posted = await this.rtmd.json(HOST, `/api/v1/code/sessions/${sessionId}/messages`, { method: 'POST', body })
    assert.equal(posted.status, 202, `the Code turn answered ${posted.status} ${JSON.stringify(posted.body)}`)
    await new SseReader(await this.rtmd.call(HOST, `/api/v1/code/sessions/${sessionId}/stream`)).rest()
    assert.equal(runner.turns, before + 1)
  }

  /** Starts a turn of the session that the scripted Code runner pauses at `pause`; the step lets it end. */
  async pausedCodeTurn(sessionId: string, runner: ScriptedCodeRunner, pause: string, todos = false): Promise<() => Promise<void>> {
    runner.next({ pause, todos })
    const posted = await this.rtmd.json(HOST, `/api/v1/code/sessions/${sessionId}/messages`, { method: 'POST', body: {} })
    assert.equal(posted.status, 202, `the paused Code turn answered ${posted.status} ${JSON.stringify(posted.body)}`)
    await runner.reached(pause)
    return async () => {
      runner.release(pause)
      await new SseReader(await this.rtmd.call(HOST, `/api/v1/code/sessions/${sessionId}/stream`)).rest()
    }
  }

  /** An External Chat API chat created with ext key `key`; its ID. */
  async extChat(key: 'E1' | 'E2' = 'E1', fields: Record<string, unknown> = {}): Promise<string> {
    const created = await this.rtmd.json<{ id: string }>({ from: 'host', key }, '/api/ext/v1/chats', { method: 'POST', body: { title: 'rtmd ext chat', ...fields } })
    assert.equal(created.status, 201, `creating an ext chat answered ${created.status} ${JSON.stringify(created.body)}`)
    return created.body.id
  }

  /** Generate on `chatId` for `owner` with E1, its run read to its end; the run's ID. */
  async finishedExtRun(chatId: string, owner: string): Promise<string> {
    const runId = await this.startExtRun(chatId, owner)
    await this.endOfExtRun(runId, owner)
    return runId
  }

  /** Generate on `chatId` for `owner` with E1, its reply paused at `pause`; settleLater releases it and reads the run to
   *  its end. The run's ID. */
  async pausedExtRun(chatId: string, owner: string, pause: string): Promise<string> {
    this.rtmd.engine.next('turn', { steps: pausedSteps(pause) })
    const runId = await this.startExtRun(chatId, owner)
    await this.rtmd.engine.reached(pause)
    this.later(async () => {
      this.rtmd.engine.release(pause)
      await this.endOfExtRun(runId, owner)
    })
    return runId
  }

  /** Reads every run of E1's default owner to its end. */
  async settleExtRuns(): Promise<void> {
    const list = await this.rtmd.json<{ data: { id: string; status: string }[] }>({ from: 'host', key: 'E1' }, '/api/ext/v1/runs')
    for (const run of list.body.data) await this.endOfExtRun(run.id)
  }

  private async startExtRun(chatId: string, owner: string): Promise<string> {
    const started = await this.rtmd.json<{ id: string }>({ from: 'host', key: 'E1' }, `/api/ext/v1/chats/${chatId}/messages/generate`, { method: 'POST', body: { content: 'Count to six', owner } })
    assert.equal(started.status, 202, `generate answered ${started.status} ${JSON.stringify(started.body)}`)
    return started.body.id
  }

  private async endOfExtRun(runId: string, owner?: string): Promise<void> {
    const query = owner ? `?owner=${owner}` : ''
    const res = await this.rtmd.call({ from: 'host', key: 'E1' }, `/api/ext/v1/runs/${runId}/stream${query}`)
    if (res.status === 200) await new SseReader(res).rest()
    else await res.text()
  }

  /** The store probe: the chat's active messages in order, and each variant group they belong to with its members and
   *  which one is active. */
  storeView(convId: string): StoreView {
    const db = this.rtmd.db
    const messages = db.getMessages(convId).map((m) => ({ id: m.id, role: m.role, content: m.content, variantGroup: m.variantGroup, isActive: m.isActive }))
    const groups = [...new Set(messages.flatMap((m) => (m.variantGroup ? [m.variantGroup] : [])))].sort()
    const variantGroups = Object.fromEntries(groups.map((group) => [group, db.getMessageVariants(group).map((v) => ({ id: v.id, isActive: v.isActive, content: v.content }))]))
    return { messages, variantGroups }
  }

  /** The attachment folder's file list. */
  attachmentFiles(): string[] {
    const folder = join(this.rtmd.daemon.dataDir, 'attachments')
    return existsSync(folder) ? readdirSync(folder).sort() : []
  }
}

/** A reply that streams one text frame, waits at `pause`, then streams the rest. */
export function pausedSteps(pause: string, before: Step[] = [{ text: 'Before' }], after: Step[] = [{ text: ' after.' }]): Step[] {
  return [...before, { pause }, ...after]
}
