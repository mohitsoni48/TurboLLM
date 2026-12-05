import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ConversationStore, IN_MEMORY_DATA_DIR } from '../chat/db'
import { CodeRunManager } from '../code/code-run-manager'
import { runCodeRoutine, resumeCodeRoutine } from './code-runner'
import type { Routine } from './schema'
import { parsePendingToolCall, type PendingRoutineToolCall } from './approval'
import type { Deps } from '../deps'
import { lspPool } from '../code/lsp-pool'
import { lspSpecForLanguage } from '../code/lsp-registry'
import type { CodeSessionRunner } from '../code/code-run-manager'
import { waitForToolApproval } from '../tools/approval-gate'
import { releaseTetherScope, spawnHeld } from '../util/tether'
import { isGone, killRecorded, record, waitGone } from '../test-support/stand-in-daemon'
import { _setWslRunner, registerWslGroup, scopePrefix, wslReleaseArgs } from '../code/shells/wsl-reaper'

function freshStore(): ConversationStore {
  return new ConversationStore(IN_MEMORY_DATA_DIR)
}

function codeRoutine(store: ConversationStore, overrides: Partial<Parameters<ConversationStore['createRoutine']>[0]> = {}): Routine {
  const r = store.createRoutine({
    flavor: 'code', prompt: 'List TODO comments', scheduleDisplay: 'd', scheduleRule: { kind: 'interval', everyMs: 1000 },
    modelKey: 'm', workspacePath: '/repo', codingAgent: 'pi', permissionMode: 'auto',
    ...overrides,
  })
  return r
}

/** A fake runCodeSession: emits whatever `events` says (via the sink) then resolves — or, if
 *  `hang` is set, waits for the AbortSignal to fire before resolving (simulating a live turn
 *  stalled on approval or a wall-clock timeout kill). */
function fakeRunner(events: Array<{ event: string; data: unknown }>, opts: { hang?: boolean } = {}): CodeSessionRunner {
  return (async (params) => {
    for (const ev of events) await params.sink(ev)
    if (opts.hang) {
      await new Promise<void>((resolve) => params.signal.addEventListener('abort', () => resolve(), { once: true }))
      return { finalText: '', contextUsed: 0, contextMax: 0, aborted: true }
    }
    return { finalText: 'done', contextUsed: 0, contextMax: 0, aborted: false }
  }) as CodeSessionRunner
}

function depsWith(store: ConversationStore, runner: CodeSessionRunner, defaultShell = 'auto'): Deps {
  // `store` (the config store, unrelated to `db`) is stubbed the same way
  // code-run-manager.reconnect.test.ts's own makeDeps() does — CodeRunManager.pump()'s success
  // path fires a fire-and-forget autoTitleFromConversation() call that reads
  // d.store.snapshot().daemon.autoGenerateTitles; without this stub that call throws
  // asynchronously AFTER the awaited outcome resolves, surfacing as a flaky unhandledRejection
  // attributed to whichever test happens to be running at the time (found while running these
  // tests — not a code-runner.ts defect, a pre-existing CodeRunManager behavior this fixture
  // must account for).
  const d = {
    db: store,
    manager: { status: () => ({ state: 'running', model: { key: 'm' } }) },
    store: {
      snapshot: () => ({ daemon: { autoGenerateTitles: false }, code: { defaultShell } }),
      read: () => ({ daemon: { autoGenerateTitles: false }, code: { defaultShell } }),
    },
  } as unknown as Deps
  d.codeRuns = new CodeRunManager(d, { runner })
  return d
}

test('a run that finishes cleanly records status ok with the final assistant text', async () => {
  const store = freshStore()
  const routine = codeRoutine(store)
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const d = depsWith(store, fakeRunner([{ event: 'delta', data: { delta: 'done' } }]))

  const outcome = await runCodeRoutine(d, routine, run, new AbortController().signal)
  assert.equal(outcome.status, 'ok')
})

