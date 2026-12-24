// Shared tool-call executor with the real approval gate (F-019 replacement).
// Both live foreground chat (chat-routes.ts) and the background agent runner
// (generation.ts) call this single implementation instead of maintaining their
// own inline per-tool-call blocks.
import { isMcpToolName, ToolRegistry, type ToolCall } from './tool-registry'
import { ALWAYS_ASK_TOOLS, type ToolPolicy, resolveToolPolicy } from './tool-policy'
import { waitForToolApproval } from './approval-gate'
import { RUN_PYTHON, RUN_PYTHON_UNAVAILABLE, type SandboxTurn } from '../sandbox/run-python'
import type { ToolOutput } from '../chat/db'
import type { TurnTool, TurnToolCall } from './turn-tool'
import { type NotRunReason, type NotRunTurnTool, showsNotRun } from './not-run-tool'

/** What a turn tool settles to once it ran (TurnTool.run's `settle`): its result as the model reads it, or its error. */
export type TurnToolSettled = { result: string; error?: string }

/** The answer a call gets where nobody is there to approve it (a routine, the External Chat API), or null when such a
 *  call may go on to its policy. A tool that asks before every call (ALWAYS_ASK_TOOLS) never runs there, whatever an
 *  agent lists or a policy says: answered at once, never left waiting on an approval that could not come (GitHub #52).
 *  Decided by that set, not by name, so a tool added to it later is covered here and in routines alike. */
export function unattendedRefusal(name: string): string | null {
  if (!ALWAYS_ASK_TOOLS.has(name)) return null
  if (name === RUN_PYTHON) return RUN_PYTHON_UNAVAILABLE
  return `Blocked: ${name} asks the user before every call, and nobody is here to answer, so it was not run.`
}

/** The result a call gets when its approval wait (approvalWaitMinutes) ran out. */
export function approvalTimeoutResult(minutes: number): string {
  return `No answer within ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}; the call was not run.`
}

export type ToolCallSink = (ev: { event: string; data: unknown }) => void | Promise<void>

/** A chat reply's wait for its approvals, shared by every Ask call of the reply: the wait is the reply's, not each
 *  call's. The reply's first call that waits sets `minutes` (approvalWaitMinutes as that call reaches its wait; 0 waits
 *  until answered). Only time spent waiting counts: each wait spends what it waited and an answer resets nothing, so an
 *  answered call leaves the rest for the next one. Once a wait has run out, `timedOut`: the reply's later Ask calls are
 *  answered at once with the timeout result, as no one is there to answer them. Per call, a model that asked again
 *  after a call nobody answered waited again each time (up to 16 rounds), holding the chat, its engine slot and, on
 *  Android, the loaded model for that many times the setting. */
export interface ApprovalWaitBudget {
  minutes?: number
  waitedMs: number
  timedOut: boolean
}

export function newApprovalWaitBudget(): ApprovalWaitBudget {
  return { waitedMs: 0, timedOut: false }
}

