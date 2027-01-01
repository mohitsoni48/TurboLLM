import type { GenerationPart, PartAddedFrame, PartDoneFrame, WaitingFrame } from '../media/chat/generation-types'

import type { NotRunReason, ToolOutput } from '@contract/chat'

export interface MessageStats {
  promptTokens: number
  promptMs: number
  promptTps: number
  cachedTokens: number
  genTokens: number
  genMs: number
  tps: number
  ttftMs: number
  totalMs: number
  thinkMs: number
  ctxUsed: number
  ctxMax: number
  model: string
  aborted: boolean
  /** How much of a spoken reply its listener heard before interrupting it; the reply was cut to that. */
  heardMs?: number
  /** A cascade voice reply the user stopped or talked over: it was cut to what was heard. */
  interrupted?: boolean
  /** How many Markdown characters of that reply were heard. */
  heardChars?: number
  /** The reply answered a spoken turn of a hands-free conversation (ADR-501, ADR-502). */
  voice?: boolean
  /** Why the turn ended without a reply, as the daemon kept it (a failed reload after media generation, MGCH-C-053). */
  error?: string
  /** The turn ended on its own with no visible text and no generation part (CHEF-C-115): the reply shows
   *  string:chef.reply.empty where its text would be. */
  noAnswer?: boolean
}

/** A file a run_python call handed back (GitHub #52): the daemon's own declaration, so the two cannot drift. */
export type { ToolOutput }

export interface ToolCallRecord {
  id: string
  name: string
  args: Record<string, unknown>
  result?: string
  error?: string
  /** run_python only (GitHub #52): the files the run handed back (images and downloads), as attachment references. */
  files?: string[]
  /** run_python only: each of `files` with the name the code gave it. */
  outputs?: ToolOutput[]
  /** run_python only: the files the run made that were not kept, the chat's files having reached their limit. */
  notKept?: string[]
  /** Code mode only (pi's edit tool result) — a unified diff of the change, when the
   *  backend forwards one. Not currently persisted across a page reload; present only
   *  on records read straight off the live SSE stream. */
  diff?: string
  patch?: string
  firstChangedLine?: number
  /** A generate call that never ran (MGCH-C-090, MGCH-C-091): why. */
  notRun?: NotRunReason
}

export type { NotRunReason }

export interface LiveToolCall {
  id: string
  name: string
  args: Record<string, unknown>
  /** `not_run`: a generate call that ended at the approval gate without running (`notRun` says why). */
  status: 'pending' | 'done' | 'error' | 'awaiting_approval' | 'not_run'
  notRun?: NotRunReason
  result?: string
  /** run_python only: the files the run handed back (images and downloads), as attachment references. */
  files?: string[]
  /** run_python only: each of `files` with the name the code gave it. */
  outputs?: ToolOutput[]
  /** run_python only: the files the run made that were not kept, the chat's files having reached their limit. */
  notKept?: string[]
  /** Code mode only — pi edit tool's real diff/patch output, carried on the terminal
   *  tool_call SSE event (see turbollm/src/code/code-session.ts's tool_result hook). */
  diff?: string
  patch?: string
  firstChangedLine?: number
  /** Code mode only (Phase 2, ADR-250) — the latest CUMULATIVE live-output snapshot from a
   *  `tool_progress` SSE frame while the tool is still running (bash streams its stdout; edit
   *  doesn't). Shown streaming in the tool card until the terminal `result` supersedes it. */
  partial?: string
}

/** Tool-call approval gate policy (mirrors turbollm/src/tools/tool-policy.ts). */
export type ToolPolicy = 'ask' | 'allow' | 'deny'

/** F-021: a single ranked research result from the retrieval service. */
export interface ResearchSource {
  url: string
  title: string
  passage: string
  relevanceScore: number
  freshnessSignal: 'recent' | 'dated' | 'unknown'
  domain: string
}

/** F-022: per-sentence claim verdict from the heuristic referee. */
export interface ClaimVerdict {
  sentence: string
  citedUrl?: string
  verdict: 'verified' | 'unverified' | 'uncited'
  matchedPassage?: string
}

