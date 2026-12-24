// A chat turn's generation: the engine call(s), the tool loop and the one write-back that persists the reply
// (generation-core.ts), wired to a chat's store, approvals, sandbox and tools, then the reply's title and memory side
// calls. Shared by every chat turn (send, continue, the held path).
import { saveSkillFromConversation } from '../agents/skill-jobs'
import { CHAT_APPROVAL_WAIT_MINUTES } from '../config/config-bounds'
import type { Deps } from '../deps'
import type { MediaCredential } from '../media/domain/access'
import { isSandboxEnabled } from '../sandbox/gate'
import { resultBudget, type SandboxTurn, sandboxTurn } from '../sandbox/run-python'
import type { TurnTool } from '../tools/turn-tool'
import { autoTitle } from './auto-title'
import type { EngineMessage } from './chat-compaction'
import type { ChatUpstream } from './chat-upstream'
import type { Conversation, Message, ToolCallRecord } from './db'
import type { EmitSink } from './emit-sink'
import { folderFilesTurnTool } from './folder-files/folder-files-tool'
import { type GenerationPersistence, runGenerationCore } from './generation-core'
import { cutReplyToHeard } from './heard-text-cut'
import { resolveChatUpstreamAfterHold } from './held-chat-model'
import { chatMediaTurn } from './media/chat-media-hooks'
import { extractMemoryFacts } from './memory'
import type { ReasoningEffort } from './reasoning-effort'

export interface GenerationCtx {
  convId: string
  conv: Conversation
  engineMessages: EngineMessage[]
  assistantMsg: Message
  /** Where this turn generates: the local engine, or a linked host. `upstream.remote` is the single test for "another
   *  machine did the work", which every local ledger branches on. */
  upstream: ChatUpstream
  ac: AbortController
  /** Reasoning token budget: -1 unlimited, 0 thinking off, N>0 a sampler-enforced cap. */
  thinkingBudget: number
  /** Qwen's chat-template reasoning_effort; undefined sends no field. */
  reasoningEffort: ReasoningEffort | undefined
  /** Auto-memory: the just-typed user text (never documents, attachments or tool output). Unset on a continue. */
  userText?: string
  /** Regenerate: the reply this turn set aside, shown again when the turn produces nothing (restoreSetAside). */
  replacedId?: string
  /** Save & Resend: the question version set aside with its tail (`from`) and the new version answered (`to`). */
  edited?: { from: string; to: string }
  /** Whether this request's caller cleared the code-execution bar (host-local or a valid API key), decided by the
   *  route from its request through the code-routine decision (send-turn/code-routine-decision.ts) and carried here,
   *  as this function takes no request. Read for code-flavor routines, save_skill, MCP server tools and run_python. */
  isCodeAuthorized: boolean
  /** A hands-free cascade turn (ADR-501, ADR-502): its reply is marked `stats.voice` and its title and memory calls
   *  are held until the run goes quiet. */
  voiceTurn?: boolean
  /** The `model` the request named: a voice turn's held side work resolves where to run from it again (OR-12). */
  requestedModel?: string
  /** The credential the turn was sent with, for its generate tools (MGCH-C-001.5). */
  mediaCredential?: MediaCredential
}

/** The whole generation turn. Exported so tests can drive it with a sink of their own: the persistence invariant it
 *  owns (GitHub #177: output survives a failing sink, an engine that dies mid-stream, and a Stop) is not reachable
 *  through the route, whose sink is the turn's run, which never fails. */
export async function runGeneration(d: Deps, emit: EmitSink, ctx: GenerationCtx): Promise<void> {
  const { convId, conv, assistantMsg, upstream, ac } = ctx
  const media = chatMediaTurn(d, { convId, replyId: assistantMsg.id, credential: ctx.mediaCredential, emit, requestedModel: ctx.requestedModel, signal: ac.signal })
  // A chat conversation turn: on an engine with a short default reply length it asks for one that fills the context.
  const outcome = await runGenerationCore(d, { ...ctx, replyLength: 'fillContext' }, {
    sink: emit,
    onGenerationPark: (parked) => d.chatTurns.setGenerationPark(ac, parked, !upstream.remote),
    resumeAfterParking: media.resume,
    persistence: replyPersistence(d, ctx),
    approval: {
      ...approvalPolicy(d, ctx),
      sandbox: chatSandbox(d, convId, assistantMsg.id, ctx.isCodeAuthorized),
      turnTools: [chatFolderFilesTool(d, conv, upstream), ...media.tools].filter(isTurnTool),
    },
    onSettled: () => d.chatTurns.release(convId, ac),
    onSaveSkill: () => saveSkillFromConversation(d, convId),
  }).finally(media.close)
  // The placeholder is gone and the old reply back (restoreUnproduced): nothing to title or remember.
  if (outcome.restored || outcome.aborted) return
  queueSideCalls(d, ctx, outcome.content)
}

/** The reply row names the images its run_python calls handed back (ToolCallRecord.files): the attachment janitor
 *  keeps only files some row's attachments name, so a deleted reply or chat frees them (GitHub #52). */