// Closes the gap where a run's real Code session existed in the DB (visible on its own in the
// normal Code sessions list, since it shares conv.kind === 'code') but the routine's own run
// history had no way to link straight to it.
test('runCodeRoutine persists the run.codeSessionId it created, and it resolves to a real session', async () => {
  const store = freshStore()
  const routine = codeRoutine(store)
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  assert.equal(run.codeSessionId, undefined, 'not set yet at run creation')
  const d = depsWith(store, fakeRunner([{ event: 'delta', data: { delta: 'done' } }]))

  await runCodeRoutine(d, routine, run, new AbortController().signal)
  const reloaded = store.getRoutineRun(run.id)
  assert.ok(reloaded?.codeSessionId, 'expected a codeSessionId to be persisted on the run')
  const agentRun = store.getAgentRun(reloaded!.codeSessionId!)
  assert.ok(agentRun)
  assert.equal(store.getConversation(agentRun!.convId)?.kind, 'code')
})

// GitHub #52 item 4 (ADR-283): a routine's session snapshots the default shell at creation, as the launchpad does.
// Routines have no browser and count as the host, so a custom: default is stored too (G-2).
async function sessionShellAfterARun(defaultShell: string): Promise<string | undefined> {
  const store = freshStore()
  const routine = codeRoutine(store)
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const d = depsWith(store, fakeRunner([{ event: 'delta', data: { delta: 'done' } }]), defaultShell)
  await runCodeRoutine(d, routine, run, new AbortController().signal)
  return store.getAgentRun(store.getRoutineRun(run.id)?.codeSessionId ?? '')?.shell
}

test("a routine's session stores the configured default shell", async () => {
  assert.equal(await sessionShellAfterARun('git-bash'), 'git-bash')
})

test("a routine's session stores a custom default shell too: routines count as the host", async () => {
  assert.equal(await sessionShellAfterARun('custom:/opt/shells/bash'), 'custom:/opt/shells/bash')
})

// create_routine (the chat tool) and REST create both accept no permissionMode. Such a routine
// has always run unattended in 'auto', and the web UI now displays it as exactly that
// (routine-form.ts `unsetPermissionModeLabel`) — this pins the behaviour the display describes.
test('a routine with no stored permission mode runs its session in auto mode', async () => {
  const store = freshStore()
  const routine = codeRoutine(store, { permissionMode: undefined })
  assert.equal(routine.permissionMode, undefined)
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  let ranWith: string | undefined
  const runner: CodeSessionRunner = (async (params) => {
    ranWith = params.mode
    return { finalText: 'done', contextUsed: 0, contextMax: 0, aborted: false }
  }) as CodeSessionRunner
  const d = depsWith(store, runner)

  await runCodeRoutine(d, routine, run, new AbortController().signal)
  const agentRun = store.getAgentRun(store.getRoutineRun(run.id)!.codeSessionId!)
  assert.equal(store.getConversation(agentRun!.convId)?.agentMode, 'auto')
  assert.equal(ranWith, 'auto')
})

test('an awaiting_approval tool_call durably stalls the run and aborts the live turn', async () => {
  const store = freshStore()
  const routine = codeRoutine(store)
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const d = depsWith(store, fakeRunner(
    [{ event: 'tool_call', data: { id: 'c1', name: 'bash', args: { command: 'rm -rf /' }, status: 'awaiting_approval' } }],
    { hang: true },
  ))

  const outcome = await runCodeRoutine(d, routine, run, new AbortController().signal)
  assert.deepEqual(outcome, { status: 'needs_approval' })
  const reloaded = store.getRoutineRun(run.id)
  assert.equal(reloaded?.status, 'needs_approval')
  assert.match(reloaded?.pendingToolCall ?? '', /bash/)
})

