// ChatTurns: the registry of running chat turns (scalability review 5.4). The behaviors here were module state in
// chat-routes.ts; chat-routes.test.ts and chat-routes.detached.test.ts drive them through the routes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChatTurns } from './chat-turns.js'
import { VOICE_QUIET_MS } from './side-work.js'

test('claim holds a chat slot, slotState reports the reply, release frees it only for its own entry', () => {
  const turns = new ChatTurns()
  const a = new AbortController()
  const b = new AbortController()
  turns.claim('c1', a, 'reply-a')
  assert.deepEqual(turns.inFlightChatIds(), ['c1'])
  assert.deepEqual(turns.slotState('c1'), { runningReplyId: 'reply-a', compacting: false })
  turns.stop('c1', a)
  assert.equal(a.signal.aborted, true)
  assert.deepEqual(turns.slotState('c1'), { runningReplyId: null, compacting: false })
  // The stopped turn unwinds after the next turn took the slot: its release must leave the next turn's entry.
  turns.claim('c1', b, 'reply-b')
  turns.release('c1', a)
  assert.deepEqual(turns.inFlightChatIds(), ['c1'])
  turns.release('c1', b)
  assert.deepEqual(turns.inFlightChatIds(), [])
})

test('a manual compaction holds the slot and reports compacting, not a running reply', () => {
  const turns = new ChatTurns()
  const ac = new AbortController()
  turns.claimForCompaction('c1', ac)
  assert.equal(turns.isCompaction(ac), true)
  assert.deepEqual(turns.slotState('c1'), { runningReplyId: null, compacting: true })
  assert.equal(turns.holdsEngine(), true)
})

test('autoCompactionPhase tags the entry from start to end, and passes the phase to write', async () => {
  const turns = new ChatTurns()
  const ac = new AbortController()
  const phases: string[] = []
  const phase = turns.autoCompactionPhase(ac, async (p) => { phases.push(p) })
  await phase('start')
  assert.equal(turns.isAutoCompacting(ac), true)
  await phase('end')
  assert.equal(turns.isAutoCompacting(ac), false)
  assert.deepEqual(phases, ['start', 'end'])
})

test('abortAll aborts and clears every entry and counts them; abort leaves the entry for its turn to release', () => {
  const turns = new ChatTurns()
  const a = new AbortController()
  const b = new AbortController()
  turns.claim('c1', a, 'ra')
  turns.claim('c2', b, 'rb')
  turns.abort('c1')
  assert.equal(a.signal.aborted, true)
  assert.deepEqual(turns.inFlightChatIds(), ['c1', 'c2'])
  assert.equal(turns.abortAll(), 2)
  assert.equal(b.signal.aborted, true)
  assert.deepEqual(turns.inFlightChatIds(), [])
})

test('an approval wait lists the chat as parked, and a local turn counts out of the engine generations', () => {
  const turns = new ChatTurns()
  const ac = new AbortController()
  turns.claim('c1', ac, 'r')
  turns.setApprovalWait(ac, true, true)
  assert.deepEqual(turns.parkedChatIds(), ['c1'])
  assert.equal(turns.parkedEngineTurns(), 1)
  turns.setApprovalWait(ac, false, true)
  assert.deepEqual(turns.parkedChatIds(), [])
  assert.equal(turns.parkedEngineTurns(), 0)
  // A turn that is not on the local engine parks without touching the engine's count.
  turns.setApprovalWait(ac, true, false)
  assert.equal(turns.parkedEngineTurns(), 0)
})

test('afterReplyCall counts the chat until its call settles, as the idle watchdog reads it', async () => {
  const turns = new ChatTurns()
  let finish!: () => void
  const call = () => new Promise<void>((resolve) => { finish = resolve })
  turns.afterReplyCall('c1', 0, call)
  turns.afterReplyCall('c1', 0, async () => {})
  assert.deepEqual(turns.afterReplyChatIds(), ['c1'])
  assert.equal(turns.holdsEngine(), true)
  await new Promise((r) => setTimeout(r, 20))
  finish()
  await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(turns.afterReplyChatIds(), [])
  assert.equal(turns.holdsEngine(), false)
})

// OR-12 (founder, 2026-12-13): "Hold, but never block others." Held voice work is not real work yet, so router swaps,
// the active-work probe, engine auto-update and the idle unload go ahead while it waits.
test('a held voice call holds nothing until it runs, holds the engine while it runs, and nothing after it settles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const turns = new ChatTurns()
  let finish!: () => void
  turns.afterReplyCall('c1', 1_000, () => new Promise<void>((resolve) => { finish = resolve }), { voice: true })
  assert.equal(turns.holdsEngine(), false)
  assert.deepEqual(turns.afterReplyChatIds(), [])
  t.mock.timers.tick(VOICE_QUIET_MS)
  assert.equal(turns.holdsEngine(), true)
  assert.deepEqual(turns.afterReplyChatIds(), ['c1'])
  finish()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(turns.holdsEngine(), false)
  assert.deepEqual(turns.afterReplyChatIds(), [])
})

