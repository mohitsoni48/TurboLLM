import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowDown, AudioLines, Copy, Download, ImagePlus, Loader2, Mic, PanelLeft, Paperclip, Search, SendHorizontal, Share2, Shrink, SlidersHorizontal, Square, X } from 'lucide-react'
import { fetchSysInfo, forkConversation, getConversation, listMemoryFacts, reportHeard } from '../lib/chat-api'
import { extractPdfText } from '../lib/pdf-extract'
import { chatKeys, useConversation, useConversationMutations } from '../lib/chat-queries'
import { queryKeys, useBuiltinAgentOverrides, useChatAgents, useEngines, useModelActions, useModelDetail, useModels, useSettings, useShowAllEngineModels, useStatus, useSysInfo } from '../lib/queries'
import { isAndroidOs } from '../lib/platform'
import { copyToClipboard } from '../lib/clipboard'
import type { Conversation, Message } from '../lib/chat-types'
import { useChatSession } from '../lib/use-chat-session'
import { ApiError, authHeaders, downloadChatExport, getDebugSnapshot, getShareUrl, importChat, track } from '../lib/api'
import { classifyStatusError } from '../lib/connection-state'
import { useWorkspaceSidebarOpen } from '../lib/workspace-sidebar'
import { useBackableOverlay } from '../lib/use-backable-overlay'
import { Button } from '../components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import { toast } from '../components/ui/sonner'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '../components/ui/alert-dialog'
import { focusManager, useQuery, useQueryClient } from '@tanstack/react-query'
import { skillKeys, fetchSkills } from '../lib/agent-api'
import { CHAT_UNSUPPORTED_SKILLS, enabledSkillsOf, pendingSkillsFor, skillIdsForNewConversation } from '../lib/chat-skills'
import { completeMention, dismissMention, findMentionedSkillIds } from '../lib/skill-mentions'
import { ComposerSuggestions } from '../media/chat/ComposerSuggestions'
import { GenerationPanel } from '../media/chat/GenerationPanel'
import { firstImageInput, PanelOpenerProvider } from '../media/chat/panel-context'
import { useComposerCommands } from '../media/chat/useComposerCommands'
import { useGenerationPanel } from '../media/chat/useGenerationPanel'
import { useMediaAccess } from '../media/chat/useMediaAccess'
import { useMgchText } from '../media/chat/mgch-strings'
import { cn, readLastChatConvId, writeLastChatConvId } from '../lib/utils'
import { chatAddress, useChatInAddress } from '../lib/chat-address'
import { ThinkingBudgetSlider } from '../components/ThinkingBudgetSlider'
import { ReasoningEffortSelect, type ReasoningEffort } from '../components/ReasoningEffortSelect'
import { parseStoredReasoningEffort, reasoningControlOf } from '../lib/reasoning-levels'
import { MessageBubble, StreamingBubble } from './chat/MessageBubble'
import { ToolApprovalBar } from './chat/ToolApprovalBar'
import { VoiceBar } from './chat/VoiceBar'
import { PureVoiceNote } from './chat/PureVoiceNote'
import { VoiceOverlay } from './chat/voice/VoiceOverlay'
import { VoicePill } from './chat/voice/VoicePill'
import { useAnswerStepAside, useVoiceSurface } from './chat/voice/useVoiceSurface'
import { VoiceConversationStatus } from './chat/voice/VoiceStatusAnnouncer'
import { asksForSpokenReply, speaksAndHears } from '../lib/spoken-reply'
import { useVoiceInput, type ComposerClip } from './chat/useVoiceInput'
import { useConversationMode, type ConversationMode } from './chat/useConversationMode'
import { replyIsRunning } from '../lib/voice/conversation-mode'
import { sendForConversation, type ConversationSendResult } from './chat/sendForConversation'
import { routeClip, type ClipRoute } from '../lib/voice/clip-route'
import { formatClock } from '../lib/voice/pcm'
import { clipDataUrl, type VoiceClip } from '../lib/voice/recorder'
import { transcribeClip } from '../lib/voice/voice-api'
import { useVoiceStatus } from '../lib/voice/voice-queries'
import { speaker, ttsAvailable } from '../lib/voice/tts'
import { ReplyFeed, isOpenToolCall } from '../lib/voice/reply-feed'
import type { ReplyVoice } from '../lib/voice/reply-voice'
import { StreamPlayer } from '../lib/voice/stream-player'
import { readAloudOptions } from '../lib/voice/use-tts'
import { useVoiceStore } from '../stores/voice'
import { ContextMeter } from './chat/ContextMeter'
import { AgentSwitcher } from './chat/AgentSwitcher'
import { agentSwitchPatch, buildAgentConfig, conversationAfterSwitch, hardwareSection, promptLooksCustomised, skillIdsAfterSwitch } from '../lib/agent-conversation'
import { CompactionDivider } from './chat/CompactionDivider'
import { ChatFindBar } from './chat/ChatFindBar'
import { ConversationSidebar } from './chat/ConversationSidebar'
import { ChatFolderFilesPanel, FolderFilesChip } from './chat/folder-files/ChatFolderFiles'
import { readSavedSidebarWidth, SIDEBAR_MIN_W, sidebarMaxW, SidebarResizeHandle } from './chat/SidebarResizeHandle'
import { ModelLoadMenu } from '../components/ModelLoadMenu'
import { useLinks, useLinkStatus, useRemoteModels } from '../lib/link-queries'
import { describeRemoteHost, findRemoteChoice, selectModel } from '../lib/remote-models'
import { chatModelsForPicker, isChatModel } from '../lib/model-kind'
import { ModelDetailDialog } from './models/ModelDetailDialog'
import { ConversationSettingsDialog, type ConversationSettingsDraft } from './chat/ConversationSettingsDialog'
import { useUiStore } from '../stores/ui'
import { useIsDesktop } from '../lib/useIsDesktop'
import {
  getConvAgentId, getDefaultAgentId, hasExplicitDefaultAgent,
  getPersonalization, resolveAgents, setConvAgentId,
} from '../lib/personas'

// Sidebar width constants + the drag-resize handle now live in
// ./chat/SidebarResizeHandle.tsx — shared with CodeHomeScreen, which shows the
// same resizable ConversationSidebar in Code mode.

/** Fit a model name into the composer placeholder. Measured on-device: the input is 230px at the
 *  narrowest supported width (360px, minus the attach and send buttons), which holds ~31
 *  characters at 15px — so 22 for the name once "Message " is accounted for. Past that the name is
 *  cut and given a real ellipsis, since the browser won't add one to a placeholder itself.
 *  The font is proportional, so this is a budget rather than a guarantee: it's sized against real
 *  model names ("qwen2.5-0.5b-instruct" measures 210px of the 230 available), and a hypothetical
 *  22 characters of capitals would still overrun. Worth revisiting only if names like that appear. */
const PLACEHOLDER_NAME_MAX = 22
function truncateName(name: string): string {
  return name.length > PLACEHOLDER_NAME_MAX ? `${name.slice(0, PLACEHOLDER_NAME_MAX - 1)}…` : name
}

const onMac = () => /Mac/i.test(navigator.platform)

/** The daemon's own text for its 409 compaction_in_progress (chat-routes.ts), for a Save refused
 *  here before it is sent. */
const COMPACTING_MESSAGE = 'This chat is being compacted. Try again when it finishes.'

/** A spoken reply's saved clip, as the player plays it when the live audio did not all arrive: a stored reference is
 *  read from the attachment route (as AttachmentImage does), an inline one from itself. */
function fetchReplyClip(attachment: string): Promise<ArrayBuffer> {
  const url = attachment.startsWith('attachment:') ? `/api/v1/attachments/${encodeURIComponent(attachment.slice('attachment:'.length))}` : attachment
  return fetch(url, { headers: authHeaders() }).then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`status ${res.status}`))))
}

// Ctrl+F is "forward one character" in a Mac text field, so on a Mac only Cmd+F opens find.
function isFindShortcut(e: KeyboardEvent): boolean {
  // `key` is undefined on the keydown events browser autofill fires, so it cannot be assumed a string.
  if (e.shiftKey || e.altKey || e.key?.toLowerCase() !== 'f') return false
  return e.metaKey || (e.ctrlKey && !onMac())
}