test('resumeCodeRoutine on deny errors out without starting a fresh turn', async () => {
  const store = freshStore()
  const routine = codeRoutine(store)
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  let enqueued = false
  const d = depsWith(store, fakeRunner([]))
  const original = d.codeRuns!.enqueue.bind(d.codeRuns)
  d.codeRuns!.enqueue = ((...args: Parameters<typeof original>) => { enqueued = true; return original(...args) }) as typeof original
  const pending: PendingRoutineToolCall = { convId: 'x', sessionId: 'y', assistantContent: '', precedingCalls: [], call: { id: 'c1', name: 'bash', args: {} } }

  const outcome = await resumeCodeRoutine(d, routine, run, pending, 'deny', new AbortController().signal)
  assert.equal(outcome.status, 'errored')
  assert.match((outcome as { error: string }).error, /denied/)
  assert.equal(enqueued, false)
})

test('resumeCodeRoutine on allow starts a fresh continuation turn on the same conversation', async () => {
  const store = freshStore()
  const routine = codeRoutine(store)
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const conv = store.createConversation({ kind: 'code' })
  const agentRun = store.createAgentRun({ convId: conv.id, title: 't', allowedTools: [], repoRoot: '/repo', codeAgent: 'pi' })
  const d = depsWith(store, fakeRunner([]))
  const pending: PendingRoutineToolCall = { convId: conv.id, sessionId: agentRun.id, assistantContent: '', precedingCalls: [], call: { id: 'c1', name: 'bash', args: { command: 'ls' } } }

  const outcome = await resumeCodeRoutine(d, routine, run, pending, 'allow', new AbortController().signal)
  assert.equal(outcome.status, 'ok')
  const messages = store.getMessages(conv.id)
  assert.ok(messages.some((m) => m.role === 'user' && m.content.includes('bash')))
})