test('noteVoiceTurn moves a chat\'s held voice call to 90 s after that turn', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const turns = new ChatTurns()
  let ran = false
  turns.afterReplyCall('c1', 1_000, async () => { ran = true }, { voice: true })
  t.mock.timers.tick(60_000)
  turns.noteVoiceTurn('c1')
  t.mock.timers.tick(VOICE_QUIET_MS - 1)
  assert.equal(ran, false)
  t.mock.timers.tick(1)
  assert.equal(ran, true)
})

test('a typed call still counts from the moment it is added', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const turns = new ChatTurns()
  turns.afterReplyCall('c1', 1_000, async () => {}, { voice: false })
  assert.equal(turns.holdsEngine(), true)
  assert.deepEqual(turns.afterReplyChatIds(), ['c1'])
})

test('held voice work never runs after disposeSideWork', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const turns = new ChatTurns()
  let ran = false
  turns.afterReplyCall('c1', 1_000, async () => { ran = true }, { voice: true })
  turns.disposeSideWork()
  t.mock.timers.tick(VOICE_QUIET_MS * 2)
  assert.equal(ran, false)
  assert.equal(turns.holdsEngine(), false)
})

test('abortAll (a model load) leaves held voice work queued', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const turns = new ChatTurns()
  let ran = false
  turns.afterReplyCall('c1', 1_000, async () => { ran = true }, { voice: true })
  turns.abortAll()
  t.mock.timers.tick(VOICE_QUIET_MS)
  assert.equal(ran, true)
})

test('turnsEnded resolves at once when idle, waits for a running turn, and gives up after its bound', async () => {
  const turns = new ChatTurns()
  // turnsEnded's own timer is unref'd (it must not hold a stopping daemon up): without a handle of the test's own,
  // a Linux event loop with nothing else to wait on exits while the bound is still counting.
  const keepAlive = setInterval(() => {}, 1_000)
  await turns.turnsEnded()
  let end!: () => void
  const turn = new Promise<void>((resolve) => { end = resolve })
  turns.trackTurn(turn)
  const t0 = Date.now()
  await turns.turnsEnded(30)
  assert.ok(Date.now() - t0 >= 25, 'a running turn is waited for up to the bound')
  let ended = false
  const waiting = turns.turnsEnded(5_000).then(() => { ended = true })
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(ended, false)
  end()
  await waiting
  assert.equal(ended, true)
  turns.untrackTurn(turn)
  clearInterval(keepAlive)
})

test('saveRunningReplies runs each registered save until it is removed', () => {
  const turns = new ChatTurns()
  let n = 0
  const save = () => { n++ }
  turns.addReplySave(save)
  turns.saveRunningReplies()
  turns.removeReplySave(save)
  turns.saveRunningReplies()
  assert.equal(n, 1)
})

test('stop saves the stopped turn\'s reply first, and only that turn\'s (NF-1)', () => {
  const turns = new ChatTurns()
  const stopped = new AbortController()
  const other = new AbortController()
  const saved: string[] = []
  turns.claim('c1', stopped, 'reply-1')
  turns.claim('c2', other, 'reply-2')
  turns.addReplySave(() => { saved.push(stopped.signal.aborted ? 'after abort' : 'reply-1') }, stopped)
  turns.addReplySave(() => { saved.push('reply-2') }, other)
  turns.stop('c1', stopped)
  assert.deepEqual(saved, ['reply-1'])
})

test('stop saves nothing for a turn whose save is already removed', () => {
  const turns = new ChatTurns()
  const ac = new AbortController()
  let n = 0
  const save = () => { n++ }
  turns.claim('c1', ac, 'reply-1')
  turns.addReplySave(save, ac)
  turns.removeReplySave(save)
  turns.stop('c1', ac)
  assert.equal(n, 0)
})

test('two instances share nothing', () => {
  const one = new ChatTurns()
  const two = new ChatTurns()
  one.claim('c1', new AbortController(), 'r')
  assert.deepEqual(two.inFlightChatIds(), [])
  assert.equal(two.holdsEngine(), false)
})

// A chat's slot (a reply running, or a compaction) shows in its conversation's `runningReplyId` / "Compacting…", and
// taking or freeing it writes nothing to the DB: without an announcement another tab kept showing it up to 30 s.
test('taking and freeing a chat slot announce that conversation', () => {
  const heard: string[] = []
  const turns = new ChatTurns((key) => heard.push(key))
  const reply = new AbortController()
  turns.claim('c1', reply, 'r1')
  assert.deepEqual(heard.splice(0), ['conversation:c1'])
  turns.release('c1', new AbortController())
  assert.deepEqual(heard.splice(0), [], 'another turn\'s release frees nothing')
  turns.release('c1', reply)
  assert.deepEqual(heard.splice(0), ['conversation:c1'])

  const compaction = new AbortController()
  turns.claimForCompaction('c2', compaction)
  assert.deepEqual(heard.splice(0), ['conversation:c2'])
  turns.stop('c2', compaction)
  assert.deepEqual(heard.splice(0), ['conversation:c2'])
})