function withFiles<R extends { toolCalls: ToolCallRecord[] }>(reply: R): R | (R & { attachments: string[] }) {
  const files = reply.toolCalls.flatMap((t) => t.files ?? [])
  return files.length ? { ...reply, attachments: files } : reply
}

function replyPersistence(d: Deps, ctx: GenerationCtx): GenerationPersistence {
  const { db } = d
  const { convId, assistantMsg, ac } = ctx
  return {
    saveProgress: (reply) => {
      db.updateMessage(assistantMsg.id, withFiles(reply))
    },
    trackProgressSave: (save) => {
      d.chatTurns.addReplySave(save, ac)
      return () => d.chatTurns.removeReplySave(save)
    },
    restoreUnproduced: () => restoreSetAside(db, ctx),
    finalize: ({ endedWithoutText, ...saved }) => {
      // A heard note lands before this line (cut here) or after it, onto the saved row (POST …/heard cuts it).
      // Nothing awaits between the two, so none is lost (ADR-486 PG-4).
      const { chars: heardChars } = d.chatTurns.finishReply(assistantMsg.id)
      let reply = heardChars !== undefined ? cutReplyToHeard(saved, heardChars) : saved
      // Marked for latency analysis (ADR-501 d5).
      if (ctx.voiceTurn) reply = { ...reply, stats: { ...reply.stats, voice: true } }
      // CHEF-C-115: no visible text and no generation part (whose media are the answer, MGCH-C-008) is no answer.
      if (endedWithoutText && !holdsGenerationPart(db, assistantMsg.id)) {
        reply = { ...reply, stats: { ...reply.stats, noAnswer: true } }
        console.log(`[chat] turn ended with no answer conv=${convId} message=${assistantMsg.id}`)
      }
      db.updateMessage(assistantMsg.id, withFiles(reply))
      db.touchConversation(convId)
      return db.getMessage(assistantMsg.id)!
    },
  }
}

function holdsGenerationPart(db: Deps['db'], replyId: string): boolean {
  return (db.getMessage(replyId)?.generationParts?.length ?? 0) > 0
}

/** Live foreground chat gets the real approval gate: an 'ask'-policy tool prompts the user and waits for POST
 *  .../tool-calls/:toolCallId/approve. */
function approvalPolicy(d: Deps, ctx: GenerationCtx) {
  return {
    interactive: true,
    // Re-read fresh on every iteration, so a same-turn repeat tool call sees an "Allow for this chat" just made.
    convOverrides: () => d.db.getToolOverrides(ctx.convId),
    // How long the reply waits for its answers (Settings → Tool permissions), shared by its calls: a reply whose calls
    // nobody answers then goes on as after a deny instead of holding the chat.
    approvalWaitMinutes: () => d.store.snapshot().tools.chatApprovalWaitMinutes ?? CHAT_APPROVAL_WAIT_MINUTES.default,
    // Parked on the approval meanwhile: the activity probe lists the chat as waiting. A remote turn's wait is not
    // this machine's engine work.
    onApprovalWait: (waiting: boolean) => {
      d.chatTurns.setApprovalWait(ctx.ac, waiting, !ctx.upstream.remote)
    },
    // The route's per-request trust decision, never a hardcoded true.
    isCodeAuthorized: ctx.isCodeAuthorized,
    // An MCP call the model makes anyway, unoffered, is refused before any approval prompt.
    refuseMcp: !ctx.isCodeAuthorized,
  }
}

/** The reply's title (a chat still called "New chat") and memory (the just-typed text, when Memory is unlocked in
 *  Experimental and turned on) side calls, staggered so the two do not reach the engine on the same tick. */
function queueSideCalls(d: Deps, ctx: GenerationCtx, reply: string): void {
  const { daemon } = d.store.snapshot()
  const voice = { voice: ctx.voiceTurn }
  if (ctx.conv.title === 'New chat' && daemon.autoGenerateTitles) {
    const titleCall = sideWorkCall(d, ctx, (upstream) => autoTitle(d, ctx.convId, ctx.engineMessages, reply, upstream), stillUntitled)
    d.chatTurns.afterReplyCall(ctx.convId, 1000, titleCall, { ...voice, kind: 'title' })
  }
  const userText = ctx.userText
  if (userText && daemon.experimental.memory && daemon.autoMemoryEnabled) {
    const memoryCall = sideWorkCall(d, ctx, (upstream) => extractMemoryFacts(d, ctx.convId, userText, upstream))
    d.chatTurns.afterReplyCall(ctx.convId, 1500, memoryCall, { ...voice, kind: 'memory' })
  }
}

type StillWanted = (conv: Conversation) => boolean

const stillUntitled: StillWanted = (conv) => conv.title === 'New chat'

/** A reply's title or memory call. A typed turn's runs on the turn's own upstream. A voice turn's is held until the run
 *  goes quiet, and the engine may have been stopped or swapped meanwhile (OR-12): it runs against the upstream the
 *  turn's model resolves to then, or is skipped when that fails. It is skipped too when the chat was deleted during
 *  the hold, or no longer wants it (`stillWanted`): a run of N voice turns queues N titles, and only the first is
 *  needed. */