// ── Regression: 'ask'-mode resume must unblock ONLY the approved call (C1) ────────────────
//
// Found via tracing, NOT in the brief's original spec: the module's own design note says
// resuming ALWAYS starts a fresh continuation turn (a brand-new pi tool-call invocation with a
// brand-new toolCallId), never a literal resume of the blocked call. For a routine running in
// 'auto' mode that's harmless — auto has no per-call approval gate at all (code-session.ts:
// "auto → containment only, no approval await"). But for a routine running in 'ask' mode, EVERY
// mutating tool call — including the retried, already-approved one — passes through
// code-session.ts's own live waitForToolApproval() gate (tools/approval-gate.ts), keyed by
// `${convId}:${toolCallId}`. Since the retried call gets a BRAND NEW toolCallId, there is no way
// to have pre-resolved its approval; leaving the continuation turn in 'ask' mode means the
// "approved" action hits the identical gate again and re-stalls immediately, before it ever
// executes — the routine's "allow" decision never actually unlocks anything.
//
// An EARLIER fix here widened conv.agentMode to 'auto' for the whole resumed turn — code review
// (driving this file live with realistic fake runners) found that unsafe: bash has zero
// containment in ANY mode, so widening the WHOLE turn meant an approved `bash "git status"`
// could be followed, in the SAME ungated turn, by an unapproved `bash "rm -rf /important-dir"` —
// and the mode was never restored afterward (a plain DB write, no finally/revert), so the
// routine's own configured 'ask' policy stayed silently defeated forever, even for a human later
// opening the same session in the live Code UI. The corrected fix (below) is a ONE-SHOT approval
// bypass keyed to the SPECIFIC approved call — conv.agentMode is never touched. This test proves
// the property that actually matters: the approved call executes for real, but a SECOND,
// different mutating call the user was never asked about still durably re-stalls instead of
// running, and the conversation's mode is provably unchanged throughout.
test('resumeCodeRoutine on allow unblocks only the approved call — a different unapproved mutating call still durably stalls (C1)', async () => {
  const store = freshStore()
  const routine = codeRoutine(store, { permissionMode: 'ask' })
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })

  const approvedArgs = { command: 'git status' }
  const unapprovedArgs = { command: 'rm -rf /important-dir' }
  const executed: string[] = []

  // A fake runner that behaves like code-session.ts's own real ask-mode gate for a mutating
  // tool: emit awaiting_approval, then actually await the REAL waitForToolApproval() (not a
  // canned/scripted decision) — so this test exercises the real gate + resolveApprovalWithRetry
  // race, not just a hand-picked event sequence.
  let turnIndex = 0
  let callSeq = 0
  const plans: Array<Array<{ name: string; args: Record<string, unknown> }>> = [
    [{ name: 'bash', args: approvedArgs }],                                          // turn 1 (original run): stalls here
    [{ name: 'bash', args: approvedArgs }, { name: 'bash', args: unapprovedArgs }],   // turn 2 (resume): retried+approved, then a NEW unapproved call
  ]
  const runner: CodeSessionRunner = (async (params) => {
    const plan = plans[turnIndex++] ?? []
    for (const step of plan) {
      const id = `c${++callSeq}`
      if (params.mode === 'ask') {
        await params.sink({ event: 'tool_call', data: { id, name: step.name, args: step.args, status: 'awaiting_approval' } })
        const decision = await waitForToolApproval(`${params.convId}:${id}`, params.signal)
        if (decision === 'deny') {
          await params.sink({ event: 'tool_call', data: { id, name: step.name, args: step.args, status: 'error', result: 'denied by user' } })
          return { finalText: '', contextUsed: 0, contextMax: 0, aborted: true }
        }
      }
      executed.push(`${step.name}(${JSON.stringify(step.args)})`)
      await params.sink({ event: 'tool_call', data: { id, name: step.name, args: step.args, status: 'done', result: 'ok' } })
    }
    return { finalText: 'done', contextUsed: 0, contextMax: 0, aborted: false }
  }) as CodeSessionRunner

  const d = depsWith(store, runner)
  const outcome1 = await runCodeRoutine(d, routine, run, new AbortController().signal)
  assert.deepEqual(outcome1, { status: 'needs_approval' })

  const pending = parsePendingToolCall(store.getRoutineRun(run.id)?.pendingToolCall)
  assert.ok(pending, 'expected a persisted pending tool call')
  const modeBeforeResume = store.getConversation(pending!.convId)?.agentMode
  assert.equal(modeBeforeResume, 'ask')

  const outcome2 = await resumeCodeRoutine(d, routine, run, pending!, 'allow', new AbortController().signal)

  // (a) the approved call's result actually reached execution for real.
  assert.ok(executed.includes(`bash(${JSON.stringify(approvedArgs)})`), 'the approved call should have actually executed')
  // (b) the second, unapproved call did NOT execute, and instead caused a fresh durable stall.
  assert.ok(!executed.includes(`bash(${JSON.stringify(unapprovedArgs)})`), 'the unapproved call must never execute')
  assert.equal(outcome2.status, 'needs_approval')
  const reloaded2 = store.getRoutineRun(run.id)
  assert.match(reloaded2?.pendingToolCall ?? '', /rm -rf/)
  // (c) conv.agentMode is unchanged from before the resume — the routine's 'ask' policy still
  // applies to everything else, both for the rest of this run and for a human reopening the
  // session live afterward.
  assert.equal(store.getConversation(pending!.convId)?.agentMode, 'ask')
})