/** F-021/F-022: research metadata attached to Research-persona messages. */
export interface ResearchMeta {
  confidence?: number
  sources?: ResearchSource[]
  refereeVerdicts?: ClaimVerdict[]
}

/** Code, item 6 (2026-07-13): an ordered text/tool-call timeline, in TRUE chronological order —
 *  lets a completed Code turn render with the same interleaving the live view already gets right,
 *  instead of a fixed "reasoning → all tool calls grouped → final text" layout. Tool blocks
 *  reference an id into this same message's `toolCalls`, mirroring db.ts's MessageTimelineBlock.
 *  Absent on messages persisted before this field existed — callers fall back to the old grouped
 *  rendering when it's missing. */
export type MessageTimelineBlock =
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string }
  /** media-generation/chat: a generation part, by its part id in this message's `generationParts`. */
  | { type: 'generation'; id: string }

export interface Message {
  id: string
  convId: string
  seq: number
  role: 'user' | 'assistant'
  content: string
  reasoning: string
  attachments: string[]
  textAttachments: string[]
  /** The words of a voice message, made by speech-to-text after the reply (ADR-485 D1). */
  transcript?: string
  toolCalls: ToolCallRecord[]
  /** Code, item 6 — see MessageTimelineBlock's own comment. */
  timeline?: MessageTimelineBlock[]
  stats: Partial<MessageStats>
  /** F-021/F-022: research metadata (confidence, sources, referee verdicts). */
  researchMeta?: ResearchMeta
  createdAt: string
  /** Chat branching (GitHub #52): shared by this message and its regenerated siblings.
   *  Null when it's never been regenerated — no branch switcher to show. */
  variantGroup: string | null
  /** Chat branching: whether this is the sibling currently shown/sent as history. */
  isActive: boolean
  /** True only when a user explicitly edited this assistant reply's text in place. */
  edited: boolean
  /** media-generation/chat: the media this reply generated or holds, one part per job (plan section 4). */
  generationParts?: GenerationPart[]
}

export interface Conversation {
  id: string
  title: string
  systemPrompt: string
  modelKey: string
  sampling: Record<string, number>
  /** Built-in TurboLLM Expert thread — its system prompt is managed server-side
   *  and hidden from the UI (spec 08 §2). */
  expertMode: boolean
  /** When set, the backend enforces a tool_choice policy on the first generation
   *  iteration. 'force_web_search' forces web_search before the model can reply. */
  toolPolicy?: string
  /** Folder this conversation is filed under (v10). null/undefined = uncategorized. */
  folderId?: string | null
  /** Skill ids enabled for this conversation (the shared SKILL.md library). Their
   *  instructions are injected into the system prompt; 'skill-creator' additionally
   *  grants the save_skill tool. Undefined/empty = a plain chat with no skills. */
  skillIds?: string[]
  /** Tool-name allow-list baked in from a custom chat Agent at creation (Customize →
   *  Agents). Undefined/empty = unrestricted (every built-in persona). */
  allowedTools?: string[]
  /** Set on a conversation a routine run made (kind chat, run by the scheduler): its tools come from that routine's agent, not from
   *  the conversation, so the chat's own agent cannot be switched. Not the chat agent (see `chatAgentId`). */
  agentId?: string
  /** The chat agent this conversation runs under (a built-in persona id or a custom agent's id), kept on the daemon so every
   *  device names the same one. Undefined on chats from before it existed: the browser's own memory is the fallback. */
  chatAgentId?: string
  /** GitHub #52: when true, past turns' reasoning is resent to the engine (not just
   *  their final answer) so the model can see its own prior thinking. On by default for
   *  new conversations; conversations from before this default flipped stay off. */
  preserveThinking: boolean
  /** Compaction (ADR-420). Undefined = never compacted. See the backend's
   *  chat-compaction.ts for the full contract — the frontend only ever reads these three,
   *  it never computes a cut itself. */
  compactionSummary?: string
  compactionUpToMessageId?: string
  compactionTokensBefore?: number
  /** When the compaction was applied. The context meter reads the last assistant message's
   *  RECORDED ctxUsed, which compaction never rewrites — comparing that message's createdAt
   *  against this is what tells a stale pre-compaction measurement apart from a real
   *  post-compaction one. */
  compactionAppliedAt?: string
  createdAt: string
  updatedAt: string
  messages?: Message[]
  /** GET /conversations/:id: the reply whose turn holds the chat now (its assistant message id), or
   *  null. Null while a manual compaction holds it (`compacting`). Set by the daemon, whichever page,
   *  tab or device started the turn. */
  runningReplyId?: string | null
  /** GET /conversations/:id: a manual compaction holds the chat. */
  compacting?: boolean
  /** GET /conversations rows: a turn holds the chat. */
  running?: boolean
}