export function ChatScreen({ embedded, convIdOverride }: { embedded?: boolean; convIdOverride?: string } = {}) {
  const statusQ = useStatus()
  const status = statusQ.data
  const model = status?.model
  const engineState = status?.engine.state
  const { query: settingsQ } = useSettings()

  // Route params: /chat/:convId?readonly=1
  const { convId: routeConvId } = useParams<{ convId?: string }>()
  const [searchParams] = useSearchParams()
  const readonly = searchParams.get('readonly') === '1'

  const [activeId, setActiveId] = useState<string | null>(convIdOverride ?? routeConvId ?? null)
  // Embedded mode (Routines' 3-pane layout, RoutineEditPage.tsx): there is no route param to
  // read a new value from when the caller switches which run is selected, only this prop — so
  // re-seed activeId whenever it changes. Not needed outside embedded mode: the standalone
  // /chat/:convId route unmounts and remounts a fresh ChatScreen on navigation instead (App.tsx's
  // <Routes>), which already re-runs the initial useState above.
  useEffect(() => { if (embedded && convIdOverride !== undefined) setActiveId(convIdOverride) }, [embedded, convIdOverride])
  // The router reuses this screen when its route names another chat (a link, a fork, Back to an earlier chat): that chat
  // opens. A chat picked in the sidebar changes only the address bar (chat-address.ts), never the route.
  const [routeSeen, setRouteSeen] = useState(routeConvId)
  if (!embedded && routeConvId !== routeSeen) {
    setRouteSeen(routeConvId)
    if (routeConvId) setActiveId(routeConvId)
  }
  // Remember this as the last-opened Chat conversation, so switching to Code and back
  // via the Workspace mode pill (ConversationSidebar.tsx) restores it. Skipped when embedded —
  // an embedded routine-run view is not "the chat you were in", and letting it win would make
  // switching back to Chat mode land on whatever routine run you last looked at.
  useEffect(() => { if (!embedded && activeId) writeLastChatConvId(activeId) }, [embedded, activeId])
  // And in the address, so a reload or Ctrl+R reopens it, and Back to the chat screen lands on it: replaced as a new chat
  // gets its id and as another is picked, never pushed (chat-address.ts).
  useChatInAddress(activeId, !embedded)
  // Bumped by every chat the user picks (a chat, or New chat), so a late answer to the mount's reopen read (below) does
  // not take the page back to the chat it names.
  const chatChoices = useRef(0)
  // streamFrom's async loop outlives the render that started it, so it needs the CURRENT
  // activeId (not the one closed over when the generation began) to tell whether a
  // 'done'/'error' event landed on the conversation the user is still looking at.
  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId
  const [input, setInput] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [settingsKey, setSettingsKey] = useState<string | null>(null)
  const [showScrollBtn, setShowScrollBtn] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findFocusRequest, setFindFocusRequest] = useState(0)
  const openFind = () => {
    setFindOpen(true)
    setFindFocusRequest((request) => request + 1)
  }
  // A search belongs to the chat it was typed in: leaving that chat closes it, so its text and
  // position are not carried into another conversation.
  useEffect(() => { setFindOpen(false) }, [activeId])
  const [sidebarOpen, setSidebarOpen] = useWorkspaceSidebarOpen()
  // Below md the sidebar is an off-canvas drawer, hidden until opened from the header.
  const isDesktop = useIsDesktop()
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  // QA_BUGS.md BUG-02: Android hardware/gesture back closes this drawer instead of exiting
  // the app — see the hook's own doc comment for why a plain boolean isn't enough on its own.
  useBackableOverlay(mobileSidebarOpen, () => setMobileSidebarOpen(false))
  const sidebarRef = useRef<HTMLDivElement>(null)
  const [sidebarWidth, setSidebarWidth] = useState(() => Math.min(Math.max(readSavedSidebarWidth(), SIDEBAR_MIN_W), sidebarMaxW()))
  // Voice (useVoiceInput, further down): whether what is in the composer was spoken, and the chat whose next reply
  // is to be read aloud as it streams.
  const voiceUsed = useRef(false)
  const speakNextReplyIn = useRef<string | null>(null)
  // The player of a pure-voice reply's own audio (ADR-485 D2): one per screen, made on first use and let go when the
  // screen goes (AA-3). Made again after that, so a remount (StrictMode's in development) gets a fresh one.
  const playerRef = useRef<StreamPlayer | null>(null)
  const player = useCallback((): StreamPlayer => (playerRef.current ??= new StreamPlayer({
    createContext: () => new AudioContext(),
    now: () => performance.now(),
    fetchClip: fetchReplyClip,
  })), [])
  useEffect(() => () => {
    playerRef.current?.dispose()
    playerRef.current = null
  }, [])
  // What the conversation loop hears this turn's reply through: the player for a pure-voice turn, the browser's
  // speaker otherwise. `armedFor`: the chat the player follows a reply of.
  const turnVoice = useRef<ReplyVoice>(speaker)
  const armedFor = useRef<string | null>(null)
  /** The next reply of `convId` is a pure-voice one, played by the player, its barge-in reported so the daemon cuts it to
   *  what was heard (a failed report is logged, never shown: PG-7); null, the browser's speaker as before. */
  const armPureVoice = (convId: string | null): void => {
    armedFor.current = convId
    if (convId === null) {
      turnVoice.current = speaker
      return
    }
    turnVoice.current = player()
    player().arm(convId, (replyId, heardMs) => {
      reportHeard(convId, replyId, heardMs).catch((e) => console.warn('Could not report how much of the reply was heard:', e))
    })
  }
  // `durationMs`: a voice clip's length, for its chip. Clips have file.type audio/wav and go out as `audio`.
  const [attachments, setAttachments] = useState<{ file: File; dataUrl: string; durationMs?: number }[]>([])
  // Share menu clipboard fallback (F-023)
  const [clipboardFallback, setClipboardFallback] = useState<{ text: string; title: string } | null>(null)
  // Import state (F-024)
  const importFileRef = useRef<HTMLInputElement>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [importModelMismatch, setImportModelMismatch] = useState<string | null>(null)

  // Android's untouched chat defaults: the Blank agent (below). Thinking used to start "off" there too, for every
  // model: TurboLLM's own default, not the model's, which forced thinking off for Qwen3, Gemma 4 and LFM2.5-Thinking
  // on LiteRT-LM once its thinking control reached the engine. It now starts automatic on every platform (the
  // model's own default); a user's explicit choice, per conversation or global, is kept as before.
  const sysQ = useSysInfo()
  const isAndroid = isAndroidOs(sysQ.data?.os ?? '')

  // Thinking budget — per-conversation, persisted in localStorage. -1 = no limit and nothing
  // sent (the model's own default: reasoning models think freely), 0 = off (model answers
  // directly, no reasoning generated), N>0 = a real sampler-enforced token cap
  // (thinking_budget_tokens — see chat-routes.ts). Supersedes the old on/off-only
  // `tllm.thinkingEnabled.*` toggle (ADR-042) now that the engine genuinely supports a
  // graduated budget, not just 0/-1. Reads per-conv key first; falls back to global default;
  // defaults to -1 on every platform (see comment above).
  const readThinkingBudget = (convId: string | null): number => {
    if (convId) {
      const perConv = localStorage.getItem(`tllm.thinkingBudget.${convId}`)
      if (perConv !== null) return Number(perConv)
    }
    const global = localStorage.getItem('tllm.thinkingBudget.default')
    if (global !== null) return Number(global)
    return -1
  }
  const [thinkingBudget, setThinkingBudgetState] = useState<number>(() => readThinkingBudget(null))
  const setThinkingBudget = (val: number) => {
    if (activeId) localStorage.setItem(`tllm.thinkingBudget.${activeId}`, String(val))
    setThinkingBudgetState(val)
  }

  // Reasoning effort (Qwen3.8) — same per-conv/global persistence shape as thinkingBudget
  // above, but a DIFFERENT and independent control (see ReasoningEffortSelect.tsx): only
  // shown, and only ever sent, when the loaded model's chat template actually supports it
  // (ModelEntry.reasoningEffort, computed below from loadedEntry).
  // Undefined while the user has chosen nothing: the control then rests on the model's own default.
  const readReasoningEffort = (convId: string | null): ReasoningEffort | undefined => {
    const perConv = convId ? parseStoredReasoningEffort(localStorage.getItem(`tllm.reasoningEffort.${convId}`)) : undefined
    return perConv ?? parseStoredReasoningEffort(localStorage.getItem('tllm.reasoningEffort.default'))
  }
  const [reasoningEffort, setReasoningEffortState] = useState<ReasoningEffort | undefined>(() => readReasoningEffort(null))
  const setReasoningEffort = (val: ReasoningEffort) => {
    if (activeId) localStorage.setItem(`tllm.reasoningEffort.${activeId}`, val)
    setReasoningEffortState(val)
  }

  // Agent — per-conversation, defaults to the default set in Customize → Agents (Blank on
  // Android when nothing's been explicitly set — see isAndroid comment above). A plain
  // string: besides the fixed built-in ids, a custom agent's id is an arbitrary
  // server-issued one, resolved against `allAgents` below.
  // A chat opened straight from its URL (reload, shared link) starts on its own agent, as handleSelect gives one picked in the
  // sidebar: the default would label it with an agent it never had.
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>(() => (activeId ? getConvAgentId(activeId, isAndroid) : getDefaultAgentId(isAndroid)))
  const userTouchedPersonaRef = useRef(false)
  const handlePersonaChange = (id: string) => {
    userTouchedPersonaRef.current = true
    setSelectedPersonaId(id)
  }
  // isAndroid is unknown (false) on first render — useSysInfo() hasn't answered yet — so correct a
  // still-untouched, still-fresh chat once it is known, never overriding an explicit choice.
  useEffect(() => {
    if (!isAndroid || activeId || userTouchedPersonaRef.current || hasExplicitDefaultAgent()) return
    setSelectedPersonaId((prev) => (prev === 'default' ? 'blank' : prev))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAndroid])
  const customAgentsQ = useChatAgents()
  const builtinOverridesQ = useBuiltinAgentOverrides()
  const allAgents = resolveAgents(customAgentsQ.data ?? [], builtinOverridesQ.data ?? {})
  const scrollerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const userScrolledUp = useRef(false)
  // Per-conversation scroll offsets (spec 07 §7: "Preserve scroll on conversation
  // switch"). In-memory refs by design — no re-renders, dies with the screen.
  // Absence of an entry means "was pinned at bottom". `pendingScrollRestore` carries
  // the offset captured at switch time, so the restore effect can't read a map entry
  // that the content swap's clamped scroll event may have just overwritten.
  const scrollOffsets = useRef<Record<string, number>>({})
  const pendingScrollRestore = useRef<{ id: string; top: number | null } | null>(null)
  const qc = useQueryClient()
  const mut = useConversationMutations()
  const modelsQ = useModels()
  const showAllEngineModels = useShowAllEngineModels()
  const modelActions = useModelActions()
  // A remote-access token (ADR-422) is never given config:read, so GET /api/v1/status answers it
  // 403 for good (connection-state.ts's scopedTokenLimited) and `model`/`engineState` above stay
  // unset, while the chat itself is open to it (models:use). Reading a loaded model only from
  // /status kept such a token's composer off ("Load a model to start chatting") with a model loaded
  // on the host. The model list is readable with models:use, so for that caller the first loaded
  // chat model in it stands in. Its `loaded` is wider than the engine chat answers from (the
  // primary, once running): an embedding model runs in its own slot beside a chat model (ADR-389)
  // and is skipped here, as isChatModel skips a Laya or Jev one. Not told apart: a host load still
  // starting reads loaded, and so does a model in a gateway keep-N extra slot, so with two chat
  // models loaded the first one listed is named, not always the one that answers. A send while
  // nothing runs there gets the daemon's 409 model_not_loaded, which send() answers by putting the
  // text back.
  const { scopedTokenLimited } = classifyStatusError(statusQ.isError, statusQ.error)
  const tokenModel = scopedTokenLimited ? (modelsQ.data?.models ?? []).find((m) => m.loaded && !m.embedding && isChatModel(m)) : undefined
  const loadedChatModel: { key: string; name: string } | undefined = model ?? tokenModel
  // The list polls on its own only while something is loaded or /status says a load is starting
  // (models-poll.ts), and this caller has no /status: re-read it while nothing is loaded, so a
  // model the host loads after the page opened turns the composer on without a reload. Not while
  // the tab is in the background, as the list's own poll (refetchIntervalInBackground: false).
  const listPolls = (modelsQ.data?.models ?? []).some((m) => m.loaded)
  useEffect(() => {
    if (!scopedTokenLimited || listPolls) return
    const t = setInterval(() => { if (focusManager.isFocused()) void qc.invalidateQueries({ queryKey: queryKeys.models }) }, 4000)
    return () => clearInterval(t)
  }, [scopedTokenLimited, listPolls, qc])

  // The loaded model's resolved sampling defaults, for the Thread settings sliders
  // (LoadedModel itself carries no sampling — it lives on the per-engine LoadProfile,
  // same source ModelDetailDialog reads/writes; see ADR discussion in that file).
  const enginesQ = useEngines()
  const activeEngine = enginesQ.data?.engines.find((e) => e.id === enginesQ.data?.activeEngineId)
  const modelDetailQ = useModelDetail(loadedChatModel?.key ?? null, activeEngine?.id)
  const modelSampling = modelDetailQ.data?.profile.sampling

  const convQ = useConversation(activeId)
  const conv = convQ.data
  const messages = conv?.messages ?? []
  // The streams this page follows (chat-session.ts). The daemon runs every reply, whatever page started it, so the
  // open chat follows the one it says holds it (`runningReplyId`); `convReadAt` is when the chat was last read.
  const runningReplyId = conv?.id === activeId ? conv?.runningReplyId ?? null : null
  const { session, liveByConv, recentlyCompletedIds } = useChatSession({
    activeId,
    runningReplyId,
    convReadAt: convQ.dataUpdatedAt,
    onActiveReplyDone: () => scrollToBottom(),
  })
  const live = activeId ? liveByConv[activeId] : undefined
  // A version switch on an earlier message freezes everything after it, the message being
  // edited included: its Save and Cancel leave with it, and nothing else re-enables the composer.
  useEffect(() => {
    if (editingId && conv?.messages && !conv.messages.some((m) => m.id === editingId)) setEditingId(null)
  }, [editingId, conv?.messages])

  // Skills enabled before a conversation exists yet (first message hasn't been sent).
  // Once activeId exists, conv.skillIds is the source of truth instead.
  // null = untouched, so a blank chat shows (and starts with) the skills switched on by default.
  const [pendingSkillSelection, setPendingSkillSelection] = useState<string[] | null>(null)
  const savedDefaultSkillIds = settingsQ.data?.defaultSkillIds
  const defaultSkillIds = useMemo(() => (savedDefaultSkillIds ?? []).filter((id) => !CHAT_UNSUPPORTED_SKILLS.has(id)), [savedDefaultSkillIds])
  // What an untouched empty chat shows is what a chat on the SELECTED agent would start with: the defaults for a plain chat, none for
  // Blank or an agent with a skill list of its own. A boolean dep keeps this array stable while the agents list is rebuilt per render.
  const selectedAgentHasSkillList = allAgents.find((a) => a.id === selectedPersonaId)?.skillIds !== undefined
  const untouchedPendingSkillIds = useMemo(
    () => pendingSkillsFor({ selection: null, defaults: defaultSkillIds, agentSkillIds: selectedAgentHasSkillList ? [] : undefined, isBlankAgent: selectedPersonaId === 'blank' }),
    [defaultSkillIds, selectedAgentHasSkillList, selectedPersonaId],
  )
  const pendingSkillIds = pendingSkillSelection ?? untouchedPendingSkillIds
  const setPendingSkillIds = useCallback(
    (next: string[] | ((prev: string[]) => string[])) =>
      setPendingSkillSelection((prev) => (typeof next === 'function' ? next(prev ?? untouchedPendingSkillIds) : next)),
    [untouchedPendingSkillIds],
  )
  const enabledSkillIds = enabledSkillsOf({ chatOpen: !!activeId, convSkillIds: conv?.skillIds, pending: pendingSkillIds })
  // The agent this chat runs under: the one the daemon stored with it, else this browser's memory of it (chats from before the
  // daemon kept it), else the default. Not `selectedPersonaId`, which is the empty chat's picker and is not re-seeded for every
  // way a chat can open (a routine run shown inside this screen, another device's chat).
  const chatAgentId = activeId ? (conv?.chatAgentId || getConvAgentId(activeId, isAndroid)) : selectedPersonaId
  const [switchingAgent, setSwitchingAgent] = useState(false)
  const [confirmSwitchTo, setConfirmSwitchTo] = useState<string | null>(null)
  // The latest of what a switch reads after its awaits: the handler closed over the render that started it.
  const switchRef = useRef({ activeId, live, enabledSkillIds, chatAgentId })
  switchRef.current = { activeId, live, enabledSkillIds, chatAgentId }

  // Same pattern, extended to the other Thread-settings fields (GitHub #52 follow-up):
  // lets the settings dialog be used on a blank chat screen, before a conversation
  // exists to PATCH. Folded into mut.create.mutateAsync() on first send, then reset.
  const [pendingSystemPrompt, setPendingSystemPrompt] = useState('')
  const [pendingSampling, setPendingSampling] = useState<Record<string, number>>({})
  const [pendingPreserveThinking, setPendingPreserveThinking] = useState(true)
  const draftOnChange = useCallback((patch: Partial<{
    systemPrompt: string
    sampling: Record<string, number>
    skillIds: string[]
    preserveThinking: boolean
  }>) => {
    if (patch.systemPrompt !== undefined) setPendingSystemPrompt(patch.systemPrompt)
    if (patch.sampling !== undefined) setPendingSampling(patch.sampling)
    if (patch.skillIds !== undefined) setPendingSkillIds(patch.skillIds)
    if (patch.preserveThinking !== undefined) setPendingPreserveThinking(patch.preserveThinking)
  }, [])
  // draft is undefined until a model is loaded — the settings dialog uses its presence
  // to enable/disable the trigger on a not-yet-created conversation. Memoized so its
  // identity is stable across unrelated re-renders (composer typing, etc.) — the dialog
  // resyncs its local state whenever this object changes identity.
  const hasConv = !!conv
  const modelLoaded = !!loadedChatModel
  const draft: ConversationSettingsDraft | undefined = useMemo(() => {
    if (hasConv || !modelLoaded) return undefined
    return {
      systemPrompt: pendingSystemPrompt,
      sampling: pendingSampling,
      skillIds: pendingSkillIds,
      preserveThinking: pendingPreserveThinking,
      onChange: draftOnChange,
    }
  }, [hasConv, modelLoaded, pendingSystemPrompt, pendingSampling, pendingSkillIds, pendingPreserveThinking, draftOnChange])

  // Skill picker: typing '/' (optionally followed by letters, at the START of an otherwise-empty
  // composer) or '@partial' (at the END of the text) shows the /image and /video commands and a filtered
  // skill list (useComposerCommands). Selecting a skill enables it for the conversation and completes the token.
  const skillsQ = useQuery({ queryKey: skillKeys.list(), queryFn: fetchSkills, staleTime: 30_000 })
  const pickableSkills = (skillsQ.data ?? []).filter((s) => !CHAT_UNSUPPORTED_SKILLS.has(s.id))
  const commands = useComposerCommands({ input, setInput, skills: pickableSkills, enabledSkillIds, live: !!live, onSkillChosen: (skill) => selectSkill(skill) })
  const mediaAccess = useMediaAccess()
  const generationPanel = useGenerationPanel()
  const mgchText = useMgchText()

  const selectSkill = (skill: { id: string; name: string }) => {
    setInput(commands.slash ? `/${skill.id} ` : completeMention(input, skill.id))
    setTimeout(autoResize, 0)
    if (activeId) {
      const next = Array.from(new Set([...enabledSkillIds, skill.id]))
      mut.update.mutate({ id: activeId, skillIds: next })
    } else {
      setPendingSkillIds((prev) => Array.from(new Set([...prev, skill.id])))
    }
    toast.success(`Skill enabled: ${skill.name}`)
    setTimeout(() => inputRef.current?.focus(), 0)
  }

  // Open a conversation another screen handed off (e.g. Launch Expert in Settings).
  const pendingConversationId = useUiStore((s) => s.pendingConversationId)
  const setPendingConversationId = useUiStore((s) => s.setPendingConversationId)
  useEffect(() => {
    if (!pendingConversationId) return
    handleSelect(pendingConversationId)
    setPendingConversationId(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingConversationId])

  // Only offer models the active engine can actually load (ADR-044) — GGUFs under
  // llama.cpp, safetensors under MLX/vLLM, .litertlm under LiteRT-LM — unless Settings asks for every engine's models
  // (lib/model-kind.ts listedForLoading). A model listed that way still loads only on the selected engine: its Load
  // starts there and, if that engine cannot load it, fails with the engine's own error (the load-failure banner).
  const { listed: allModels, hidden: modelsHidden } = chatModelsForPicker(modelsQ.data?.models ?? [], showAllEngineModels)
  // Turbo Link (ADR-376 §6.3): models living on other machines, grouped under their machine
  // in the picker below. Both queries fail soft (`?? []`) — a host-gated 403 or a daemon
  // with no links must leave the chat screen exactly as it was, not error it.
  const linksQ = useLinks()
  const remoteModelsQ = useRemoteModels()
  /** Turbo Link (ADR-376, final-review C-1): the qualified `<machine>/<model>` id this
   *  chat is pointed at, or null for "this machine's loaded model".
   *
   *  A remote model is NOT loaded — it is already up on the other box — so selecting one
   *  is a routing choice, not an engine action. It deliberately does not touch
   *  `modelActions.load`, which posts to the LOCAL engine loader: that aborts every
   *  in-flight generation in every conversation before it does anything else, and then
   *  either 409s or loads a completely different local model.
   *
   *  Held in the UI store, NOT in `useState`: every screen is lazily routed and unmounts
   *  on navigation, so component state made the pick silently revert to the local model as
   *  soon as the user visited another screen and came back. Still not per-conversation —
   *  the daemon holds no per-conversation model and inventing one would be a schema
   *  decision this has no mandate for — but it now outlives the screen (and a reload). */
  const remoteModelId = useUiStore((s) => s.remoteModelId)
  const setRemoteModelId = useUiStore((s) => s.setRemoteModelId)
  const remoteChoice = remoteModelId
    ? findRemoteChoice(remoteModelId, linksQ.data ?? [], remoteModelsQ.data ?? [])
    : undefined
  // A selection whose machine went offline (or whose model stopped being advertised)
  // silently stops being a selection — the same rule the catalog enforces server-side:
  // a listed-but-unusable model is worse than an absent one.
  const activeRemoteId = remoteChoice?.id ?? null
  // Stats parity (spec §5.4, final-review I-5): the HOST's own engine state, read over the
  // link and rendered from the host's own `/api/v1/status` shape. Only polled while a chat
  // is actually pointed at that machine. A soft read — a host that dropped is reported by
  // the send itself, loudly and by name, not by an error banner on the header.
  const remoteStatusQ = useLinkStatus(remoteChoice?.linkId ?? null)
  const remoteHostState = activeRemoteId
    ? (remoteStatusQ.data ? describeRemoteHost(remoteStatusQ.data) : remoteStatusQ.isError ? 'not answering' : null)
    : null
  // Gates ReasoningEffortSelect vs ThinkingBudgetSlider below — `status.model` (LoadedModel)
  // is a slim subset without capability flags, so look the full ModelEntry up by key.
  const loadedEntry = (modelsQ.data?.models ?? []).find((m) => m.key === loadedChatModel?.key)
  // The target model's reasoning control: a linked host's model by what the host advertised (nothing from a host too
  // old to), else the loaded local model's own entry.
  const { shown: loadedModelSupportsReasoningEffort, levels: reasoningLevels } = activeRemoteId
    ? reasoningControlOf(undefined, remoteChoice?.levels)
    : reasoningControlOf(loadedEntry)
  // A .litertlm on this machine: the untouched thinking budget is shown as the model's own default (Auto), which is
  // what it sends (nothing), since such a model may not think by default (ThinkingBudgetSlider); the thread settings
  // leave out what LiteRT-LM cannot do (Min P).
  const loadedOnLitertLm = !activeRemoteId && loadedEntry?.format === 'litertlm'
  // Sent only with the control shown: a level stored for this chat under a model that had the control reached the
  // next one too, which LiteRT-LM reads as thinking on or off (gateway and chat-routes map it to reasoning_effort).
  const sentReasoningEffort = loadedModelSupportsReasoningEffort ? reasoningEffort : undefined
  const turnSettings = { thinkingBudget, reasoningEffort: sentReasoningEffort, remoteModel: activeRemoteId ?? undefined }
  const modelBusy =
    modelActions.load.isPending ||
    modelActions.eject.isPending ||
    engineState === 'starting' ||
    engineState === 'stopping'

  const handleLoadModel = (key: string) => {
    // The branch itself is `selectModel` (lib/remote-models.ts) and is unit-tested there:
    // a remote row's id names another machine and must NEVER reach the local engine
    // loader, which aborts every in-flight generation before it does anything else.
    const choice = selectModel(key, linksQ.data ?? [], remoteModelsQ.data ?? [])
    if (choice.kind === 'remote') {
      setRemoteModelId(choice.id)
      return
    }
    // Picking a local model is also how the user comes BACK from a remote machine.
    setRemoteModelId(null)
    modelActions.load.mutate(
      { key: choice.key },
      { onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not load model.') },
    )
  }
  const handleEject = () => {
    // Pointed at another machine, "Eject" means "stop using it" — this machine's engine is
    // not what is serving these turns, and stopping it would be a surprising side effect.
    if (activeRemoteId) { setRemoteModelId(null); return }
    // Ejecting kills the whole engine — every in-flight generation across every
    // conversation dies with it, not just the active one.
    session.abortAll()
    modelActions.eject.mutate(undefined, {
      onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not eject model.'),
    })
  }

  // Auto-resize textarea
  const autoResize = () => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }

  // Autoscroll
  const scrollToBottom = useCallback((force = false) => {
    const el = scrollerRef.current
    if (!el) return
    if (force || !userScrolledUp.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
      setShowScrollBtn(false)
    }
  }, [])

  // Save the current conversation's scroll position into the per-conversation map.
  // At-bottom (< 80px — same threshold as the streaming pin) clears the entry, so
  // switching back to a bottom-pinned conversation lands at the bottom again.
  const saveScrollOffset = useCallback(() => {
    const el = scrollerRef.current
    const id = activeIdRef.current
    if (!el || !id) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    if (atBottom) delete scrollOffsets.current[id]
    else scrollOffsets.current[id] = el.scrollTop
  }, [])

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const handler = () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
      userScrolledUp.current = !atBottom
      setShowScrollBtn(!atBottom && !!live)
      saveScrollOffset()
    }
    el.addEventListener('scroll', handler)
    return () => el.removeEventListener('scroll', handler)
  }, [live, saveScrollOffset])

  useEffect(() => {
    if (live) scrollToBottom()
  }, [live, scrollToBottom])

  // Preserve scroll on conversation switch (spec 07 §7): once the switched-to
  // conversation's messages are in the DOM (convQ catches up to activeId a render
  // later on a cold cache), restore its saved offset — or land at the bottom when
  // none was saved. Instant jumps, not smooth: the content just appeared, and a
  // smooth scroll would race the save-on-scroll handler above.
  useEffect(() => {
    const el = scrollerRef.current
    const pending = pendingScrollRestore.current
    if (!el || !activeId || conv?.id !== activeId || pending?.id !== activeId) return
    pendingScrollRestore.current = null
    if (pending.top === null) {
      // Never visited this session, or last seen pinned at bottom → bottom, as before.
      userScrolledUp.current = false
      el.scrollTop = el.scrollHeight
      setShowScrollBtn(false)
    } else {
      el.scrollTop = pending.top
      // A restored mid-thread offset counts as "scrolled up": a stream running in
      // this conversation shows the jump-to-latest pill instead of yanking to bottom.
      const atBottom = el.scrollHeight - pending.top - el.clientHeight < 80
      userScrolledUp.current = !atBottom
      setShowScrollBtn(!atBottom && !!liveByConv[activeId])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, conv?.id])

  // Ctrl+N new chat, Ctrl+F find in chat, Esc stop. Whitelist ONLY these exact combos and
  // preventDefault solely for the ones we handle (Ctrl/Cmd+N, and Ctrl/Cmd+F while a chat is
  // open) — never for anything else, so native shortcuts like Ctrl/Cmd+C (copy) are left
  // untouched, and the browser's own find still works where there is no chat to search.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Not when embedded (Routines' run view): there is no new chat to start there, and
      // handleNew would blank the selected run's transcript until another run is picked.
      if (!embedded && (e.ctrlKey || e.metaKey) && (e.key === 'n' || e.key === 'N')) {
        e.preventDefault()
        handleNew()
        return
      }
      if (isFindShortcut(e) && activeId) {
        e.preventDefault()
        openFind()
        return
      }
      // An Escape something else already handled (Radix dialogs/menus/popovers dismiss on it
      // via preventDefault, without stopping propagation) or typed into a field (rename box,
      // inline message edit) is that thing's "close/cancel", not "stop the reply". A DISABLED
      // field still counts as "nothing": the composer is disabled while a reply is live, and
      // focus can stay on it after the Enter that sent the message.
      const inField = (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) && !e.target.disabled
      if (e.key === 'Escape' && !e.defaultPrevented && !inField && activeId && (liveByConv[activeId] || voiceReplyRuns)) pressStop()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })

  // Sync thinking budget / reasoning effort when conversation changes.
  useEffect(() => {
    setThinkingBudgetState(readThinkingBudget(activeId))
    setReasoningEffortState(readReasoningEffort(activeId))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])

  // ── Share handlers (F-023) ────────────────────────────────────────────────

  const copyText = async (text: string, successMsg: string, title: string) => {
    try {
      await copyToClipboard(text)
      toast.success(successMsg)
    } catch {
      // No copy path worked — show fallback modal with pre-selected text
      setClipboardFallback({ text, title })
    }
  }

  const handleCopyLink = async () => {
    if (!activeId) return
    try {
      const { url } = await getShareUrl(activeId)
      await copyText(url, 'Link copied', 'Share link')
    } catch {
      toast.error('Could not get share URL.')
    }
  }

  const handleCopyDebugInfo = async () => {
    if (!activeId) return
    try {
      const json = await getDebugSnapshot(activeId)
      await copyText(json, 'Debug info copied', 'Debug snapshot')
    } catch {
      toast.error('Could not get debug info.')
    }
  }

  const handleExportChat = () => {
    if (!activeId) return
    downloadChatExport(activeId).catch(() => toast.error('Could not export this chat.'))
  }

  // ── Import handler (F-024) ────────────────────────────────────────────────

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setImportError(null)
    setImportModelMismatch(null)
    let payload: unknown
    try {
      const text = await file.text()
      payload = JSON.parse(text)
    } catch {
      setImportError('Invalid file — could not parse JSON.')
      return
    }
    // Check model mismatch before importing (only applicable to object formats)
    if (!Array.isArray(payload)) {
      const exportModel = (payload as Record<string, unknown>)?.model as string | undefined
      if (exportModel) {
        const models = modelsQ.data?.models ?? []
        const found = models.some((m) => m.key === exportModel)
        if (!found) setImportModelMismatch(exportModel)
      }
    }
    try {
      const { id } = await importChat(payload)
      void qc.invalidateQueries({ queryKey: ['conversations'] })
      handleSelect(id)
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Import failed. Check the file is a valid .turbollm-chat.json or OpenAI-format JSON.'
      setImportError(msg)
    }
  }

  const handleNew = () => {
    chatChoices.current++
    saveScrollOffset()
    setActiveId(null)
    // Like handleSelect: an edit left open in the old chat would keep this one's composer
    // disabled, with no Cancel on screen to recover it.
    setEditingId(null)
    setInput('')
    setSelectedPersonaId(getDefaultAgentId(isAndroid))
    inputRef.current?.focus()
  }

  const handleSelect = (id: string) => {
    // Switching conversations must not kill an in-flight generation — only an explicit
    // Stop/Eject/delete should. The backend keeps generating and saves the result when
    // done; live state is now per-conversation (keyed by convId, not activeId), so it
    // needs no clearing here — the render layer just looks up whatever entry (if any)
    // matches the newly-active id.
    // Preserve scroll (spec 07 §7): save the outgoing conversation's offset now —
    // before the content swap clamps it — and capture the target's saved offset for
    // the restore effect to apply once the target's messages have rendered.
    chatChoices.current++
    saveScrollOffset()
    pendingScrollRestore.current = { id, top: scrollOffsets.current[id] ?? null }
    setActiveId(id)
    setEditingId(null)
    setSelectedPersonaId(getConvAgentId(id, isAndroid))
    session.acknowledgeCompleted(id)
  }

  // Switch the agent of the open conversation (GitHub #52: "change the agent once the first message has been sent").
  // An agent is baked into a chat when it is created — system prompt, tool allow-list, Research's forced web search, the
  // skills it brings — so switching rewrites those through the same buildAgentConfig that creation uses. Earlier
  // messages are untouched. Not while a reply is running: its system prompt and tools must not change under it.
  const switchAgentBlocked = readonly
    ? 'this chat is read-only'
    : embedded || convIdOverride || conv?.agentId
      ? 'a routine run keeps the agent it was set up with'
      : conv?.expertMode
        ? 'this is the built-in TurboLLM Expert thread'
        : switchingAgent
          ? 'switching…'
          : live ? 'wait for the reply to finish' : undefined

  // A chat whose system prompt was written in Thread settings (or whose agent was edited since) loses it on a switch: ask.
  const requestSwitchAgent = (agentId: string) => {
    if (switchAgentBlocked || !activeId) return
    const current = allAgents.find((a) => a.id === chatAgentId)
    if (promptLooksCustomised(conv?.systemPrompt ?? '', chatAgentId, current, getPersonalization())) setConfirmSwitchTo(agentId)
    else void handleSwitchAgent(agentId)
  }

  const handleSwitchAgent = async (agentId: string) => {
    if (!activeId || switchAgentBlocked) return
    const next = allAgents.find((a) => a.id === agentId)
    if (!next) return
    const convId = activeId
    const choicesAtStart = chatChoices.current
    setSwitchingAgent(true)
    try {
      let memoryFacts: string[] = []
      if (settingsQ.data?.autoMemoryEnabled) {
        try { memoryFacts = (await listMemoryFacts()).facts.map((f) => f.factText) } catch { /* non-fatal — proceed without memory */ }
      }
      let hardware: string | undefined
      if (agentId === 'expert') {
        try { hardware = hardwareSection(await fetchSysInfo()) } catch { /* non-fatal — proceed without hardware info */ }
      }
      // Read what may have changed during those awaits: a reply sent meanwhile, the user opening another chat, a skill picked.
      const fresh = switchRef.current
      if (fresh.activeId !== convId) return
      if (fresh.live) { toast.error('A reply started while switching. Switch the agent once it finishes.'); return }
      const previous = allAgents.find((a) => a.id === fresh.chatAgentId)
      const config = buildAgentConfig(agentId, next, getPersonalization(), { memoryFacts, hardware })
      const updated = await mut.update.mutateAsync({ id: convId, ...agentSwitchPatch(agentId, config, skillIdsAfterSwitch(fresh.enabledSkillIds, previous, config)) })
      track('chat', 'switch_agent')
      setConvAgentId(convId, agentId)
      // Show it at once: the PATCH answers with the stored chat (no messages), the refetch that follows is not needed to name the agent.
      qc.setQueryData(chatKeys.detail(convId), (old: Conversation | undefined) => (old ? conversationAfterSwitch(old, updated) : old))
      // Only follow the switch on screen if this chat is still the open one (the PATCH was awaited).
      if (chatChoices.current === choicesAtStart) setSelectedPersonaId(agentId)
      toast.success(`Agent switched to ${next.name}`)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not switch agent.')
    } finally {
      setSwitchingAgent(false)
    }
  }

  // The currently-open conversation was deleted — stop following its live generation (the
  // DELETE stopped it in the daemon) and close it (clear activeId) so we don't hold a
  // dangling reference.
  const handleActiveDeleted = (id: string) => {
    if (id !== activeId) return
    session.discard(id)
    delete scrollOffsets.current[id]
    setActiveId(null)
    setEditingId(null)
    setInput('')
    setSelectedPersonaId(getDefaultAgentId(isAndroid))
  }

  // Stop is what stops a reply now that leaving or closing the page does not: it names the reply
  // this page shows running (its stream's, or the one the daemon reports before the attach
  // lands), so a newer reply another tab or device started since is left alone. Only once the
  // daemon has answered does the page stop following it: a Stop that failed leaves the reply
  // running, and the page shows it with its Stop still there. `stopped: false` (it had ended, or
  // was stopped elsewhere) is the same for this page, with no toast.
  const pendingCreate = useRef<Promise<{ id: string }> | null>(null)
  const pendingSend = useRef<{ cancelled: boolean } | null>(null)
  /** The reply running in `convId`, as this page knows it: its stream's, or the one the daemon reported. */
  const runningReplyOf = (convId: string): string | undefined =>
    liveByConv[convId]?.assistantId ?? (conv?.id === convId ? conv.runningReplyId ?? undefined : undefined)
  const handleStop = async () => {
    // First-message setup can still be awaiting memory/hardware/create, before
    // activeId exists. Cancel that handover too, not just an established stream.
    if (pendingSend.current) pendingSend.current.cancelled = true
    speaker.stop()
    const convId = activeId
    if (!convId) return
    const replyId = runningReplyOf(convId)
    // A pure-voice reply of this chat is cut where it was heard (its barge-in report), even before its first audio.
    if (armedFor.current === convId) playerRef.current?.stop('barge-in', replyId)
    await session.stop(convId, replyId, () => mut.stop.mutateAsync({ convId, messageId: replyId }))
  }

  /** Stop, wherever it is pressed (the composer, the overlay, Esc). A reply the voice conversation owns goes to it, which
   *  cuts the reading and keeps what was heard (ADR-464); any other stream, a typed reply in the mode included, is stopped
   *  here (ADR-212: a Stop is never swallowed). */
  const pressStop = (): void => {
    const conv = conversationRef.current
    if (!conv?.active || !replyIsRunning(conv.phase)) {
      void handleStop()
      return
    }
    conv.emit({ type: 'stop-pressed' })
    // While the loop only reads its reply, its stream is over: a stream live now is a reply typed meanwhile, which the
    // same Stop ends too (verify N-1).
    if (conv.phase === 'speaking' && activeId && liveByConv[activeId]) void handleStop()
  }

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    // Reset before any read, so the same file can be picked again: an input keeps its value, and
    // picking an unchanged value fires no change event. This ran after every read had worked, so
    // a PDF pdf.js could not open (damaged, password-protected) skipped it, and its rejection
    // dropped the whole pick with nothing on screen. Each file that cannot be read now says so and
    // the rest of the pick is attached.
    e.target.value = ''
    const loaded = await Promise.all(files.map(async (file) => {
      const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
      try {
        if (isPdf) {
          // PDFs are binary — extract real text client-side instead of reading raw bytes as text.
          const text = await extractPdfText(file)
          return { file, dataUrl: text }
        }
        const dataUrl = await new Promise<string>((res, rej) => {
          const r = new FileReader()
          r.onload = () => res(r.result as string)
          r.onerror = () => rej(r.error)
          // An audio file goes out as a voice clip (send), which is a data URL like an image, not the file's text.
          if (file.type.startsWith('image/') || file.type.startsWith('audio/')) r.readAsDataURL(file)
          else r.readAsText(file)
        })
        return { file, dataUrl }
      } catch {
        toast.error(isPdf ? `Could not read the PDF ${file.name}. It may be damaged or password-protected.` : `Could not read ${file.name}.`)
        return null
      }
    }))
    const read = loaded.filter((a): a is NonNullable<typeof a> => a !== null)
    if (read.length) setAttachments((prev) => [...prev, ...read])
  }

  // Manual compaction (ADR-420), the header button AND `/compact` (below) both dispatch
  // through here — one trigger, one in-flight state (`mut.compact.isPending`), so the
  // composer disable/banner and the button's own disabled state can never disagree about
  // whether a compaction is running.
  const runCompact = () => {
    if (!activeId || mut.compact.isPending) return
    track('chat', 'manual_compact')
    mut.compact.mutate({ convId: activeId, model: activeRemoteId ?? undefined }, { onError: () => toast.error('Could not compact this conversation.') })
  }
  // A manual compaction holds this chat's in-flight slot on the daemon (POST /compact) for up to
  // two minutes, and it refuses Regenerate, a version switch and an edit's Save meanwhile. Only the
  // composer was held back: those stayed clickable, and each click toasted the refusal over a chat
  // showing the Compacting banner and no Stop. Treated like `live` for them. Scoped to the chat
  // being compacted, as the daemon's refusal is: another chat opened meanwhile takes all of it.
  // A manual compaction started from another tab or device, or before this page was opened, is the
  // daemon's to report (GET /conversations/:id `compacting`).
  const compactingHere = !!activeId && ((mut.compact.isPending && mut.compact.variables?.convId === activeId) || (conv?.id === activeId && !!conv.compacting))

  // A page opened on the chat screen with no chat named (Android always loads `/`, which lands on
  // /workspace/chat) opens the chat this page last showed, when the daemon says a reply of it still
  // runs: closing the app mid-reply lands back on that reply, live, rather than on a blank chat.
  // Otherwise it opens blank, as before. New chat leaves that key as it is (the Workspace Chat tab
  // reads it the same way), so a blank chat left while the previous chat's reply runs comes back as
  // that chat, for as long as the reply runs. Not once the user has picked a chat or New chat while
  // the read was on its way: its late answer took the page back to the chat it named.
  useEffect(() => {
    if (embedded || convIdOverride || routeConvId || activeIdRef.current) return
    const last = readLastChatConvId()
    if (!last) return
    let cancelled = false
    const choice = chatChoices.current
    getConversation(last).then((c) => {
      if (cancelled || activeIdRef.current || chatChoices.current !== choice || !c.runningReplyId) return
      qc.setQueryData(chatKeys.detail(c.id), c)
      handleSelect(c.id)
    }, () => { /* gone, or unreadable: stay on a blank chat */ })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // `overrideAttachments`: what a voice message sends when it goes out the moment it is recorded, before the
  // attachment state it was added to has rendered. `spokenText`: the text is what the hands-free loop transcribed.
  const send = async (overrideInput?: string, overrideAttachments?: typeof attachments, opts?: { spokenText?: boolean }): Promise<ConversationSendResult> => {
    const draftText = overrideInput ?? input
    const rawText = draftText.trim()
    const outgoing = overrideAttachments ?? attachments
    if (!rawText && outgoing.length === 0) return { started: false, aborted: false }
    // A leading /image or /video is a forced generation (MGCH-C-010): checked here, sent with no chat model needed.
    const forced = commands.forcedCommand(rawText)
    if (forced && !commands.check(rawText, outgoing.filter((a) => a.file.type.startsWith('image/')).length)) return { started: false, aborted: false }
    if (live) {
      // Voice input may arrive after a reply became live. Keep the spoken text or
      // clip in the composer instead of dropping it without an explanation.
      setInput(draftText)
      setAttachments(outgoing)
      toast.error('Wait for the current reply to finish, or stop it before sending.', { duration: Infinity, closeButton: true })
      return { started: false, aborted: false }
    }
    if (!ready && !forced) { toast.error('Load a model first.'); return { started: false, aborted: false } }

    // `/compact` — a composer command, not a real turn: it never reaches the engine as a
    // message, it just runs the same manual-compaction call as the header button (mirrors
    // Code's own `/compact`, lib/code-commands.ts — no argument here, unlike Code's optional
    // focus instructions, since chat's compaction has no such concept to pass one to).
    if (/^\/compact\s*$/i.test(rawText)) {
      setInput('')
      setTimeout(autoResize, 0)
      runCompact()
      return { started: false, aborted: false }
    }

    // A message that starts with '/skill-id' enables that skill for this send — no matter
    // how the token got there (picker click, Tab-complete, or just typed/pasted) — and the
    // literal token is stripped before it reaches the model (the skill's own instructions
    // may define a different natural-language trigger, e.g. "wan <url>" not "/wan <url>").
    const skillMatch = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/.exec(rawText)
    const matchedSkill = skillMatch && !forced ? pickableSkills.find((s) => s.id === skillMatch[1]) : undefined
    const text = matchedSkill ? (skillMatch?.[2] ?? '').trim() : rawText
    // '@skill-id' anywhere in the message turns that skill on too, and stays in the text as the user wrote it.
    const mentionedSkillIds = forced ? [] : findMentionedSkillIds(text, pickableSkills)

    // Discriminate by file.type (authoritative, same as the preview thumbnail below) rather
    // than sniffing the extracted dataUrl content — a text/PDF attachment whose content
    // happens to start with "data:image/" would otherwise get mis-sent as an image.
    const imageAttachments = outgoing.filter((a) => a.file.type.startsWith('image/'))
    // A voice clip (useVoiceInput): sent as audio to a model that hears, never folded into the prompt as text.
    const audioAttachments = outgoing.filter((a) => a.file.type.startsWith('audio/'))
    const textAttachments = outgoing.filter((a) => !a.file.type.startsWith('image/') && !a.file.type.startsWith('audio/'))
    const images = imageAttachments.map((a) => a.dataUrl)
    const audio = audioAttachments.map((a) => a.dataUrl)
    const docContext = textAttachments.map((a) => `[Attached: ${a.file.name}]\n${a.dataUrl}`).join('\n\n')

    // Whether this turn's reply is read aloud as it arrives (Settings → Voice): always, or because the message was
    // spoken. Whatever is being read now gives way to the new turn either way.
    const spoken = voiceUsed.current
    voiceUsed.current = false
    speaker.stop()
    // The pure-voice player gives way too, silently: a typed send never cut a reply's text (PG-9).
    playerRef.current?.stop('mode-off')
    const { readAloud } = useVoiceStore.getState()
    // Hands-free voice mode reads every reply to the end (it is how the loop knows when to listen again), whatever the saved
    // setting says: the setting itself is left alone.
    const handsFree = !!conversationRef.current?.active
    // A recording sent as audio to a model that answers aloud gets its answer as speech, which has its own player: the
    // browser's voices do not read the same words over it. In hands-free mode that is the pure-voice turn (ADR-485 D2):
    // the reply's audio streams to this page's player as it is generated, and the loop hears the reply through it.
    const replyAudio = asksForSpokenReply(status?.model, !!activeRemoteId, audio, images, audioAttachments.reduce((ms, a) => ms + (a.durationMs ?? 0), 0))
    const pureVoice = handsFree && replyAudio
    // Only a spoken turn of a cascade run is a voice turn (ADR-501, OR-14): the daemon holds title and memory work for
    // it (ADR-502). A message typed or attached and sent with Send while the mode is on is a typed turn.
    const voiceTurn = !!opts?.spokenText && handsFree && !replyAudio
    const speakReply = (readAloud === 'always' || (readAloud === 'voice' && spoken) || handsFree) && ttsAvailable() && !replyAudio

    const sentAttachments = outgoing
    setInput('')
    setAttachments([])
    setTimeout(autoResize, 0)
    userScrolledUp.current = false
    // A send refused before the daemon stored it (503 remote_unavailable, 409 model_not_loaded /
    // generation_in_flight, a failed create) leaves the text nowhere — put it back in the composer.
    // The composer is enabled again until the turn goes live and its state is shared across
    // conversations, so only restore into the one this send left (or the chat it just created),
    // and never over anything typed or attached since.
    const restoreComposer = () => {
      const here = activeIdRef.current
      if (here !== activeId && here !== convId) return
      setInput((cur) => (cur.trim() ? cur : rawText))
      setAttachments((cur) => (cur.length ? cur : sentAttachments))
      setTimeout(autoResize, 0)
    }

    // Hoisted above the try so the catch block (and restoreComposer) can target the right
    // conversation even when it fails partway through creating a new conversation.
    let convId = activeId
    const attempt = { cancelled: false }
    pendingSend.current = attempt
    try {
      // Create conversation on first message, baking in the selected agent + personalization.
      if (!convId) {
        const resolved = allAgents.find((a) => a.id === selectedPersonaId)
        // Release 3, auto-memory: only fetched when the toggle is on, so turning it off is
        // a complete off-switch for new chats (not just "extraction stops" while stale
        // facts keep leaking into every future conversation).
        let memoryFacts: string[] = []
        if (settingsQ.data?.autoMemoryEnabled) {
          try {
            const { facts } = await listMemoryFacts()
            memoryFacts = facts.map((f) => f.factText)
          } catch { /* non-fatal — proceed without memory */ }
        }
        let hardware: string | undefined
        if (selectedPersonaId === 'expert') {
          try { hardware = hardwareSection(await fetchSysInfo()) } catch { /* non-fatal — proceed without hardware info */ }
        }
        if (attempt.cancelled) return { started: false, aborted: true }
        const agentConfig = buildAgentConfig(selectedPersonaId, resolved, getPersonalization(), { memoryFacts, hardware })
        // resolved?.skillIds, not agentConfig.agentSkillIds: the config turns "the agent names no skills" into [], and
        // skillIdsForNewConversation needs that case (undefined) to know the chat takes the user's defaults.
        const initialSkillIds = skillIdsForNewConversation({
          selection: pendingSkillSelection,
          defaults: defaultSkillIds,
          agentSkillIds: resolved?.skillIds,
          isBlankAgent: selectedPersonaId === 'blank',
          named: [...(matchedSkill ? [matchedSkill.id] : []), ...mentionedSkillIds],
        })
        // A system prompt set via Thread settings before the first message is an
        // explicit override — it wins over the agent's own default system prompt.
        const finalSystemPrompt = pendingSystemPrompt.trim() || agentConfig.systemPrompt
        const creating = pendingCreate.current ?? mut.create.mutateAsync({
          // The model this conversation was STARTED with, for the sidebar label. A remote
          // machine's qualified id is the honest value there — it is what answered.
          modelKey: activeRemoteId ?? loadedChatModel?.key ?? '',
          systemPrompt: finalSystemPrompt || undefined,
          toolPolicy: agentConfig.toolPolicy,
          chatAgentId: selectedPersonaId,
          // Undefined lets the daemon seed the defaults; any list, even an empty one, is exactly what the chat gets.
          skillIds: initialSkillIds,
          // Pass an explicit empty array through as-is (e.g. Blank's fixed []) — collapsing it
          // to undefined here would silently turn "zero tools" back into "unrestricted" before
          // the request ever reaches the backend (GitHub #52).
          allowedTools: agentConfig.allowedTools,
          sampling: Object.keys(pendingSampling).length ? pendingSampling : undefined,
          preserveThinking: pendingPreserveThinking,
        })
        pendingCreate.current = creating
        let newConv: { id: string }
        try { newConv = await creating }
        finally { if (pendingCreate.current === creating) pendingCreate.current = null }
        convId = newConv.id
        setConvAgentId(convId, selectedPersonaId)
        // Carry a thinking budget / reasoning effort picked on the blank chat over to the new
        // conversation: setActiveId re-reads both from its per-conversation keys, which don't
        // exist yet, so they'd snap back to the global default after this first turn. Only
        // written when it differs from that default, so an untouched chat still follows it.
        if (thinkingBudget !== readThinkingBudget(null)) localStorage.setItem(`tllm.thinkingBudget.${convId}`, String(thinkingBudget))
        if (reasoningEffort !== undefined && reasoningEffort !== readReasoningEffort(null)) localStorage.setItem(`tllm.reasoningEffort.${convId}`, reasoningEffort)
        setActiveId(convId)
        setPendingSkillSelection(null)
        setPendingSystemPrompt('')
        setPendingSampling({})
        setPendingPreserveThinking(true)
      } else {
        const missing = [...(matchedSkill ? [matchedSkill.id] : []), ...mentionedSkillIds].filter((id) => !enabledSkillIds.includes(id))
        // Existing conversation missing a named skill — enable it before sending so the
        // system-prompt injection picks it up on this very turn, not the next one.
        if (missing.length) await mut.update.mutateAsync({ id: convId, skillIds: Array.from(new Set([...enabledSkillIds, ...missing])) })
      }
      if (attempt.cancelled) return { started: false, aborted: true }
      if (matchedSkill) toast.success(`Using skill: ${matchedSkill.name}`)

      if (forced) {
        const accepted = await commands.sendTyped(convId, rawText, forced, images)
        if (!accepted) restoreComposer()
        return { started: accepted, aborted: false }
      }
      const textAttachmentNames = textAttachments.map((a) => a.file.name)
      speakNextReplyIn.current = speakReply ? convId : null
      armPureVoice(pureVoice ? convId : null)
      const { started, aborted } = await session.send(convId, { text, images, audio, replyAudio, docContext, textAttachmentNames, ...(pureVoice ? { streamAudio: true } : {}), ...(voiceTurn ? { voice: true } : {}) }, turnSettings)
      // The session toasts the error itself and never rethrows. An abort is the user (or Eject)
      // stopping it, not a refusal.
      if (!started && !aborted) restoreComposer()
      if (!started) speakNextReplyIn.current = null
      return { started, aborted }
    } catch (e) {
      // A failure here came before this send streamed (the session never throws): creating the
      // chat, or turning on the '/skill' it named. So the chat's live view, if any, is another
      // turn's, a Regenerate that went live meanwhile, and it is left alone: clearing it took that
      // reply's streamed text and Stop while it kept running.
      if ((e as Error)?.name !== 'AbortError') {
        toast.error(e instanceof ApiError ? e.message : 'Request failed.')
        restoreComposer()
      }
      if (convId) void qc.invalidateQueries({ queryKey: ['conversation', convId] })
      return { started: false, aborted: (e as Error)?.name === 'AbortError' }
    } finally {
      if (pendingSend.current === attempt) pendingSend.current = null
    }
  }

  const handleEditSave = (msgId: string, content: string) => {
    if (!activeId || mut.editMsg.isPending) return
    // Save is disabled while this chat compacts; Ctrl/Cmd+Enter in the edit box still lands here.
    // The edit stays open with the typed text.
    if (compactingHere) { toast.error(COMPACTING_MESSAGE); return }
    // GitHub #52: editing the model's own reply just fixes its text in place — no reason
    // to trigger ANOTHER reply after it. Only a user-message edit resends (branching the
    // downstream history, per ADR — see chat-routes.ts's /continue { edit }).
    const isUserMessage = messages.find((m) => m.id === msgId)?.role === 'user'
    // The edit stays open, typed text and all, until the daemon has taken it. Closed before the
    // request, any refusal but stale_message (a 409 generation_in_flight — the pencil on a
    // question stays clickable while a reply streams — a network error, a 500) lost the text:
    // reopening the edit starts again from the message.
    const closeEdit = () => setEditingId((cur) => (cur === msgId ? null : cur))
    if (isUserMessage) { void resendEdit(activeId, msgId, content, closeEdit); return }
    mut.editMsg.mutate({ convId: activeId, msgId, content }, {
      onSuccess: closeEdit,
      onError: (e) => { toast.error(e instanceof ApiError ? e.message : 'Could not edit message.') },
    })
  }

  // Save & Resend: one /continue { edit }, so the daemon gives the question its new version only
  // once the turn can run. A PUT and then /continue left the branch ending on the new question,
  // unanswered, whenever that /continue was skipped (no model ready) or refused (a Turbo Link
  // machine asleep, the model gone): the next send went out as user, user, which
  // alternating-role templates reject on every later turn of that branch.
  const resendEdit = async (convId: string, msgId: string, content: string, closeEdit: () => void) => {
    // Refused here, the edit stays open with the typed text. A turn already running or starting
    // from this view (a second click) owns its live state and Stop, which another stream would
    // take over.
    if (live) { toast.error('Stop generation first.'); return }
    if (session.isBusy(convId)) return
    if (!ready) { toast.error('Load a model first.'); return }
    userScrolledUp.current = false
    const { started, refusal } = await session.resendEdit(convId, { messageId: msgId, content }, turnSettings, closeEdit)
    if (started || !(refusal instanceof ApiError && refusal.code === 'stale_message')) return
    // A question this view still showed after it left the branch (switched in another tab or
    // device): the session has shown why and refetched the chat. Its bubble is gone after the
    // refetch, so the typed text goes to the composer (this chat's only, and after anything
    // typed there meanwhile, never over it).
    closeEdit()
    if (activeIdRef.current !== convId) return
    setInput((cur) => (cur.trim() ? `${cur}\n\n${content}` : content))
    setTimeout(autoResize, 0)
  }

  const handleRegenerate = async (replyId: string) => {
    if (!activeId || live || compactingHere) return
    // A turn already starting from this view: `live` is only set when its meta arrives, so a
    // double-click sent a second /continue, which the daemon refused, and that refusal took the
    // first turn's live view and Stop with it (streamFrom). As resendEdit does.
    if (session.isBusy(activeId)) return
    if (!ready) { toast.error('Load a model first.'); return }
    await session.regenerate(activeId, replyId, turnSettings, regeneratesAsVoiceTurn(replyId))
  }

  /** Regenerating a spoken turn's reply during a hands-free cascade run is a voice turn too (OR-1, OR-14). */
  const regeneratesAsVoiceTurn = (replyId: string): boolean =>
    messages.find((m) => m.id === replyId)?.stats?.voice === true
    && !!conversationRef.current?.active
    && conversationClipRoute() === 'text'

  // Fork from here (GitHub issue 323): the new chat opens; this one is left as it was.
  // One fork at a time: a double-click made two chats.
  const forking = useRef(false)
  const handleFork = async (m: Message) => {
    if (!activeId || forking.current) return
    forking.current = true
    try {
      const forked = await forkConversation(activeId, m.id)
      qc.setQueryData(chatKeys.detail(forked.id), forked)
      void qc.invalidateQueries({ queryKey: ['conversations'] })
      handleSelect(forked.id)
      // The fork is a new chat: the route names it, in place of the chat it came from, so Back still leaves the screen.
      const forkAddress = embedded ? null : chatAddress(window.location.pathname, forked.id)
      if (forkAddress) navigate(forkAddress, { replace: true })
      toast('Forked into a new chat.')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not fork this chat.')
    } finally {
      forking.current = false
    }
  }

  const handleDelete = (m: Message) => {
    if (!activeId) return
    mut.deleteMsg.mutate({ convId: activeId, msgId: m.id }, {
      onError: () => toast.error('Could not delete message.'),
    })
  }

  // Context meter
  const lastAssistant = messages.findLast((m) => m.role === 'assistant')
  const lastStats = lastAssistant?.stats
  // `ctxUsed` is a MEASUREMENT of what the last turn actually sent, and compaction
  // deliberately never rewrites an old message's stats. So straight after compacting, the
  // meter would still read the pre-compaction number — the feature's whole effect invisible
  // until the next message, which read as "compaction did nothing" (founder-reported
  // 2026-09-12). When the last measurement predates the compaction, project the new size
  // instead: the same measured number, minus what was folded into the summary, plus the
  // summary itself. Once a real turn has run on the compacted prompt, its own measurement is
  // authoritative and no projection is applied.
  const measuredCtxUsed = lastStats?.ctxUsed ?? 0
  const compactionIsNewerThanMeasurement = !!conv?.compactionAppliedAt && !!lastAssistant
    && conv.compactionAppliedAt > lastAssistant.createdAt
  const ctxUsed = compactionIsNewerThanMeasurement
    ? Math.max(0, measuredCtxUsed - (conv!.compactionTokensBefore ?? 0) + Math.ceil((conv!.compactionSummary?.length ?? 0) / 3.5))
    : measuredCtxUsed
  // Prefer the currently-loaded model's ctx (fresh after a reload) over the last
  // message's reported max, which goes stale when settings change.
  // On a remote machine the last reply's own reported max IS the fresh number — the local
  // manager's `model.ctx` describes a different model on a different box.
  const ctxMax   = activeRemoteId ? (lastStats?.ctxMax ?? 0) : (model?.ctx || lastStats?.ctxMax || 0)

  // The transcript's own list (the live streaming bubble renders separately), plus where the
  // compaction cut falls in it — everything at/before that index is dimmed, since it's no
  // longer part of what the model sees.
  const renderedMessages = messages.filter((m) => m.id !== live?.assistantId)
  const compactedThroughIdx = conv?.compactionSummary && conv.compactionUpToMessageId
    ? renderedMessages.findIndex((m) => m.id === conv.compactionUpToMessageId)
    : -1
  // Where the divider goes: after the last message that already existed when compaction ran.
  // That's the moment the user pressed Compact, which is what the marker is reporting. Falls
  // back to the cut itself for conversations compacted before compactionAppliedAt existed
  // (pre-v51), which have no recorded moment to anchor to.
  const dividerAfterIdx = !conv?.compactionSummary
    ? -1
    : conv.compactionAppliedAt
      ? renderedMessages.reduce((last, m, i) => (m.createdAt <= conv.compactionAppliedAt! ? i : last), -1)
      : compactedThroughIdx

  // Chatting with a linked machine needs nothing loaded HERE. Requiring it is precisely
  // what made every remote row unusable.
  // A chat model swapped out by media generation's queue still takes messages: the daemon holds each until the model is
  // loaded again (MGCH-C-050; SF-22 fixes SB-4).
  const ready = activeRemoteId ? true : scopedTokenLimited ? !!tokenModel : (engineState === 'running' && !!model) || mediaAccess.swappedOut
  // With no chat model the composer still takes a typed /image or /video (SF-22), once the daemon or media generation
  // has answered this credential (a refusal included: the send then says why, MGCH-W-003.2). Neither answering (a wrong
  // key, or a scoped token where media generation is unreachable) keeps it off as before.
  const composerUsable = ready || mediaAccess.answered || (!!status && !scopedTokenLimited)

  // At most one tool call awaits interactive approval at a time (the tool loop is sequential).
  // Read from the timeline — the actual live-updated source — not a separate tracked array.
  const pendingApprovalBlock = live?.timeline.find((b) => b.kind === 'tool' && b.call.status === 'awaiting_approval')
  const pendingApproval = pendingApprovalBlock?.kind === 'tool' ? pendingApprovalBlock.call : undefined

  // The memoized ConversationSidebar must not re-render on every streamed token (liveByConv
  // changes per delta): this Set only changes identity when WHICH conversations are generating
  // changes, and the sidebar's callbacks below never change identity — they call the latest
  // handlers through a ref.
  const generatingKey = Object.keys(liveByConv).join('\0')
  const generatingIds = useMemo(() => new Set(generatingKey ? generatingKey.split('\0') : []), [generatingKey])
  const sidebarHandlersRef = useRef({ handleSelect, handleNew, handleActiveDeleted, isDesktop })
  sidebarHandlersRef.current = { handleSelect, handleNew, handleActiveDeleted, isDesktop }
  const sidebarCallbacks = useMemo(() => ({
    onSelect: (id: string) => { sidebarHandlersRef.current.handleSelect(id); if (!sidebarHandlersRef.current.isDesktop) setMobileSidebarOpen(false) },
    onNew: () => { sidebarHandlersRef.current.handleNew(); if (!sidebarHandlersRef.current.isDesktop) setMobileSidebarOpen(false) },
    onImport: () => importFileRef.current?.click(),
    onToggleOpen: () => setSidebarOpen((o) => !o),
    onCloseDrawer: () => setMobileSidebarOpen(false),
    onDeleted: (id: string) => sidebarHandlersRef.current.handleActiveDeleted(id),
  }), [setSidebarOpen])

  // GitHub #177: the DAEMON's own "something is generating right now" signal, selected off the
  // status poll that's already running above (line 59) — no second poller, no new request. The
  // local `live`/`liveByConv` state can't answer this: it belongs to the tab that started the
  // stream, so after a reload (or in another tab) it's empty while the turn is still running,
  // and the still-empty placeholder row rendered as a red "This message is empty." error.
  // It is engine-wide and carries no conversation id, which is why MessageBubble additionally
  // requires the row itself to be an unfinalized placeholder (isAwaitingGeneration).
  // `runningReplyId` covers what that signal cannot: a Turbo Link turn (another machine's engine
  // generates it) and the moment before this page has attached to the reply.
  const daemonGenerating = !!status?.liveGeneration || (conv?.id === activeId && !!conv?.runningReplyId)

  // Close the gap between "the daemon stopped generating" (status poll, 1–2s) and "this client
  // has the finished message" (useConversation's 4s poll). Without this, a passive viewer's
  // bubble could leave its Generating… state up to 4s before the persisted content arrives —
  // and land back on the very error card this fix exists to remove. Fires only on the
  // true→false edge, so it costs one extra fetch per generation at most.
  const wasDaemonGenerating = useRef(false)
  useEffect(() => {
    if (wasDaemonGenerating.current && !daemonGenerating && activeId) {
      void qc.invalidateQueries({ queryKey: chatKeys.detail(activeId) })
    }
    wasDaemonGenerating.current = daemonGenerating
  }, [daemonGenerating, activeId, qc])

  // ── voice ──────────────────────────────────────────────────────────────────
  const navigate = useNavigate()
  const voiceAutoStop = useVoiceStore((v) => v.autoStop)
  // Settings → Voice opts into the hands-free beta; without it the composer offers dictation only.
  const conversationEnabled = useVoiceStore((v) => v.conversation)
  // Only this machine's own engine says whether its model hears audio; a linked machine's model is taken not to, so
  // a recording for it is converted to text here first.
  const modelHears = !activeRemoteId && status?.model?.audio === true
  const modelAnswersAloud = !activeRemoteId && status?.model?.audioOut === true
  const composerLocked = !ready || !!live || !!editingId || mut.compact.isPending || compactingHere
  // "Send automatically" only when a send can go out now. One that send() would refuse (a reply still streaming, no
  // model ready) leaves what was said in the chat box, where it used to be dropped.
  const autoSendNow = () => useVoiceStore.getState().autoSend && !composerLocked
  // Full voice mode (useConversationMode, below useVoiceInput): when it is on, a spoken message
  // always goes straight out - hands-free means no look at the chat box - and the loop is told so.
  const conversationRef = useRef<ConversationMode | null>(null)
  const sttAvailable = useVoiceStatus().data?.stt.available === true
  /** Where the hands-free loop sends what is said: `text` is the cascade (speech-to-text, then a voice turn). */
  const conversationClipRoute = (): ClipRoute => routeClip({
    modelHears,
    modelSpeaks: modelAnswersAloud,
    sttAvailable,
    handsFree: true,
    audioMode: useVoiceStore.getState().audioMode,
  })
  /** A spoken turn of the conversation, sent as the next message (what is in the chat box goes with it), once a reply
   *  the user interrupted has settled (arch §4.5). */
  const sendSpokenText = (conv: ConversationMode, text: string): void => {
    voiceUsed.current = true
    const combined = input.trim() ? `${input.trimEnd()} ${text}` : text
    conv.sendWhenSettled(() => void sendForConversation(conv, () => send(combined, undefined, { spokenText: true })))
  }
  /** A spoken turn sent as audio, to a model that hears it. */
  const sendSpokenClip = (conv: ConversationMode, clip: ComposerClip): void => {
    voiceUsed.current = true
    conv.sendWhenSettled(() => void sendForConversation(conv, () => send(undefined, [...attachments, clip])))
  }
  const voice = useVoiceInput({
    modelHears,
    modelSpeaks: modelAnswersAloud,
    handsFree: () => !!conversationRef.current?.active,
    onText: (text) => {
      const conv = conversationRef.current
      if (conv?.active) {
        sendSpokenText(conv, text)
        return
      }
      voiceUsed.current = true
      const combined = input.trim() ? `${input.trimEnd()} ${text}` : text
      if (autoSendNow()) {
        void send(combined)
        return
      }
      setInput(combined)
      setTimeout(() => { autoResize(); inputRef.current?.focus() }, 0)
    },
    onClip: (clip: ComposerClip) => {
      const conv = conversationRef.current
      if (conv?.active) {
        sendSpokenClip(conv, clip)
        return
      }
      voiceUsed.current = true
      if (autoSendNow()) {
        void send(undefined, [...attachments, clip])
        return
      }
      setAttachments((prev) => [...prev, clip])
      setTimeout(() => inputRef.current?.focus(), 0)
    },
    notify: (message, kind) => { if (kind === 'error') toast.error(message); else toast(message) },
  })
  // QG-5: whether the overlay steps aside for the latest reply (a card waits on the user); the conversation says why.
  const answerStepAside = useAnswerStepAside({ live: live ?? null, lastSaved: renderedMessages[renderedMessages.length - 1] })
  const conversation = useConversationMode({
    voice,
    replyStreaming: !!live || daemonGenerating,
    toolPending: !!live?.timeline.some((b) => b.kind === 'tool' && b.call.status === 'pending'),
    answerNeeded: answerStepAside.answerNeeded,
    canListen: ready && (activeRemoteId ? true : !modelBusy),
    chatKey: activeId,
    stopGeneration: async () => {
      playerRef.current?.stop('barge-in', armedFor.current ? runningReplyOf(armedFor.current) : undefined)
      await handleStop()
    },
    liveReplyId: () => live?.assistantId ?? null,
    liveContent: () => live?.content ?? null,
    replyMarkdown: (replyId) => messages.find((m) => m.id === replyId)?.content ?? null,
    enabled: conversationEnabled,
    onStop: () => {
      speakNextReplyIn.current = null
      speaker.stop()
      playerRef.current?.stop('mode-off')
    },
    replyVoice: () => turnVoice.current,
    transcribe: async (clip: VoiceClip, signal: AbortSignal) => (await transcribeClip(clip.blob, { signal, purpose: 'conversation' })).text,
    clipRoute: conversationClipRoute,
    sendText: (text) => { if (conversationRef.current) sendSpokenText(conversationRef.current, text) },
    sendClip: (clip) => {
      void clipDataUrl(clip.blob).then(
        (dataUrl) => {
          const conv = conversationRef.current
          const file = new File([clip.blob], 'voice-message.wav', { type: 'audio/wav' })
          if (conv?.active) sendSpokenClip(conv, { file, dataUrl, durationMs: clip.durationMs })
        },
        () => {
          toast.error('The recording could not be read.')
          conversationRef.current?.emit({ type: 'clip-empty' })
        },
      )
    },
    notify: (message) => toast.error(message),
  })
  conversationRef.current = conversation
  // The voice overlay (plan P4-10, P4-11): the overlay over the messages or the pill above the composer.
  const voiceSurface = useVoiceSurface({
    active: conversation.active,
    ...answerStepAside,
    voiceLevel: () => turnVoice.current.level?.() ?? null, // a spoken reply's own audio; null for the browser speaker
  })
  /** The overlay's Stop: the same as the composer's. */
  const stopVoiceReply = (): void => {
    track('chat', 'stop_generation')
    pressStop()
  }
  // In a pure-voice conversation the clips are heard live, so the messages show only their words.
  const hideAudioPlayers = conversation.active && speaksAndHears(status?.model, !!activeRemoteId)
  // A followed reply's live audio goes to the player, for as long as the screen is open.
  useEffect(() => session.onAudio((convId, replyId, frame) => player().accept(convId, replyId, frame)), [session, player])
  /** The conversation toggle: turning it on creates and wakes the player's audio inside the tap (a browser plays only
   *  audio a user's gesture started). */
  const toggleConversation = (): void => {
    if (conversation.active) {
      conversation.disable()
      return
    }
    player().unlock()
    conversation.enable()
  }
  const onMicClick = () => {
    // Voice conversation on: a tap on the mic is barge-in (stop the reply, hear me now), except
    // mid-recording, where it still finishes the clip like always.
    if (conversation.active) {
      if (voice.phase === 'recording') { void voice.stop(); return }
      conversation.interrupt()
      return
    }
    if (voice.phase === 'recording') { void voice.stop(); return }
    if (voice.phase !== 'idle') return
    if (voice.block) {
      if (voice.block.kind === 'setup') toast(voice.block.message, { action: { label: 'Open Settings', onClick: () => navigate('/settings?section=voice') } })
      else toast.error(voice.block.message)
      return
    }
    // The microphone would otherwise record the reply being read aloud.
    speaker.stop()
    void voice.start()
  }
  const micLabel = voice.phase === 'recording' ? 'Finish recording' : 'Record a voice message'
  // QG-1: in a voice conversation a reply runs until it has been read, not only while it streams: Stop and Esc stay
  // reachable for all of it (pressStop routes them).
  const voiceReplyRuns = conversation.active && replyIsRunning(conversation.phase)
  const conversationLabel = conversation.active ? 'Stop voice conversation' : 'Start a voice conversation (hands-free)'
  const composerEmpty = !input.trim() && attachments.length === 0

  // Reading the reply aloud while it is written. A turn that asked for it (send) is spoken from its first complete
  // sentence, and all of what it wrote so far when it stops for a tool call; when the stream ends, what is left is
  // spoken from the saved message.
  const replySpeech = useRef<ReplyFeed | null>(null)
  const liveReplyId = live?.assistantId
  const liveContent = live?.content
  const liveCalls = live?.timeline.flatMap((b) => (b.kind === 'tool' ? [b.call] : [])) ?? []
  const liveToolCount = liveCalls.length
  const liveToolOpen = isOpenToolCall(liveCalls.at(-1))
  useEffect(() => {
    const speech = replySpeech.current
    if (liveReplyId !== undefined && liveContent !== undefined) {
      if (!speech) {
        if (!activeId || speakNextReplyIn.current !== activeId) return
        speakNextReplyIn.current = null
        replySpeech.current = new ReplyFeed(liveReplyId, speaker.stream(liveReplyId, readAloudOptions()))
        return
      }
      if (speech.assistantId === liveReplyId) speech.grew(liveContent, { count: liveToolCount, lastOneOpen: liveToolOpen })
      return
    }
    if (speech) {
      replySpeech.current = null
      speech.end(messages.find((m) => m.id === speech.assistantId)?.content)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveReplyId, liveContent, liveToolCount, liveToolOpen, activeId])
  // Another chat, or leaving the screen: its reply is not read out over this one. A reply still awaited in the chat
  // now open keeps its claim: a first message creates its chat (and so changes the open one) just before it is sent.
  useEffect(() => {
    if (speakNextReplyIn.current !== activeId) speakNextReplyIn.current = null
    return () => {
      replySpeech.current = null
      speaker.stop()
    }
  }, [activeId])

  return (
    <PanelOpenerProvider value={readonly || mediaAccess.denied ? null : generationPanel.open}>
    <div className="flex h-full overflow-hidden">
      {/* Sidebar (collapsible, drag-resizable when open). The collapse/expand width
          transition lives in the `tllm-chat-sidebar` CSS class (index.css), not inline,
          so it can be disabled globally while dragging (html.tllm-resizing) without
          fighting the resize handle's own per-pixel style mutation. */}
      {/* Mobile: dim backdrop behind the drawer; tap to dismiss. Embedded mode (Routines' 3-pane
          layout) never renders this own sidebar at all — the embedding page supplies its own. */}
      {!embedded && !isDesktop && mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
          onClick={() => { track('chat', 'toggle_sidebar_collapsed'); setMobileSidebarOpen(false) }}
          aria-hidden
        />
      )}
      {!embedded && (
        <div
          ref={sidebarRef}
          className={cn(
            'tllm-chat-sidebar',
            isDesktop
              ? sidebarOpen ? 'shrink-0' : 'w-10 shrink-0'
              : cn(
                  'fixed inset-y-0 left-0 z-40 w-[84vw] max-w-[300px] shadow-[var(--shadow-2)]',
                  mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full',
                ),
          )}
          style={isDesktop && sidebarOpen ? { width: sidebarWidth } : undefined}
        >
          <ConversationSidebar
            activeId={activeId}
            onSelect={sidebarCallbacks.onSelect}
            onNew={sidebarCallbacks.onNew}
            onImport={readonly ? undefined : sidebarCallbacks.onImport}
            collapsed={isDesktop ? !sidebarOpen : false}
            onToggle={isDesktop ? sidebarCallbacks.onToggleOpen : sidebarCallbacks.onCloseDrawer}
            generating={!!live}
            generatingIds={generatingIds}
            recentlyCompletedIds={recentlyCompletedIds}
            onDeleted={sidebarCallbacks.onDeleted}
          />
        </div>
      )}
      {!embedded && isDesktop && sidebarOpen && <SidebarResizeHandle sidebarRef={sidebarRef} onCommit={setSidebarWidth} />}

      {/* Thread */}
      <div className="relative flex min-w-0 flex-1 flex-col">
        {/* Read-only banner (F-023: shown when ?readonly=1) */}
        {readonly && (
          // No --tllm-safe-top here: Shell.tsx's own wrapper already pads every screen's
          // top by this exact inset once — this was adding it a second time.
          <div className="flex shrink-0 items-center gap-2 border-b border-border bg-panel-2 px-4 py-1.5 text-[12px] text-muted" style={{ paddingBottom: 'var(--tllm-safe-bottom)' }}>
            <span className="font-medium text-ink">Shared view</span>
            <span className="text-faint">—</span>
            <span>read only</span>
          </div>
        )}

        {/* Chat header: model load/switch/eject (always available) */}
        {/* QA_BUGS.md BUG-03 (original fix, now superseded): the safe-area padding that used to
            live here moved to Shell.tsx's own wrapper, which pads every screen's top by this
            same inset once — applying it again here double-counted it (confirmed live: a real
            "extra padding at the top", once the inset's own value got fixed to its correct,
            smaller size — this double-count was always there, just masked by that bug's much
            larger error). */}
        <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border px-3 md:gap-2 md:px-4" style={{ paddingBottom: 'var(--tllm-safe-bottom)' }}>
          {/* Mobile: open the conversation drawer (the sidebar is off-canvas below md). Not
              rendered when embedded — there is no drawer of this component's own to open. */}
          {!embedded && (
          <Button
            size="icon"
            variant="ghost"
            className="h-8 w-8 shrink-0 md:hidden"
            onClick={() => { track('chat', 'toggle_sidebar_collapsed'); setMobileSidebarOpen(true) }}
            title="Conversations"
            aria-label="Open conversations"
          >
            <PanelLeft size={16} />
          </Button>
          )}
          <ModelLoadMenu
            models={allModels}
            hidden={modelsHidden}
            loadedKey={activeRemoteId ?? loadedChatModel?.key ?? null}
            loadedName={remoteChoice ? `${remoteChoice.name} — ${remoteChoice.machine}` : (loadedChatModel?.name ?? null)}
            pending={modelBusy}
            ejecting={modelActions.eject.isPending}
            onLoad={handleLoadModel}
            onEject={handleEject}
            onSettings={(key) => setSettingsKey(key)}
            screen="chat"
            links={linksQ.data ?? []}
            remoteModels={remoteModelsQ.data ?? []}
            // Load and Eject post /api/v1/engine/start and /stop, which no remote-access token may
            // reach whatever its capabilities (auth.ts requiredCapability maps neither).
            blockedReason={scopedTokenLimited ? 'This access token can chat with the model loaded on the host, but cannot load or eject one. Do that on the host.' : undefined}
          />
          {/* Load settings are a LOCAL engine concern — there is nothing on this machine to
              configure for a model running on another one. */}
          {model && !activeRemoteId && (
            <Button
              size="icon"
              variant="ghost"
              className="h-8 w-8"
              onClick={() => { track('chat', 'open_model_settings'); setSettingsKey(model.key) }}
              title="Model settings — change on the fly"
            >
              <SlidersHorizontal size={15} />
            </Button>
          )}
          <ConversationSettingsDialog
            conv={conv} draft={draft} modelSampling={modelSampling} litertLm={loadedOnLitertLm}
            noPastReasoning={loadedOnLitertLm && loadedEntry?.reasoningHistory === false}
          />
          {loadedModelSupportsReasoningEffort ? (
            <ReasoningEffortSelect value={reasoningEffort} onChange={setReasoningEffort} levels={reasoningLevels} />
          ) : (
            <ThinkingBudgetSlider value={thinkingBudget} onChange={setThinkingBudget} automatic={loadedOnLitertLm} />
          )}
          {activeId && (
            <AgentSwitcher
              agents={allAgents}
              selectedId={chatAgentId}
              onSwitch={requestSwitchAgent}
              disabledReason={switchAgentBlocked}
            />
          )}
          {conv?.folderId && <FolderFilesChip folderId={conv.folderId} />}
          {engineState === 'starting' && (
            <span className="text-[12px] text-muted">
              Loading model…{model?.loadElapsedMs != null && ` (${Math.round(model.loadElapsedMs / 1000)}s)`}
            </span>
          )}
          {engineState === 'stopping' && !activeRemoteId && <span className="text-[12px] text-muted">Ejecting…</span>}
          {remoteChoice && remoteHostState && (
            <span
              className="hidden text-[12px] text-muted sm:inline"
              title={`Live state of ${remoteChoice.machine}, read over the link`}
            >
              {remoteChoice.machine}: {remoteHostState}
            </span>
          )}
          {ready && (
            <div className="ml-auto hidden sm:flex">
              <ContextMeter ctxUsed={ctxUsed} ctxMax={ctxMax} />
            </div>
          )}
          {/* Wrapped in the SAME `hidden sm:flex` as the ContextMeter above it, deliberately:
              below `sm` the meter is display:none, so its `ml-auto` never applies — an
              unwrapped button here would render flush against the left-hand header content
              (Share's own `ml-auto` becoming the first auto margin and flying to the right),
              leaving an unlabelled icon marooned mid-header with no context percentage
              anywhere on screen to explain it and no tooltip on touch. No `ml-auto` of its
              own is needed: at `sm` and up the meter's own `ml-auto` already absorbs the free
              space, and this packs in directly beside it. */}
          {ready && !readonly && activeId && ctxMax > 0 && ctxUsed / ctxMax > 0.5 && !live?.compacting && (
            <div className="hidden sm:flex">
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                title="Compact this conversation now"
                // The manual path has no SSE stream, so `live.compacting` never covers it —
                // without this the button stays clickable for the whole call and a second
                // click fires a second concurrent summarization.
                disabled={mut.compact.isPending}
                onClick={runCompact}
              >
                <Shrink size={15} />
              </Button>
            </div>
          )}

          {/* Share / Export menu (F-023, F-024) — only when a conversation is active */}
          {activeId && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  className="ml-auto h-8 w-8"
                  title="Share or export this chat"
                >
                  <Share2 size={15} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[180px]">
                <DropdownMenuItem className="text-[13px]" onSelect={() => { track('chat', 'copy_chat_link'); void handleCopyLink() }}>
                  <Copy size={13} className="text-muted" />
                  Copy link (LAN)
                </DropdownMenuItem>
                <DropdownMenuItem className="text-[13px]" onSelect={() => { track('chat', 'copy_chat_debug_info'); void handleCopyDebugInfo() }}>
                  <Copy size={13} className="text-muted" />
                  Copy debug info
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-[13px]" onSelect={() => { track('chat', 'export_chat'); handleExportChat() }}>
                  <Download size={13} className="text-muted" />
                  {/* The export carries the messages only (chat-export.ts files_included). */}
                  <span className="flex flex-col">
                    Export chat
                    <span className="text-[11px] text-muted">Images and files are not included</span>
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {activeId && (
            <Button size="icon" variant="ghost" className="h-8 w-8" title={`Find in chat (${onMac() ? '⌘F' : 'Ctrl+F'})`} aria-label="Find in chat" onClick={openFind}>
              <Search size={15} />
            </Button>
          )}
        </div>

        {findOpen && (
          <ChatFindBar
            scrollerRef={scrollerRef}
            focusRequest={findFocusRequest}
            onClose={() => setFindOpen(false)}
            // Jumping to a match is the reader scrolling: without this, a token arriving before the
            // scroll event does would send a streaming chat straight back to the bottom.
            onReveal={() => { userScrolledUp.current = true }}
          />
        )}

        <AlertDialog open={confirmSwitchTo !== null} onOpenChange={(open) => { if (!open) setConfirmSwitchTo(null) }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Replace this chat’s system prompt?</AlertDialogTitle>
              <AlertDialogDescription>
                This chat has a system prompt that is not {allAgents.find((a) => a.id === chatAgentId)?.name ?? 'its agent'}’s own, for example one
                written in Thread settings. Switching to {allAgents.find((a) => a.id === confirmSwitchTo)?.name ?? 'the new agent'} replaces it with that agent’s prompt.
                Earlier messages are not changed.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction onClick={() => { const id = confirmSwitchTo; setConfirmSwitchTo(null); if (id) void handleSwitchAgent(id) }}>
                Switch agent
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Message list — always visible; empty state shown only when no messages */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            {/* 768px thread measure (spec 11 §2) — must match the composer wrapper below */}
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-4 md:px-8 md:py-6">
              {/* Hidden import file input (F-024) */}
              <input
                ref={importFileRef}
                type="file"
                accept=".json,.turbollm-chat.json"
                hidden
                onChange={(e) => void handleImportFile(e)}
              />

              {/* Model mismatch banner (F-024): shown after a successful import when the
                  exported model isn't available on this machine. Inline, not a toast. */}
              {importModelMismatch && (
                <div className="mb-2 flex items-start gap-2 rounded-md border border-[color:var(--warn)] bg-[color-mix(in_srgb,var(--warn)_8%,transparent)] px-3 py-2 text-[13px]">
                  <span className="flex-1">
                    <span className="font-medium">Model not found:</span>{' '}
                    <span className="font-mono">{importModelMismatch}</span> is not available on this machine.
                    The chat was imported — select a different model to continue.
                  </span>
                  <button type="button" onClick={() => { track('chat', 'dismiss_import_banner'); setImportModelMismatch(null) }} className="shrink-0 text-faint hover:text-ink"><X size={13} /></button>
                </div>
              )}

              {/* Import error (F-024): inline, not toast */}
              {importError && (
                <div className="mb-2 flex items-start gap-2 rounded-md border border-[color:var(--err)] bg-[color-mix(in_srgb,var(--err)_8%,transparent)] px-3 py-2 text-[13px]">
                  <span className="flex-1 text-[color:var(--err)]">{importError}</span>
                  <button type="button" onClick={() => { track('chat', 'dismiss_import_banner'); setImportError(null) }} className="shrink-0 text-faint hover:text-ink"><X size={13} /></button>
                </div>
              )}

              {/* Empty state */}
              {messages.length === 0 && !live && (
                <div className="flex flex-col items-center gap-4 py-16">
                  {loadedChatModel ? (
                    <>
                      <p className="text-[15px] font-medium text-ink">{loadedChatModel.name}</p>
                      <AgentPicker selected={selectedPersonaId} onChange={handlePersonaChange} agents={allAgents} />
                      <div className="flex flex-wrap justify-center gap-2">
                        {['Explain something to me', 'Help me write', 'Review this code'].map((s) => (
                          <button
                            key={s}
                            type="button"
                            onClick={() => { track('chat', 'use_suggested_prompt'); setInput(s); setTimeout(() => inputRef.current?.focus(), 0) }}
                            className="rounded-full border border-border px-4 py-1.5 text-[13px] text-muted hover:border-accent hover:text-ink transition-colors"
                          >
                            {s}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="text-[14px] text-muted">{scopedTokenLimited ? 'Load a model on the host to begin' : 'Select a model above to begin'}</p>
                  )}
                </div>
              )}

              {/* Messages — skip the in-flight assistant placeholder while it's still live
                  below. The backend inserts that row the moment generation starts
                  (chat-routes.ts: `db.addMessage(convId, 'assistant', '', ...)`, before any
                  token has streamed), and the 'meta' event's optimistic refetch can pull it
                  into this list before the StreamingBubble below has caught up — a real empty
                  message bubble momentarily rendering above the answer that's still typing in. */}
              {renderedMessages
                .map((m, i, arr) => (
                  <Fragment key={m.id}>
                    {/* Dimmed above the cut: these messages are no longer sent to the model —
                        the summary stands in for them. Nothing is hidden or collapsed (the
                        "messages are never deleted" invariant is a UI promise too, and chat's
                        branching relies on being able to scroll real history), but rendering
                        them identically to live context is what made the divider read as a
                        line dropped at random mid-conversation. Hover restores full contrast
                        so the text stays readable on demand. */}
                    <div className={cn(compactedThroughIdx >= 0 && i <= compactedThroughIdx && 'opacity-40 transition-opacity duration-150 hover:opacity-100')}>
                      <MessageBubble
                        message={m}
                        convId={readonly ? undefined : activeId ?? undefined}
                        isLast={i === arr.length - 1 && !live && !compactingHere}
                        daemonGenerating={daemonGenerating}
                        compacting={compactingHere}
                        hideAudioPlayers={hideAudioPlayers}
                        chatFolderId={conv ? conv.folderId ?? null : undefined}
                        onEdit={readonly ? undefined : (msg) => setEditingId(msg.id)}
                        onDelete={readonly ? undefined : handleDelete}
                        onRegenerate={readonly ? undefined : () => handleRegenerate(m.id)}
                        onFork={readonly ? undefined : handleFork}
                        editingId={editingId}
                        onEditSave={(content) => handleEditSave(m.id, content)}
                        onEditCancel={() => setEditingId(null)}
                      />
                    </div>
                    {/* The divider marks WHEN compaction happened, so it sits after the last
                        message that existed at that moment — for a just-compacted chat that's
                        the bottom of the transcript, which is where the user actually pressed
                        Compact. Anchoring it to the CUT instead (its first shape) dropped a
                        line into the middle of old history, where it read as random: the cut is
                        a boundary in what the model still sees, and that's what the dimming
                        above already shows. As new turns arrive it stays put rather than
                        trailing them, since they postdate compactionAppliedAt. */}
                    {i === dividerAfterIdx && conv?.compactionSummary && (
                      <CompactionDivider
                        summary={conv.compactionSummary}
                        tokensBefore={conv.compactionTokensBefore ?? 0}
                        onUndo={readonly ? undefined : () => { track('chat', 'undo_compaction'); mut.undoCompaction.mutate(activeId!, { onError: () => toast.error('Could not undo compaction.') }) }}
                      />
                    )}
                  </Fragment>
                ))}

              {/* Streaming bubble */}
              {live && (
                <StreamingBubble timeline={live.timeline} reasoning={live.reasoning} progress={live.progress} liveGenTps={live.liveGenTps} genTokens={live.genTokens} voiceMode={conversation.active} convId={activeId ?? undefined} assistantId={live.assistantId} waiting={live.waiting} />
              )}

              <div ref={bottomRef} />
            </div>
          </div>
          {voiceSurface.shown && <VoiceConversationStatus />}
        {voiceSurface.shown === 'overlay' && (
            <VoiceOverlay
              onCollapse={voiceSurface.collapse}
              onStopReply={stopVoiceReply}
              onEnd={conversation.disable}
              onResume={conversation.enable}
              level={conversation.level}
              envelope={voiceSurface.envelope}
            />
          )}
        </div>

        {/* Scroll-to-bottom pill (spec 07 §7) — fades in over 150ms via the shared
            tllm-rise-in keyframe (index.css), suppressed for motion-sensitive users.
            Gated on `live` too: it's a streaming affordance, and now that done/error
            no longer force-scroll (which used to reset showScrollBtn), the stale flag
            must not leave the pill hanging after a stream ends mid-thread. Not under the voice overlay, which
            hides the scroller it would scroll (review P4 B-3). */}
        {showScrollBtn && live && voiceSurface.shown !== 'overlay' && (
          <button
            type="button"
            onClick={() => { track('chat', 'scroll_to_latest'); userScrolledUp.current = false; scrollToBottom(true) }}
            className="absolute bottom-28 left-1/2 -translate-x-1/2 flex animate-[tllm-rise-in_150ms_ease-out] items-center gap-1.5 rounded-full border border-border bg-panel px-3 py-1.5 text-[13px] text-muted shadow-[var(--shadow-2)] transition-colors hover:text-ink motion-reduce:animate-none" style={{ marginBottom: 'var(--tllm-safe-bottom)'}}
          >
            <ArrowDown size={13} /> Jump to latest
          </button>
        )}

        {/* Clipboard fallback modal (F-023): shown when navigator.clipboard is unavailable */}
        {clipboardFallback && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => { track('chat', 'dismiss_clipboard_modal'); setClipboardFallback(null) }}>
            <div className="mx-4 w-full max-w-lg rounded-lg border border-border bg-panel p-4 shadow-[var(--shadow-2)]" onClick={(e) => e.stopPropagation()} style={{ paddingBottom: 'calc(var(--tllm-safe-bottom, 0px) + 1rem)'}}>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[13px] font-medium text-ink">{clipboardFallback.title}</span>
                <button type="button" onClick={() => { track('chat', 'dismiss_clipboard_modal'); setClipboardFallback(null) }} className="text-faint hover:text-ink"><X size={14} /></button>
              </div>
              <textarea
                readOnly
                autoFocus
                className="h-48 w-full resize-none rounded border border-border bg-panel-2 p-2 text-[12px] font-mono text-ink outline-none"
                value={clipboardFallback.text}
                onFocus={(e) => e.target.select()}
              />
              <p className="mt-1 text-[11px] text-faint">Select all and copy (Ctrl+C / Cmd+C)</p>
            </div>
          </div>
        )}

        {/* Tool-call approval gate (inline banner, not a modal — coexists with reading
            the transcript). Rendered just above the composer while a background tool
            call awaits interactive approval. */}
        {!readonly && activeId && pendingApproval && (
          <div className="mx-auto w-full max-w-3xl">
            <ToolApprovalBar key={pendingApproval.id} pending={pendingApproval} convId={activeId} onResolved={() => {}} />
          </div>
        )}

        {/* Composer area (always visible; disabled when no model; hidden in readonly) */}
        {readonly ? null : <div className="mx-auto w-full max-w-3xl px-3 pb-3 md:px-8 md:pb-5">
          <div className="relative w-full">
            {/* '/' and '@' suggestions: the /image and /video commands, then the skills */}
            {commands.open && <ComposerSuggestions suggestions={commands.suggestions} highlighted={commands.highlighted} onChoose={commands.choose} />}
            {generationPanel.seed && activeId && (
              <GenerationPanel key={generationPanel.opening} seed={generationPanel.seed} access={mediaAccess} onClose={generationPanel.close} onGenerate={(body) => commands.sendForced(activeId, body)} />
            )}
            <div className="rounded-[var(--radius-lg)] border border-border bg-panel shadow-[var(--shadow-2)] focus-within:border-[color:var(--accent)]">
              {commands.notice && <p data-testid="chat.composer.notice" role="status" className="px-3 pt-2 text-[13px] text-err">{commands.notice}</p>}
              {/* Attachment previews */}
              {attachments.length > 0 && (
                <div className="flex flex-wrap gap-1.5 px-2 pt-2">
                  {attachments.map((a, i) => (
                    <div key={i} className="relative flex items-center gap-1 rounded border border-border bg-panel-2 px-2 py-1 text-[12px]">
                      {a.file.type.startsWith('image/')
                        ? <img src={a.dataUrl} className="h-8 w-8 rounded object-cover" alt="" />
                        : a.file.type.startsWith('audio/')
                          ? <span className="flex items-center gap-1.5 text-muted"><AudioLines size={13} className="shrink-0 text-accent" />Voice message{a.durationMs ? ` · ${formatClock(a.durationMs)}` : ''}</span>
                          : <span className="text-muted">{a.file.name}</span>
                      }
                      <button type="button" aria-label="Remove attachment" onClick={() => { track('chat', 'remove_attachment'); setAttachments((prev) => prev.filter((_, j) => j !== i)) }} className="text-faint hover:text-err">
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Prominent in-progress banner, directly above the textarea — same shape as
                  Code's own manual-/compact banner (CodeComposer.tsx statusText), ported here
                  because a placeholder-only "Compacting…" hint left the field itself fully
                  typeable/sendable throughout the call, and was easy to miss entirely (the same
                  founder-reported gap Code's compact hit first). `live?.compacting` covers the
                  AUTO path (already disabled via the `!!live` checks below, since it's a real
                  turn); `mut.compact.isPending` covers manual, which is a standalone POST with
                  no `live` state of its own. */}
              {activeId && (live?.compacting || mut.compact.isPending || compactingHere) && (
                <div
                  className="flex items-center gap-2 border-b px-3 py-2 text-[13px] font-medium"
                  style={{ borderColor: 'var(--instruction-border)', background: 'var(--status-banner-bg)', color: 'var(--accent)' }}
                >
                  <Loader2 size={14} className="shrink-0 animate-spin" />
                  <span>Compacting conversation…</span>
                </div>
              )}

              {conversation.active
                ? voiceSurface.shown === 'pill' && <VoicePill onExpand={voiceSurface.expand} onEnd={conversation.disable} level={conversation.level} envelope={voiceSurface.envelope} />
                : <VoiceBar voice={voice} autoStop={voiceAutoStop} answersAloud={modelAnswersAloud} />}
              <PureVoiceNote active={conversation.active} model={status?.model} remote={!!activeRemoteId} />

              <div className="flex items-end gap-2 p-2">
                <button
                  type="button"
                  data-testid="chat.composer.attach"
                  onClick={() => { track('chat', 'attach_file'); fileInputRef.current?.click() }}
                  disabled={!composerUsable || !!live || mut.compact.isPending || compactingHere}
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-md hover:bg-panel-2 disabled:opacity-40"
                  title="Attach image or document"
                >
                  <Paperclip size={15} className="text-muted" />
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/*,.pdf,.txt,.md,.csv,.json,.yaml,.yml,.log,.ts,.tsx,.js,.jsx,.py,.go,.rs,.java,.c,.cpp,.h,.rb,.php,.sh,.sql,.xml,.toml,.ini"
                  hidden
                  onChange={handleFileSelect}
                />
                {activeId && !mediaAccess.denied && (
                  <button
                    type="button"
                    data-testid="mgch.panel.open"
                    onClick={() => generationPanel.open({ prompt: input, input: firstImageInput(attachments) })}
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-md hover:bg-panel-2"
                    title={mgchText('mgch.panel.open')}
                    aria-label={mgchText('mgch.panel.open')}
                  >
                    <ImagePlus size={15} className="text-muted" />
                  </button>
                )}
                {/* The microphone has its own place from sm up. Below it (a phone) the chat box has no width to
                    give, so it takes the Send button's place while there is nothing to send (below). */}
                {conversationEnabled && (
                  <button
                    type="button"
                    onClick={toggleConversation}
                    disabled={(composerLocked && !conversation.active) || !!voice.block}
                    className="hidden h-9 w-9 shrink-0 place-items-center rounded-md hover:bg-panel-2 disabled:opacity-40 sm:grid"
                    title={conversationLabel}
                    aria-label={conversationLabel}
                    aria-pressed={conversation.active}
                  >
                    <AudioLines size={15} className={conversation.active ? undefined : 'text-muted'} style={conversation.active ? { color: 'var(--accent)' } : undefined} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onMicClick}
                  disabled={(composerLocked && !conversation.active) || voice.phase === 'starting' || voice.phase === 'transcribing' || voice.phase === 'choosing'}
                  className="hidden h-9 w-9 shrink-0 place-items-center rounded-md hover:bg-panel-2 disabled:opacity-40 sm:grid"
                  title={micLabel}
                  aria-label={micLabel}
                  aria-pressed={voice.phase === 'recording'}
                >
                  {voice.phase === 'recording'
                    ? <Square size={13} style={{ color: 'var(--err)' }} />
                    : <Mic size={15} className="text-muted" />}
                </button>
                <textarea
                  ref={inputRef}
                  data-testid="chat.composer.input"
                  rows={1}
                  className="max-h-40 min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-[15px] text-ink outline-none placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap placeholder:text-faint"
                  // Both halves of this string are shortened in JS rather than left to CSS,
                  // because a <textarea> placeholder does NOT ellipsize: verified on-device that
                  // `text-overflow: ellipsis` (the classes above, and the rule IS in the bundle)
                  // has no effect on ::placeholder in Android's WebView — a long name still chops
                  // mid-glyph. So: the idle text is short enough to fit 360px outright, and a long
                  // model name gets a real "…" spliced in at a width that fits. Previously the
                  // decorative trailing "…" was itself the thing being clipped, leaving what read
                  // as a stray full stop after the model name (QA_UX_REPORT.md F-03, P2-1).
                  placeholder={
                    // `live.compacting` is the AUTO path (an SSE event mid-turn); the manual
                    // button is a plain POST with no stream, so it needs its own in-flight
                    // flag or half the trigger surface shows no compacting state at all.
                    activeId && (live?.compacting || mut.compact.isPending || compactingHere)
                      ? 'Compacting conversation…'
                      : ready
                        ? `Message ${truncateName(remoteChoice?.name ?? loadedChatModel?.name ?? 'the model')}`
                        : scopedTokenLimited ? 'Load a model on the host to chat' : 'Load a model to start chatting'
                  }
                  value={input}
                  disabled={!composerUsable || !!live || !!editingId || mut.compact.isPending || compactingHere}
                  onChange={(e) => { setInput(e.target.value); autoResize() }}
                  onKeyDown={(e) => {
                    // Tab only fills in the chosen entry's name (Enter still turns a skill on, once the text is a full match).
                    const complete = (choice: (typeof commands.suggestions)[number]) => {
                      setInput(choice.command ? `/${choice.command}` : commands.slash ? `/${choice.skill?.id ?? ''}` : completeMention(input, choice.skill?.id ?? '').trimEnd())
                      setTimeout(autoResize, 0)
                    }
                    if (commands.onKeyDown(e, complete, () => setInput(commands.slash ? '' : dismissMention(input)))) return
                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() }
                    if (e.key === 'ArrowUp' && !input && !live) {
                      const lastUser = messages.findLast((m) => m.role === 'user')
                      if (lastUser) { setEditingId(lastUser.id) }
                    }
                  }}
                />
                {live || voiceReplyRuns ? (
                  <Button size="icon" variant="outline" data-testid="chat.composer.stop" onClick={() => { track('chat', 'stop_generation'); pressStop() }} title="Stop generation (Esc)">
                    <Square size={15} />
                  </Button>
                ) : (
                  <>
                    {/* Phone widths: with nothing typed or attached there is nothing to send, so this place is
                        the microphone's. From sm up it has its own button beside the paperclip. */}
                    {conversationEnabled && (composerEmpty || conversation.active) && (
                      <Button
                        size="icon"
                        variant={conversation.active ? 'default' : 'outline'}
                        className="sm:hidden"
                        onClick={toggleConversation}
                        disabled={(composerLocked && !conversation.active) || !!voice.block}
                        aria-label={conversationLabel}
                        aria-pressed={conversation.active}
                      >
                        <AudioLines size={15} />
                      </Button>
                    )}
                    {composerEmpty && (
                      <Button
                        size="icon"
                        variant={voice.phase === 'recording' ? 'default' : 'outline'}
                        className="sm:hidden"
                        onClick={onMicClick}
                        disabled={(composerLocked && !conversation.active) || voice.phase === 'starting' || voice.phase === 'transcribing' || voice.phase === 'choosing'}
                        aria-label={micLabel}
                        aria-pressed={voice.phase === 'recording'}
                      >
                        {voice.phase === 'recording' ? <Square size={14} /> : <Mic size={15} />}
                      </Button>
                    )}
                    <Button size="icon" className={composerEmpty ? 'hidden sm:inline-flex' : undefined} onClick={() => { track('chat', 'send_message'); void send() }} data-testid="chat.composer.send" disabled={(!ready && !commands.forcedCommand(input.trim())) || composerEmpty || !!editingId || mut.compact.isPending || commands.pendingSend} aria-label="Send">
                      <SendHorizontal size={15} />
                    </Button>
                  </>
                )}
              </div>
            </div>
            {/* No-model hint lives in the textarea placeholder above — don't repeat it here.
                Hidden ≤720px per spec 11 §4 (the spec value is 720, not the md 768 breakpoint). */}
            {loadedChatModel && (
              <p className="mt-1.5 px-1 text-[11px] text-faint max-[720px]:hidden">
                {loadedChatModel.name} · Enter to send · Shift+Enter for newline
              </p>
            )}
          </div>
        </div>}
      </div>

      <ChatFolderFilesPanel
        activeFolderId={conv ? conv.folderId ?? null : undefined}
        allowedTools={conv?.allowedTools}
        isDesktop={isDesktop}
        readOnly={readonly}
      />

      <ModelDetailDialog modelKey={settingsKey} onClose={() => setSettingsKey(null)} />
    </div>
    </PanelOpenerProvider>
  )
}

// ── Agent picker ───────────────────────────────────────────────────────────────

function AgentPicker({ selected, onChange, agents }: {
  selected: string; onChange: (id: string) => void
  agents: Array<{ id: string; name: string; description: string }>
}) {
  return (
    <div className="flex w-full max-w-xs flex-col items-center gap-1.5">
      <p className="text-[11px] uppercase tracking-wide text-faint">Agent</p>
      <select
        value={selected}
        onChange={(e) => onChange(e.target.value)}
        className="w-full max-w-full truncate rounded-md border border-border bg-bg px-2 py-1.5 text-[13px] text-ink outline-none"
      >
        {agents.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} — {a.description}
          </option>
        ))}
      </select>
    </div>
  )
}