// ── Regression: a resume issued while the stalled turn is still unwinding must not read its
// stale events (I1) ──────────────────────────────────────────────────────────────────────────
//
// Found via tracing: driveCodeSession's stall path calls CodeRunManager.stop(), which only
// ABORTS the live turn's AbortController — the underlying pi/provider call can take real time to
// actually settle (CodeRunManager.pump()'s finally, which clears the session's active turn and
// starts the next QUEUED one, only runs once that settles). A resume issued before that unwind
// finishes has its own turn merely QUEUED by enqueue() (see its {queued} return), and the very
// next subscribe() call replays whatever is still buffered from the turn that was just
// stopped — including that turn's own eventual terminal 'done'/aborted frame — which, before the
// fix, this function would misread as ITS OWN outcome and return prematurely, silently
// discarding the freshly-queued (and not-yet-even-started) approved work.
test('resumeCodeRoutine does not mistake a still-unwinding previous stall for its own outcome (I1)', async () => {
  const store = freshStore()
  const routine = codeRoutine(store, { permissionMode: 'ask' })
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })

  const executed: string[] = []
  let turn = 0
  const runner: CodeSessionRunner = (async (params) => {
    turn++
    if (turn === 1) {
      await params.sink({ event: 'tool_call', data: { id: 'c1', name: 'bash', args: { command: 'git status' }, status: 'awaiting_approval' } })
      const decision = await waitForToolApproval(`${params.convId}:c1`, params.signal)
      // Simulate the real, non-trivial time an aborted pi/provider call can take to actually
      // unwind (a realistic scenario measured ~1.5s) — deliberately slower than the synchronous
      // dispatch of resumeCodeRoutine() below, so the resume's enqueue() is GUARANTEED to still
      // observe this turn active (queued: true), forcing the exact race this test targets.
      await new Promise((resolve) => setTimeout(resolve, 50))
      return { finalText: '', contextUsed: 0, contextMax: 0, aborted: decision === 'deny' }
    }
    // turn 2: the resumed continuation turn — must actually run and be observed, not discarded.
    executed.push('turn2-ran')
    await params.sink({ event: 'tool_call', data: { id: 'c2', name: 'bash', args: { command: 'git status' }, status: 'done', result: 'ok' } })
    return { finalText: 'done', contextUsed: 0, contextMax: 0, aborted: false }
  }) as CodeSessionRunner

  const d = depsWith(store, runner)
  const outcome1 = await runCodeRoutine(d, routine, run, new AbortController().signal)
  assert.deepEqual(outcome1, { status: 'needs_approval' })

  const pending = parsePendingToolCall(store.getRoutineRun(run.id)?.pendingToolCall)
  assert.ok(pending, 'expected a persisted pending tool call')

  // Issued immediately — turn 1's 50ms unwind delay has NOT elapsed yet.
  const outcome2 = await resumeCodeRoutine(d, routine, run, pending!, 'allow', new AbortController().signal)
  assert.equal(outcome2.status, 'ok')
  assert.ok(executed.includes('turn2-ran'), 'the resumed turn must actually have run, not been discarded')
})

// ── A routine run's end closes its session's background jobs ─────────────────────────────────────────────────────
// A routine creates a fresh Code session for each fire and nothing ever archives or deletes it, so what its bash
// commands left running in the background (held per session by util/tether.ts) would otherwise pile up, one server
// a day for a daily routine, until TurboLLM stops. A run stalled for an approval keeps them: its resume continues the
// same session.

/** A fake runCodeSession whose turn leaves a background job held in its session's scope, as robust-bash does. */
function runnerLeavingAJob(jobs: number[], events: Array<{ event: string; data: unknown }> = [], opts: { hang?: boolean } = {}): CodeSessionRunner {
  return (async (params) => {
    const { child, settled } = spawnHeld('sh', ['-c', 'sleep 300 >/dev/null 2>&1 & echo $!'], { stdio: ['ignore', 'pipe', 'ignore'] }, { kind: 'code-bash', hold: `code-session:${params.sessionId}` })
    record(child.pid)
    let out = ''
    child.stdout?.on('data', (b: Buffer) => { out += b.toString() })
    await settled
    jobs.push(Number(out.trim()))
    record(...jobs)
    for (const ev of events) await params.sink(ev)
    if (opts.hang) {
      await new Promise<void>((resolve) => params.signal.addEventListener('abort', () => resolve(), { once: true }))
      return { finalText: '', contextUsed: 0, contextMax: 0, aborted: true }
    }
    return { finalText: 'done', contextUsed: 0, contextMax: 0, aborted: false }
  }) as CodeSessionRunner
}

const posixHold = { skip: process.platform === 'win32' ? 'POSIX held groups' : false }

test('a routine run that ends ends what its session\'s commands left running', posixHold, async () => {
  const store = freshStore()
  const routine = codeRoutine(store)
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const jobs: number[] = []
  const d = depsWith(store, runnerLeavingAJob(jobs))
  try {
    const outcome = await runCodeRoutine(d, routine, run, new AbortController().signal)
    assert.equal(outcome.status, 'ok')
    assert.equal(jobs.length, 1)
    assert.deepEqual(await waitGone(jobs, 2000), [], 'released at the run\'s end')
  } finally {
    killRecorded()
  }
})