export async function executeToolCallWithApproval(params: {
  tools: ToolRegistry
  sink: ToolCallSink
  convId: string
  id: string
  name: string
  args: Record<string, unknown>
  globalPolicies: Record<string, ToolPolicy>
  convOverrides: Record<string, 'allow' | 'deny'>
  /** Settings → Tool permissions master toggle (default off) — silences a resolved
   *  'ask' only; an explicit 'deny' is still honored. See resolveToolPolicy. */
  autoAllowAll?: boolean
  signal: AbortSignal
  /** true for live foreground chat (can prompt a human); false for background agent runs
   *  (must never hang waiting for a human — 'ask'-policy tools are denied unless
   *  pre-approved via agentAllowedTools). */
  interactive: boolean
  /** Interactive only (a chat turn): how long the reply waits for its answers, in minutes, as
   *  Settings' chatApprovalWaitMinutes says when its first call reaches its wait (approvalBudget).
   *  Past it the call is not run and is answered like a deny, with its own text
   *  (approvalTimeoutResult). Unset or 0 waits until answered, as Code's ask mode does
   *  (code-session.ts waits on the gate itself). */
  approvalWaitMinutes?: number
  /** Interactive only: the reply's wait, shared by its calls (ApprovalWaitBudget). Without one,
   *  the call waits as a reply of one call would. */
  approvalBudget?: ApprovalWaitBudget
  /** Interactive only: told `true` as an 'ask' starts waiting for its answer and `false` as the
   *  wait ends, however it ends (before the call runs, if it was allowed). The chat turn marks
   *  itself parked meanwhile (chat-routes.ts parkedChatIds). */
  onApprovalWait?: (waiting: boolean) => void
  /** For background agent runs only: the tool names this agent was explicitly configured
   *  to use. A human already approved this list when setting up the agent, so it stands
   *  in for the interactive approval a background run can never get. */
  agentAllowedTools?: string[]
  /** Phase 4 / C1: whether the caller driving this tool loop has cleared the same bar `codeAuth`
   *  enforces (host-local OR a valid API key). Purely pass-through — this function makes no
   *  decision with it; `ToolRegistry.executeTool` forwards it to create_routine/update_routine/
   *  run_routine_now, the only tools that consult it, and only for code-flavor routines. OPTIONAL
   *  and defaulting to false so a caller that does not supply it fails closed, matching
   *  routine-tools.ts's own fail-closed philosophy. See each call site for how it computes (or
   *  deliberately omits) it. */
  isCodeAuthorized?: boolean
  /** Live chat: this turn's caller may not act on the host, so MCP server tools are refused
   *  (ToolRegistry.executeTool's `refuseMcp`). Unset elsewhere, which leaves them as before. */
  refuseMcp?: boolean
  /** A routine's unattended run and an External Chat API tenant's run: refuse create_agent with an
   *  MCP tool and the routine tools on a chat routine whose agent lists one, but run MCP tools
   *  themselves (ToolRegistry.executeTool's `refuseMcpAgentsAndRoutines`). */
  refuseMcpAgentsAndRoutines?: boolean
  /** Live chat only, and only when its caller may run the Python sandbox (chat-routes.ts runGeneration): runs
   *  run_python. Without it run_python is refused before its policy is read, as is any run_python a caller with
   *  nobody to ask (`interactive` false) gets: every run must be seen before it starts (GitHub #52). */
  sandbox?: SandboxTurn
  /** Tools that exist for this chat turn only (GitHub #341). A call naming one runs it, after the same policy, deny,
   *  ask and timeout handling as every other tool. A call to a turn-only tool this turn lacks is refused before its
   *  policy (ToolRegistry.refusalBeforePolicy). */
  turnTools?: TurnTool[]
  /** The reply's text written before this call, handed to a turn tool with the call. */
  replyText?: string
  /** Told just before a call of a turn tool that shows not run (not-run-tool.ts) starts waiting for its approval, so
   *  the reply stores the call before the bar shows and a turn that ends meanwhile keeps it (MGCH-C-091). */
  beforeApprovalWait?: () => void
}): Promise<{ result: string; error?: string; files?: string[]; outputs?: ToolOutput[]; notKept?: string[]; settle?: () => Promise<TurnToolSettled>; notRun?: NotRunReason }> {
  const { tools, sink, convId, id, name, args, globalPolicies, convOverrides, signal, interactive, agentAllowedTools, autoAllowAll } = params

  // Refused before its policy is read: an 'ask' would put the approval to a caller whose own
  // approval could not run it (and the approve route refuses it to them), leaving the turn waiting.
  if (params.refuseMcp && isMcpToolName(name)) {
    const result = await tools.executeTool({ id, name, args }, params.isCodeAuthorized ?? false, { refuseMcp: true })
    await sink({ event: 'tool_call', data: { id, name, args, status: 'done', result } })
    return { result }
  }

  const refused = name === RUN_PYTHON && !params.sandbox ? RUN_PYTHON_UNAVAILABLE : interactive ? null : unattendedRefusal(name)
  if (refused !== null) {
    await sink({ event: 'tool_call', data: { id, name, args, status: 'done', result: refused } })
    return { result: refused }
  }

  const turnTool = params.turnTools?.find((t) => t.name === name)
  const refusedBeforePolicy = turnTool ? undefined : ToolRegistry.refusalBeforePolicy(name)
  if (refusedBeforePolicy) {
    await sink({ event: 'tool_call', data: { id, name, args, status: 'done', result: refusedBeforePolicy } })
    return { result: refusedBeforePolicy }
  }

  // A tool that shows calls it never ran as not run (the generate tools) reports how each ended at the gate.
  const notRunTool = showsNotRun(turnTool) ? turnTool : undefined
  const turnCall: TurnToolCall = { id, replyText: params.replyText ?? '' }
  const notRun = (tool: NotRunTurnTool, reason: NotRunReason, result: string) => answerNotRun(sink, tool, { id, name, args }, turnCall, reason, result)
  const withheld = notRunTool?.withheldResult() ?? null
  if (notRunTool && withheld !== null) return notRun(notRunTool, 'declined', withheld)

  const policy = resolveToolPolicy(name, globalPolicies, convOverrides, autoAllowAll)

  if (policy === 'deny') {
    const result = 'Blocked: this tool is set to Deny in Tool Permissions settings.'
    await sink({ event: 'tool_call', data: { id, name, args, status: 'done', result } })
    return { result }
  }

  let cameFromApprovedAsk = false

  if (policy === 'ask') {
    if (!interactive) {
      if (agentAllowedTools?.includes(name)) {
        cameFromApprovedAsk = true
      } else {
        const result = "Blocked: this tool requires interactive approval, which is not available for background agent runs. Add it to this agent's allowed tools, or set it to Allow in Settings → Tools & safety → Tool permissions."
        await sink({ event: 'tool_call', data: { id, name, args, status: 'done', result } })
        return { result }
      }
    } else {
      const budget = params.approvalBudget ?? newApprovalWaitBudget()
      budget.minutes ??= params.approvalWaitMinutes ?? 0
      const waitMinutes = budget.minutes
      const leftMs = waitMinutes > 0 ? waitMinutes * 60_000 - budget.waitedMs : 0
      if (budget.timedOut || (waitMinutes > 0 && leftMs <= 0)) {
        // The reply's wait has run out: answered at once, as the call nobody answered was.
        budget.timedOut = true
        const result = approvalTimeoutResult(waitMinutes)
        if (notRunTool) return notRun(notRunTool, 'expired', result)
        await sink({ event: 'tool_call', data: { id, name, args, status: 'done', result } })
        return { result }
      }
      if (notRunTool) {
        params.beforeApprovalWait?.()
        notRunTool.awaitingApproval(turnCall)
      }
      await sink({ event: 'tool_call', data: { id, name, args, status: 'awaiting_approval' } })
      const waitStarted = Date.now()
      params.onApprovalWait?.(true)
      let decision: 'allow' | 'deny' | 'timeout'
      try {
        decision = await waitForToolApproval(`${convId}:${id}`, signal, name, leftMs)
      } finally {
        budget.waitedMs += Date.now() - waitStarted
        params.onApprovalWait?.(false)
      }
      if (decision === 'timeout') {
        // Recorded like a deny (the model reads it as the call's result and the turn goes on),
        // in words that say no one answered: a Stop while waiting stays "Denied by user.".
        budget.timedOut = true
        const result = approvalTimeoutResult(waitMinutes)
        if (notRunTool) return notRun(notRunTool, 'expired', result)
        await sink({ event: 'tool_call', data: { id, name, args, status: 'done', result } })
        return { result }
      }
      if (decision === 'deny') {
        const result = 'Denied by user.'
        // The gate answers a deny when the turn ends while the call waits (a Stop, an error, the daemon stopping).
        if (notRunTool) return notRun(notRunTool, signal.aborted ? 'stopped' : 'declined', result)
        await sink({ event: 'tool_call', data: { id, name, args, status: 'done', result } })
        return { result }
      }
      cameFromApprovedAsk = true
    }
  }

  // policy === 'allow', or fell through from an approved 'ask'.
  if (!cameFromApprovedAsk) {
    await sink({ event: 'tool_call', data: { id, name, args, status: 'pending' } })
  }

  let result = ''
  let error: string | undefined
  let files: string[] | undefined
  let outputs: ToolOutput[] | undefined
  let notKept: string[] | undefined
  let settle: (() => Promise<TurnToolSettled>) | undefined
  try {
    if (turnTool) {
      const ran = await turnTool.run(args, signal, turnCall)
      result = ran.result
      error = ran.error
      settle = ran.settle
    } else if (name === RUN_PYTHON && params.sandbox) {
      // Reached only through an approved 'ask' (resolveToolPolicy never allows it outright).
      const ran = await params.sandbox.run(args, signal)
      result = ran.result
      if (ran.files.length) files = ran.files
      if (ran.outputs?.length) outputs = ran.outputs
      if (ran.notKept?.length) notKept = ran.notKept
    } else {
      const call: ToolCall = { id, name, args }
      result = await tools.executeTool(call, params.isCodeAuthorized ?? false, { refuseMcp: params.refuseMcp, refuseMcpAgentsAndRoutines: params.refuseMcpAgentsAndRoutines })
    }
  } catch (e) {
    error = (e as Error).message
    result = `Error: ${error}`
  }

  // A parked call (a generate call waiting on its job) is announced done by the turn once it settles.
  if (settle) return { result, error, settle }
  await sink({ event: 'tool_call', data: { id, name, args, status: error ? 'error' : 'done', result, ...(files ? { files } : {}), ...(outputs ? { outputs } : {}), ...(notKept ? { notKept } : {}) } })
  return { result, error, files, outputs, notKept }
}

/** A call of a tool that shows not run ended at the gate without running: the tool is told, and the call's row reads
 *  not run for `reason`, never done (MGCH-C-090). The result the model reads is the gate's own text. */
async function answerNotRun(
  sink: ToolCallSink,
  tool: NotRunTurnTool,
  frame: { id: string; name: string; args: Record<string, unknown> },
  call: TurnToolCall,
  reason: NotRunReason,
  result: string,
): Promise<{ result: string; notRun: NotRunReason }> {
  tool.notRun(call, reason)
  await sink({ event: 'tool_call', data: { ...frame, status: 'not_run', notRun: reason, result } })
  return { result, notRun: reason }
}