// ── the heard ledger: how much of a running reply, spoken or text, was heard (arch 3.2, ADR-500) ──────────

test('a reply is running from begin to finish, and finish clears it', () => {
  const turns = new ChatTurns()
  assert.equal(turns.isReplyRunning('r1'), false)
  turns.beginReply('r1', 'spoken')
  assert.equal(turns.isReplyRunning('r1'), true)
  turns.finishReply('r1')
  assert.equal(turns.isReplyRunning('r1'), false)
})

test('the smallest heard value reported is kept, and finish hands it back once', () => {
  const turns = new ChatTurns()
  turns.beginReply('r1', 'spoken')
  turns.noteHeard('r1', { ms: 900 })
  turns.noteHeard('r1', { ms: 400 })
  turns.noteHeard('r1', { ms: 700 })
  assert.deepEqual(turns.finishReply('r1'), { ms: 400 })
  assert.deepEqual(turns.finishReply('r1'), {}, 'removed with the reply')
})

test('the smallest heard length of a text reply is kept the same way', () => {
  const turns = new ChatTurns()
  turns.beginReply('r1', 'text')
  turns.noteHeard('r1', { chars: 120 })
  turns.noteHeard('r1', { chars: 45 })
  turns.noteHeard('r1', { chars: 80 })
  assert.deepEqual(turns.finishReply('r1'), { chars: 45 })
})

test('a reply nobody reported on finishes with no heard value', () => {
  const turns = new ChatTurns()
  turns.beginReply('r1', 'text')
  assert.deepEqual(turns.finishReply('r1'), {})
})

test('a heard report for a reply that is not running is ignored', () => {
  const turns = new ChatTurns()
  turns.noteHeard('r1', { ms: 300 })
  turns.beginReply('r1', 'spoken')
  assert.deepEqual(turns.finishReply('r1'), {})
  turns.noteHeard('r1', { ms: 300 })
  assert.deepEqual(turns.finishReply('r1'), {})
})

test('a report of the other kind is ignored: ms only for a spoken reply, chars only for a text one (QG-6)', () => {
  const turns = new ChatTurns()
  turns.beginReply('spoken', 'spoken')
  turns.beginReply('text', 'text')
  turns.noteHeard('spoken', { chars: 10 })
  turns.noteHeard('text', { ms: 10 })
  assert.deepEqual(turns.finishReply('spoken'), {})
  assert.deepEqual(turns.finishReply('text'), {})
})

test('each reply\'s kind is the one it began with, and none once it is finished', () => {
  const turns = new ChatTurns()
  turns.beginReply('a', 'spoken')
  turns.beginReply('b', 'text')
  assert.equal(turns.runningReplyKind('a'), 'spoken')
  assert.equal(turns.runningReplyKind('b'), 'text')
  turns.finishReply('a')
  assert.equal(turns.runningReplyKind('a'), undefined)
})

test('spoken wins when one reply is begun as both kinds, in either order', () => {
  const turns = new ChatTurns()
  turns.beginReply('a', 'text')
  turns.beginReply('a', 'spoken')
  turns.beginReply('b', 'spoken')
  turns.beginReply('b', 'text')
  assert.equal(turns.runningReplyKind('a'), 'spoken')
  assert.equal(turns.runningReplyKind('b'), 'spoken')
})

test('a pending heard length is readable while the reply runs, and gone once it is finished', () => {
  const turns = new ChatTurns()
  turns.beginReply('r1', 'text')
  assert.equal(turns.pendingHeardChars('r1'), undefined)
  turns.noteHeard('r1', { chars: 30 })
  assert.equal(turns.pendingHeardChars('r1'), 30)
  turns.finishReply('r1')
  assert.equal(turns.pendingHeardChars('r1'), undefined)
})

test('drop forgets a reply and its reports, and may be called again', () => {
  const turns = new ChatTurns()
  turns.beginReply('r1', 'text')
  turns.noteHeard('r1', { chars: 30 })
  turns.dropReply('r1')
  turns.dropReply('r1')
  assert.equal(turns.isReplyRunning('r1'), false)
  assert.equal(turns.pendingHeardChars('r1'), undefined)
})

test('a snapshot of the pending heard lengths stays as it was when the ledger moves on', () => {
  const turns = new ChatTurns()
  turns.beginReply('a', 'text')
  turns.beginReply('b', 'text')
  turns.noteHeard('a', { chars: 16 })
  const snapshot = turns.pendingHeardSnapshot()
  turns.finishReply('a')
  turns.noteHeard('b', { chars: 3 })
  assert.equal(snapshot('a'), 16)
  assert.equal(snapshot('b'), undefined, 'a note made later is not in it')
  assert.equal(turns.pendingHeardChars('a'), undefined)
})