test('a routine run stalled for an approval keeps its session\'s background jobs for the resume', posixHold, async () => {
  const store = freshStore()
  const routine = codeRoutine(store, { permissionMode: 'ask' })
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const jobs: number[] = []
  const d = depsWith(store, runnerLeavingAJob(jobs, [{ event: 'tool_call', data: { id: 'c1', name: 'bash', args: { command: 'ls' }, status: 'awaiting_approval' } }], { hang: true }))
  try {
    const outcome = await runCodeRoutine(d, routine, run, new AbortController().signal)
    assert.deepEqual(outcome, { status: 'needs_approval' })
    await new Promise((r) => setTimeout(r, 500))
    assert.equal(isGone(jobs[0]), false, 'kept')
    await releaseTetherScope(`code-session:${store.getRoutineRun(run.id)?.codeSessionId}`)
    assert.deepEqual(await waitGone(jobs, 2000), [])
  } finally {
    killRecorded()
  }
})

test('a routine run denied at its approval ends what its stalled turn\'s commands left running', posixHold, async () => {
  const store = freshStore()
  const routine = codeRoutine(store, { permissionMode: 'ask' })
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const jobs: number[] = []
  const d = depsWith(store, runnerLeavingAJob(jobs, [{ event: 'tool_call', data: { id: 'c1', name: 'bash', args: { command: 'ls' }, status: 'awaiting_approval' } }], { hang: true }))
  try {
    assert.deepEqual(await runCodeRoutine(d, routine, run, new AbortController().signal), { status: 'needs_approval' })
    const pending = parsePendingToolCall(store.getRoutineRun(run.id)?.pendingToolCall)
    assert.ok(pending)
    const outcome = await resumeCodeRoutine(d, routine, run, pending, 'deny', new AbortController().signal)
    assert.equal(outcome.status, 'errored')
    assert.deepEqual(await waitGone(jobs, 2000), [], 'a Deny ends the run, and its session\'s held job with it')
  } finally {
    killRecorded()
  }
})

// GitHub #52 item 4 (G-1): what a routine's WSL commands left running inside the distro is released with the run, like
// its tethered jobs, through the same helper archive and delete use. The fake turn registers a WSL group under its
// session's scope, as a WSL command's afterExit does; wsl.exe is a recording stand-in.
let lastWslScope = ''

function runnerLeavingAWslGroup(events: Array<{ event: string; data: unknown }> = [], opts: { hang?: boolean } = {}): CodeSessionRunner {
  const turn = fakeRunner(events, opts)
  return (async (params) => {
    lastWslScope = `code-session:${params.sessionId}`
    registerWslGroup(lastWslScope, 'Arch')
    return turn(params)
  }) as CodeSessionRunner
}

function recordWslReleases(t: { after(fn: () => void): void }): string[][] {
  const calls: string[][] = []
  _setWslRunner(async (args) => {
    calls.push(args)
  })
  t.after(() => _setWslRunner(null))
  return calls
}

/** The release is fire-and-forget (`void`), as the tether release is, so give it a moment to arrive. */
async function settledReleases(calls: string[][]): Promise<string[][]> {
  for (let waited = 0; calls.length === 0 && waited < 1000; waited += 20) await new Promise((r) => setTimeout(r, 20))
  return calls
}

const AWAITING_APPROVAL = { event: 'tool_call', data: { id: 'c1', name: 'bash', args: { command: 'ls' }, status: 'awaiting_approval' } }

test("a routine run that completes releases its session's WSL processes once", async (t) => {
  const calls = recordWslReleases(t)
  const store = freshStore()
  const routine = codeRoutine(store)
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const outcome = await runCodeRoutine(depsWith(store, runnerLeavingAWslGroup()), routine, run, new AbortController().signal)
  assert.equal(outcome.status, 'ok')
  assert.deepEqual(await settledReleases(calls), [wslReleaseArgs('Arch', scopePrefix(lastWslScope))])
})