function sideWorkCall(d: Deps, ctx: GenerationCtx, call: (upstream: ChatUpstream) => Promise<void>, stillWanted: StillWanted = () => true): () => Promise<void> {
  if (!ctx.voiceTurn) return () => call(ctx.upstream)
  const isWanted = () => {
    const conv = d.db.getConversation(ctx.convId)
    return !!conv && stillWanted(conv)
  }
  return async () => {
    if (!isWanted()) return
    // Due while the chat model is out for media generation, it waits for the model rather than being skipped.
    const { resolved, hold } = await resolveChatUpstreamAfterHold(d, ctx.requestedModel)
    if (resolved.ok && (!hold || isWanted())) await call(resolved.upstream)
  }
}

/** This turn's Python sandbox (GitHub #52), or undefined when run_python must not be offered: the sandbox is off or
 *  not installed, or the caller may not act on the host (`isCodeAuthorized`, the bar adding an MCP server is held
 *  to): sandboxed code runs on this machine. */
function chatSandbox(d: Deps, convId: string, assistantId: string, isCodeAuthorized: boolean): SandboxTurn | undefined {
  if (!isCodeAuthorized || !d.sandbox || !isSandboxEnabled(d) || !d.sandboxRuntime?.view().installed) return undefined
  return sandboxTurn({
    convId,
    manager: d.sandbox,
    store: d.db.attachments,
    // The chat's active rows before this turn's placeholder, read at the call: the files every user message attached,
    // and where the last run_python call was.
    history: () => {
      const msgs = d.db.getMessages(convId)
      const at = msgs.findIndex((m) => m.id === assistantId)
      return msgs.slice(0, at < 0 ? msgs.length : at)
    },
    // A run's result is sized to the loaded model's context, which a fixed cap did not fit.
    resultChars: () => resultBudget(d.manager.status().model?.ctx),
  })
}

/** A linked host's default load profile caps context here (models/profile.ts), and the link advertises only the
 *  model's native ceiling, not what it loaded with. */
const REMOTE_CTX_ASSUMED = 8192

/** This turn's read_folder_file (GitHub #341), or undefined when the chat is in no folder. A local turn's read is sized
 *  to the local engine's loaded context, read at the call; a Turbo Link turn's to the host model's advertised native
 *  context capped at REMOTE_CTX_ASSUMED, since the host may have loaded it far below that ceiling. */
function chatFolderFilesTool(d: Deps, conv: Conversation, upstream: ChatUpstream): TurnTool | undefined {
  if (!conv.folderId) return undefined
  return folderFilesTurnTool({
    service: d.folderFiles,
    folder: d.db.getFolder(conv.folderId),
    budgetChars: () => resultBudget(upstream.remote ? Math.min(upstream.ctxMax, REMOTE_CTX_ASSUMED) : d.manager.status().model?.ctx),
  })
}

function isTurnTool(tool: TurnTool | undefined): tool is TurnTool {
  return tool !== undefined
}

/** Shows again what a continue set aside when its turn produced nothing (no text, reasoning or tool call): the engine
 *  or a linked host can still refuse the turn after the set-aside (an HTTP error, a fetch that throws, an error chunk).
 *  Regenerate (`replacedId`): the empty placeholder is deleted and the old reply shown again. Save & Resend (`edited`):
 *  the placeholder and the new question version are deleted and the old version and its tail shown again. Only while
 *  the rows are as this turn left them (a DELETE of either during the turn stands). Before the error is sent, so the
 *  client's refetch already sees it. Never throws: the core's catch calls it, where nothing may. */
export function restoreSetAside(db: Deps['db'], ctx: Pick<GenerationCtx, 'assistantMsg' | 'replacedId' | 'edited'>): boolean {
  if (!ctx.replacedId && !ctx.edited) return false
  try {
    const placeholder = db.getMessage(ctx.assistantMsg.id)
    if (!placeholder?.isActive) return false
    return ctx.edited ? restoreEdited(db, ctx.assistantMsg.id, ctx.edited) : restoreReplaced(db, placeholder, ctx.replacedId!)
  } catch {
    return false // rolled back: the turn ends as before, its empty reply shown
  }
}

function restoreEdited(db: Deps['db'], placeholderId: string, edited: { from: string; to: string }): boolean {
  const from = db.getMessage(edited.from)
  const to = db.getMessage(edited.to)
  const group = from?.variantGroup
  if (!group || from.isActive || !to?.isActive || to.variantGroup !== group) return false
  db.transaction(() => {
    db.deleteMessage(placeholderId)
    db.deleteMessage(to.id)
    db.restoreTail(from.id)
    db.setActiveVariant(group, from.id)
  })
  return true
}

function restoreReplaced(db: Deps['db'], placeholder: Message, replacedId: string): boolean {
  const replaced = db.getMessage(replacedId)
  const group = replaced?.variantGroup
  if (!group || placeholder.variantGroup !== group) return false
  db.transaction(() => {
    db.deleteMessage(placeholder.id)
    db.setActiveVariant(group, replaced.id)
  })
  return true
}