/** A durable fact extracted from the user's own chat messages (Release 3, auto-memory). */
export interface MemoryFact {
  id: string
  factText: string
  sourceConvId?: string
  createdAt: string
}

/** A chat folder for grouping conversations in the sidebar (v10). Flat — no nesting. */
export interface Folder {
  id: string
  name: string
  sortOrder: number
  createdAt: string
  updatedAt: string
}

// SSE event payloads
export type ChatSseEvent =
  | { event: 'meta';      data: { userMessageId: string; assistantMessageId: string } }
  | { event: 'compaction'; data: { phase: 'start' | 'end' } }
  | { event: 'progress';  data: { phase: string; processed: number; total: number; pct: number; tps: number } }
  | { event: 'reasoning'; data: { delta: string } }
  | { event: 'delta';     data: { delta: string } }
  | { event: 'tool_call'; data: { id: string; name: string; args: Record<string, unknown>; status: LiveToolCall['status']; notRun?: NotRunReason; result?: string; files?: string[]; outputs?: ToolOutput[]; notKept?: string[]; diff?: string; patch?: string; firstChangedLine?: number } }
  /** A note about this turn for the user: e.g. the loaded model cannot call tools, so none were sent. */
  | { event: 'notice';    data: { message: string } }
  /** `message`: the reply as the daemon saved it (null when it was deleted meanwhile). */
  | { event: 'done';      data: { message?: Message | null } }
  | { event: 'error';     data: { code: string; message: string } }
  /** media-generation/chat (plan section 5): a generation part added to the reply, its end, the reply's parts on an
   *  attach, a job's progress (the card follows the parent's events instead), and the reply waiting for the model. */
  | { event: 'part_added'; data: PartAddedFrame }
  | { event: 'part_done'; data: PartDoneFrame }
  | { event: 'parts'; data: { parts: PartAddedFrame[] } | PartAddedFrame[] }
  | { event: 'job_progress'; data: { partId: string; jobId: string } }
  | { event: 'waiting'; data: WaitingFrame }

/** A frame of a turn's run as a page follows it (chat-api.ts followChatTurn): the daemon's frames carry their seq
 *  (the SSE `id:`), except the meta it sends a viewer attaching to a reply already under way. `reset` is
 *  followChatTurn's own: what follows replays the reply from the start of what the daemon still has, so the view
 *  starts the reply over. */
export type ChatFrame =
  | (ChatSseEvent & { seq?: number })
  | { event: 'reset'; data: Record<string, never>; seq?: undefined }
  /** A piece of a spoken reply's speech, live only: never numbered, never replayed (asked for with streamAudio or
   *  audio=1; ADR-486). */
  | { event: 'audio_chunk'; data: AudioChunkFrame; seq?: undefined }
  /** How much speech was streamed for the reply, so a page can tell it missed some. Numbered. */
  | { event: 'audio_end'; data: AudioEndFrame; seq?: number }

/** One `audio_chunk`: base64 PCM16, mono, little-endian (the daemon's chat/audio-frames.ts). */
export interface AudioChunkFrame {
  replyId: string
  index: number
  sampleRate: number
  pcm16: string
}

/** The totals `audio_end` reports for a reply's streamed speech. */
export interface AudioEndFrame {
  replyId: string
  chunks: number
  samples: number
  sampleRate: number
}