test("a routine run that errors releases its session's WSL processes once", async (t) => {
  const calls = recordWslReleases(t)
  const store = freshStore()
  const routine = codeRoutine(store)
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const runner = runnerLeavingAWslGroup([{ event: 'error', data: { message: 'boom' } }])
  const outcome = await runCodeRoutine(depsWith(store, runner), routine, run, new AbortController().signal)
  assert.equal(outcome.status, 'errored')
  assert.equal((await settledReleases(calls)).length, 1)
})

test("a routine run parked for an approval keeps its session's WSL processes, and the denied resume releases them", async (t) => {
  const calls = recordWslReleases(t)
  const store = freshStore()
  const routine = codeRoutine(store, { permissionMode: 'ask' })
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const deps = depsWith(store, runnerLeavingAWslGroup([AWAITING_APPROVAL], { hang: true }))
  assert.deepEqual(await runCodeRoutine(deps, routine, run, new AbortController().signal), { status: 'needs_approval' })
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(calls.length, 0, 'kept for the resume')
  const pending = parsePendingToolCall(store.getRoutineRun(run.id)?.pendingToolCall)
  assert.ok(pending)
  await resumeCodeRoutine(deps, routine, run, pending, 'deny', new AbortController().signal)
  assert.deepEqual(await settledReleases(calls), [wslReleaseArgs('Arch', scopePrefix(lastWslScope))])
})

// A routine creates a session per fire that nothing deletes for a long while, so the language server its edits started
// (150-500 MB) is freed with the run, like its background jobs. The fake runner touches the pool's client for its own
// conversation without starting it, so no language server is spawned.
function runnerTouchingLsp(): CodeSessionRunner {
  const spec = lspSpecForLanguage('python')!
  return (async (params) => {
    await lspPool.use(params.convId, spec, '/repo', async () => {})
    return { finalText: 'done', contextUsed: 0, contextMax: 0, aborted: false }
  }) as CodeSessionRunner
}

test('a routine run that ends disposes the LSP clients its session started', async () => {
  const store = freshStore()
  const routine = codeRoutine(store)
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const d = depsWith(store, runnerTouchingLsp())
  const before = lspPool.size
  assert.equal((await runCodeRoutine(d, routine, run, new AbortController().signal)).status, 'ok')
  assert.equal(lspPool.size, before)
})

test('a routine run parked for an approval keeps its LSP clients for the resume, and the denied resume frees them', async () => {
  const store = freshStore()
  const routine = codeRoutine(store, { permissionMode: 'ask' })
  const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: JSON.stringify(routine) })
  const spec = lspSpecForLanguage('python')!
  const stall = [{ event: 'tool_call', data: { id: 'c1', name: 'bash', args: { command: 'ls' }, status: 'awaiting_approval' } }]
  const d = depsWith(store, (async (params) => {
    await lspPool.use(params.convId, spec, '/repo', async () => {})
    for (const ev of stall) await params.sink(ev)
    await new Promise<void>((resolve) => params.signal.addEventListener('abort', () => resolve(), { once: true }))
    return { finalText: '', contextUsed: 0, contextMax: 0, aborted: true }
  }) as CodeSessionRunner)
  const before = lspPool.size
  try {
    assert.deepEqual(await runCodeRoutine(d, routine, run, new AbortController().signal), { status: 'needs_approval' })
    assert.equal(lspPool.size, before + 1, 'kept while parked')
    const pending = parsePendingToolCall(store.getRoutineRun(run.id)?.pendingToolCall) as PendingRoutineToolCall
    await resumeCodeRoutine(d, routine, store.getRoutineRun(run.id)!, pending, 'deny', new AbortController().signal)
    assert.equal(lspPool.size, before, 'freed when the resume ends the run')
  } finally {
    lspPool.disposeConv(parsePendingToolCall(store.getRoutineRun(run.id)?.pendingToolCall)?.convId ?? '')
  }
})
