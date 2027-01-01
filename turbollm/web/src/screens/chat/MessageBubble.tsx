import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref, type RefObject } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, FileText, GitBranch, HelpCircle, Loader2, Pencil, RefreshCw, Trash2, XCircle } from 'lucide-react'
import type { ClaimVerdict, LiveToolCall, Message, MessageStats, ResearchMeta, ResearchSource, ToolCallRecord, ToolOutput } from '../../lib/chat-types'
import type { LiveBlock } from '../../lib/live-timeline'
import type { LiveWait } from '../../lib/live-generation'
import { LiveGenerationCard, MessageGenerations } from '../../media/chat/MessageGenerations'
import { WaitingNotice } from '../../media/chat/WaitingNotice'
import { GenerateCallRow, promptOf } from '../../media/chat/GenerateCallRow'
import { placedNotRunCalls, replySegments } from '../../media/chat/reply-segments'
import { activateVariant, getMessageVariants } from '../../lib/chat-api'
import { Button } from '../../components/ui/button'
import { CopyButton } from '../../components/ui/copy-button'
import { ArtifactCard, isArtifactLang } from '../../components/ArtifactCard'
import { isRoutineConfirmTool, isSupersededUpdatePreview, RoutineConfirmToolCard } from '../../components/routines/RoutineConfirmToolCard'
import { READ_FOLDER_FILE, friendlyName } from '../../lib/tool-explain'
import { AttachmentAudio, isAudioAttachment } from './AttachmentAudio'
import { AttachmentImage, isDownloadAttachment, isImageAttachment } from './AttachmentImage'
import { AttachmentDownload } from './AttachmentDownload'
import { NoAnswerNotice } from './NoAnswerNotice'
import { SpeakButton } from './SpeakButton'
import { visibleReplyText } from './visible-reply-text'
import { isLoadableImageSource } from './markdown-image-source'
import { ApiError, track } from '../../lib/api'
import { toast } from '../../components/ui/sonner'
import { saveThinkingBlockHeight, useThinkingBlockHeight } from '../../lib/thinking-block-size'
import { useFolderFiles } from '../../lib/chat-queries'
import type { FolderFile } from '@contract/folder-files'
import { useFolderFilesPanel } from './folder-files/useFolderFilesPanel'

// ── Thinking block ────────────────────────────────────────────────────────────

function ThinkingBlock({ reasoning, thinkMs, streaming, showThinking = true }: { reasoning: string; thinkMs?: number; streaming?: boolean; showThinking?: boolean }) {
  // Collapsed by default. Once open it grows with the reasoning, so the chat's own scroll follows
  // it as it streams, until the reader drags it to a size; that size is then remembered and shared
  // by every block. A fixed-height box made fast reasoning impossible to skim (GitHub #52).
  const [open, setOpen] = useState(false)
  const reasoningRef = useRef<HTMLPreElement>(null)
  const chosenHeight = useThinkingBlockHeight()
  // The text box only exists while it is open AND thinking is shown; switching the setting off and on
  // gives a new element, so the hooks must be told, or they keep watching the removed one.
  const showingText = open && showThinking
  useRememberDraggedHeight(reasoningRef, showingText)
  useFollowStreamingText(reasoningRef, showingText && !!streaming, reasoning)
  const label = thinkMs ? `Thought for ${(thinkMs / 1000).toFixed(1)}s` : streaming ? 'Thinking…' : 'Thinking'
  // When thinking is globally hidden, show only the stats line (no expand toggle).
  if (!showThinking) {
    return (
      <div className="mb-3 text-[12px] font-medium text-faint px-0 py-0.5">
        {label}
      </div>
    )
  }
  return (
    <div className="mb-3 rounded-lg border border-border bg-panel-2">
      <button
        type="button"
        onClick={() => { track('chat', 'toggle_thinking_block'); setOpen((o) => !o) }}
        className="flex w-full items-center gap-1.5 px-3 py-2 text-[12px] font-medium text-muted hover:text-ink"
      >
        <ChevronDown size={13} className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
        {label}
        {streaming && !open && <span className="tllm-pulse ml-0.5">·</span>}
      </button>
      {open && (
        <pre
          ref={reasoningRef}
          style={chosenHeight ? { height: chosenHeight } : undefined}
          className="min-h-12 resize-y overflow-auto px-3 pb-3 font-mono text-[12px] leading-relaxed text-muted whitespace-pre-wrap break-words"
        >
          {reasoning}
        </pre>
      )}
    </div>
  )
}

// The browser gives the block an inline height only when the reader drags its handle; the text
// growing changes its size without one, so that is how a drag is told from growth.
function useRememberDraggedHeight(block: RefObject<HTMLElement | null>, open: boolean) {
  useEffect(() => {
    const element = block.current
    if (!open || !element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (element.style.height) saveThinkingBlockHeight(parseFloat(element.style.height))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [block, open])
}

// Once the reader has set a size the text scrolls inside the block, so keep the newest text in view.
function useFollowStreamingText(block: RefObject<HTMLElement | null>, following: boolean, text: string) {
  useEffect(() => {
    if (following && block.current) block.current.scrollTop = block.current.scrollHeight
  }, [block, following, text])
}

// ── Stats row ─────────────────────────────────────────────────────────────────

/** `errorShown`: the bubble shows the error card ("Generation failed or was stopped.") in place of its content. */
function StatsRow({ stats, errorShown }: { stats: Partial<MessageStats>; errorShown: boolean }) {
  const parts: string[] = []
  if (stats.tps)          parts.push(`${stats.tps.toFixed(1)} tok/s`)
  if (stats.promptTps)    parts.push(`${stats.promptTps.toFixed(0)} tok/s prefill`)
  if (stats.ttftMs != null && stats.ttftMs > 0) parts.push(`${(stats.ttftMs / 1000).toFixed(2)}s TTFT`)
  if (stats.promptTokens != null && stats.genTokens != null) parts.push(`${stats.promptTokens}+${stats.genTokens} tokens`)
  if (stats.cachedTokens != null && stats.cachedTokens > 0) {
    const pct = stats.promptTokens ? Math.round((stats.cachedTokens / stats.promptTokens) * 100) : 0
    parts.push(`${stats.cachedTokens} cached${pct ? ` (${pct}%)` : ''}`)
  }
  if (stats.totalMs)      parts.push(`${(stats.totalMs / 1000).toFixed(1)}s total`)

  // A reply cut off by a daemon kill after one of its partial saves is reconciled to exactly `{"aborted":true}` with
  // its text kept (db.ts abortUnfinishedReplies): no numbers to list, so the row showed nothing and the reply read as
  // finished. It shows the stopped mark alone, unless the error card above already says it was stopped.
  const stopped = stats.aborted || stats.interrupted
  if (!parts.length && !(stopped && !errorShown)) return null

  const tooltip = [
    stats.model       ? `Model: ${stats.model}` : '',
    stats.promptMs    ? `Prefill: ${stats.promptMs.toFixed(0)}ms` : '',
    stats.genMs       ? `Gen: ${stats.genMs.toFixed(0)}ms` : '',
    stats.ctxUsed != null ? `Context: ${stats.ctxUsed} / ${stats.ctxMax}` : '',
    stats.interrupted ? 'Interrupted by the user: only what they heard was kept' : stats.aborted ? 'Aborted' : '',
  ].filter(Boolean).join('\n')

  return (
    <div className="mt-2 text-[11px] text-faint" title={tooltip}>
      {parts.join(' · ')}
      {stopped && <span className={parts.length ? 'ml-2' : ''} style={{ color: 'var(--warn)' }}>{stoppedMark(stats, parts.length > 0)}</span>}
    </div>
  )
}

/** Why a reply with nothing in it is empty. */
function emptyReplyText(stats: Partial<MessageStats>): string {
  if (stats.interrupted) return 'Interrupted before any of this reply was heard.'
  return stats.aborted ? 'Generation failed or was stopped.' : 'This message is empty.'
}

/** A reply the user interrupted in a voice conversation (ADR-464) says so; any other stopped reply says it stopped. */
function stoppedMark(stats: Partial<MessageStats>, afterStats: boolean): string {
  if (stats.interrupted) return afterStats ? '· interrupted' : 'Interrupted'
  return afterStats ? '· aborted' : 'Stopped'
}

// ── Markdown renderer ─────────────────────────────────────────────────────────

/** Reconstruct raw text from a markdown code block's children. `rehypeHighlight`
 *  tokenizes code into nested <span> elements, so `children` is a React node tree,
 *  not a string — `String(children)` yields "[object Object]". Walk it to get the
 *  original source back (highlight.js wraps text, never drops characters). */
function childrenToString(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(childrenToString).join('')
  if (typeof node === 'object' && 'props' in node) {
    return childrenToString((node as { props?: { children?: ReactNode } }).props?.children)
  }
  return ''
}

// Exported (in addition to the default export usage below) so CodeTranscript.tsx
// can render assistant prose with the exact same renderer chat uses, rather than
// a second markdown pipeline — Code mode's commentary is genuinely the same kind
// of content chat's is, just presented in a different frame around it.
export const Markdown = memo(function Markdown({ children, streaming, mayLoadImage }: {
  children: string
  streaming?: boolean
  /** Which image sources may load; any other image is shown as its alt text (a chat reply's rule, MGCH-C-095). Unset,
   *  every image renders. */
  mayLoadImage?: (src: string) => boolean
}) {
  // Built once per `streaming` value, not per render: react-markdown uses these as element
  // TYPES, so a fresh map on every streamed token made React unmount and remount every code
  // block, link and table (resetting a sideways-scrolled code line, a selection, the copy
  // button's state) instead of reconciling them.
  const components = useMemo<Components>(() => ({
    a: ({ children, href }) => (
      // Styling comes entirely from the unlayered .prose-tllm a rules (index.css);
      // this override exists only to force new-tab + noopener on every link.
      <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    ),
    code: ({ className, children, ...props }) => {
      // A fenced block without a language tag has no className — detect it by
      // checking for a trailing newline, which react-markdown always appends to
      // block code. Inline code never contains newlines in practice.
      const hasLang = !!className?.includes('language-')
      const isBlock = hasLang || (typeof children === 'string' && children.includes('\n'))
      if (!isBlock) return <code className="rounded bg-panel-2 px-1 py-0.5 font-mono text-[0.88em]" {...props}>{children}</code>
      // rehypeHighlight rewrites the class to "hljs language-html", so a plain
      // `.replace('language-','')` leaves "hljs html" and breaks artifact detection.
      // Pull just the language token out of whatever classes are present.
      const lang = className?.match(/language-(\S+)/)?.[1] ?? ''
      const artifactType = isArtifactLang(lang)
      if (artifactType) {
        // While the message is still streaming, the artifact code is partial and
        // re-parsed every token — rendering the live iframe makes it flicker. Show
        // a calm placeholder; the real preview mounts once when generation finishes.
        if (streaming) {
          return (
            <div className="my-2 flex items-center gap-2 rounded-lg border border-border bg-panel-2 px-3 py-2 text-[12px] text-muted">
              <Loader2 size={12} className="animate-spin" />
              Generating artifact…
            </div>
          )
        }
        return <ArtifactCard lang={lang} code={childrenToString(children).replace(/\n$/, '')} />
      }
      return (
        <div className="relative my-2 overflow-hidden rounded-md border border-border bg-[var(--code-bg)]">
          <div className="flex items-center justify-between border-b border-border bg-panel-2 px-3 py-1 font-mono text-[12px] text-muted">
            <span>{lang}</span>
            <CopyButton text={childrenToString(children)} size={12} screen="chat" />
          </div>
          <div className="overflow-x-auto overscroll-x-contain" onScroll={e => e.stopPropagation()}>
            <code className={`${className ?? ''} block p-3 font-mono text-[13px] leading-relaxed whitespace-pre`} {...props}>{children}</code>
          </div>
        </div>
      )
    },
    pre: ({ children }) => <>{children}</>,
    // Borders/padding/font-size/weight for table cells come from the unlayered
    // .prose-tllm table/th/td rules (index.css) — only what prose doesn't set
    // stays here: the scroll wrapper, full width, header tint, left-aligned th
    // (UA default centers th). td needs no override at all anymore.
    table: ({ children }) => <div className="overflow-x-auto my-2"><table className="w-full text-[13px]">{children}</table></div>,
    th: ({ children }) => <th className="bg-panel-2 text-left">{children}</th>,
    ...(mayLoadImage ? { img: ({ src, alt, title }) => (typeof src === 'string' && mayLoadImage(src) ? <img src={src} alt={alt ?? ''} title={title} /> : alt || null) } : {}),
  }), [streaming, mayLoadImage])
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeHighlight]}
      components={components}
    >
      {children}
    </ReactMarkdown>
  )
})

/** A chat reply's text: its markdown images load only from absolute http or https sources (MGCH-C-095). */
function ReplyMarkdown({ children, streaming }: { children: string; streaming?: boolean }) {
  return <Markdown streaming={streaming} mayLoadImage={isLoadableImageSource}>{children}</Markdown>
}

// ── Tool call cards ───────────────────────────────────────────────────────────

type CardCall = {
  id: string
  name: string
  /** The tool call's INPUT parameters, as the model sent them. Carried because the routine
   *  confirm gate reads `args.routineId` off an `update_routine` call — see
   *  RoutineConfirmToolCard.tsx. `LiveToolCall` already had this field; `CardCall` did not. */
  args: Record<string, unknown>
  status: 'pending' | 'done' | 'error' | 'awaiting_approval'
  result?: string
  /** A generate call that never ran (MGCH-C-090): shown as its not-run row. */
  notRun?: ToolCallRecord['notRun']
  /** run_python only: the files the run handed back (attachment references), images and downloads. */
  files?: string[]
  /** run_python only: each of `files` with the name the code gave it. */
  outputs?: ToolOutput[]
  /** run_python only: the files not kept, the chat's files having reached their limit. */
  notKept?: string[]
  /** Code mode only — pi's edit tool real diff output (turbollm/src/code/code-session.ts). */
  diff?: string
  /** Set only by the completed-message mapping below, which is the only place with SIBLING
   *  context: this update_routine PREVIEW's change was already applied by a later call in the
   *  same message, so its confirm gate must not render. See `isSupersededUpdatePreview`. */
  supersededPreview?: boolean
}

// ── Diff view (Code mode) ───────────────────────────────────────────────────────
//
// Renders pi's own unified-diff output for the edit tool — no diffing is computed
// client-side, this just colors the lines pi already produced. Handles the standard
// unified-diff line prefixes (+/-/space, @@ hunk headers, \ no-newline markers);
// anything else (e.g. a stray blank line) renders as plain context.
function DiffView({ diff }: { diff: string }) {
  const lines = diff.replace(/\n$/, '').split('\n')
  return (
    <div className="max-h-64 overflow-auto border-t border-border font-mono text-[11px] leading-relaxed">
      {lines.map((line, i) => {
        let style: CSSProperties = { color: 'var(--muted)' }
        if (line.startsWith('+++') || line.startsWith('---')) {
          style = { color: 'var(--faint)' }
        } else if (line.startsWith('@@')) {
          style = { color: 'var(--accent)', background: 'color-mix(in srgb, var(--accent) 8%, transparent)' }
        } else if (line.startsWith('+')) {
          style = { color: 'var(--ok)', background: 'color-mix(in srgb, var(--ok) 8%, transparent)' }
        } else if (line.startsWith('-')) {
          style = { color: 'var(--err)', background: 'color-mix(in srgb, var(--err) 8%, transparent)' }
        }
        return (
          <div key={i} className="whitespace-pre px-3 py-[1px]" style={style}>
            {line || ' '}
          </div>
        )
      })}
    </div>
  )
}

/** The files a run_python call handed back, shown under its card whether or not the card is expanded: its images as
 *  pictures, its CSV, JSON, text and Python files as downloads under the names the code gave them, and a warning naming
 *  the files the chat had no room for. */
function ToolFiles({ files, outputs, notKept }: { files?: string[]; outputs?: ToolOutput[]; notKept?: string[] }) {
  const images = files?.filter(isImageAttachment) ?? []
  const downloads = outputs?.filter((o) => isDownloadAttachment(o.file)) ?? []
  if (!images.length && !downloads.length && !notKept?.length) return null
  return (
    <div className="flex flex-col gap-2 border-t border-border px-3 py-2">
      {notKept && notKept.length > 0 && (
        <p className="flex min-w-0 items-start gap-1.5 text-[11px] leading-snug text-warning">
          <AlertTriangle size={12} className="mt-px shrink-0" />
          <span className="min-w-0 break-words">
            Not kept, this chat's files have reached their limit: {notKept.join(', ')}. Deleting older messages with files makes room.
          </span>
        </p>
      )}
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((f) => <AttachmentImage key={f} attachment={f} />)}
        </div>
      )}
      {downloads.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {downloads.map((o) => <AttachmentDownload key={`${o.name}\n${o.file}`} output={o} />)}
        </div>
      )}
    </div>
  )
}

/** The chat's folder as the card sees it: `undefined` when the caller does not say (no button), `null` when the chat is
 *  in no folder (a disabled button), else the folder's id. The card never looks the folder up anywhere else. */
type ChatFolderId = string | null | undefined

const NOT_IN_A_FOLDER = 'File is no longer in a folder'
const OPEN_FILE_CLASS = 'inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[12px] text-accent hover:bg-panel disabled:cursor-not-allowed disabled:text-faint disabled:hover:bg-transparent'

/** "Open <name>" under a read_folder_file card (GitHub #341): opens the Files panel on that file in the chat's folder. */
function FolderFileOpener({ call, chatFolderId }: { call: CardCall; chatFolderId: ChatFolderId }) {
  const fileName = call.args.name
  if (call.name !== READ_FOLDER_FILE || typeof fileName !== 'string' || chatFolderId === undefined) return null
  return (
    <div className="border-t border-border px-2 py-1">
      {chatFolderId === null
        ? (
          <button type="button" disabled title={NOT_IN_A_FOLDER} aria-label={`Open ${fileName} (${NOT_IN_A_FOLDER})`} className={OPEN_FILE_CLASS}>
            <FileText size={12} /> Open {fileName}
          </button>
        )
        : <OpenFolderFileButton fileName={fileName} folderId={chatFolderId} />}
    </div>
  )
}

function OpenFolderFileButton({ fileName, folderId }: { fileName: string; folderId: string }) {
  const { data: list } = useFolderFiles(folderId)
  const { openFile, openFolder } = useFolderFilesPanel()
  const open = () => {
    const file = findFolderFileByName(list?.files ?? [], fileName)
    if (file) openFile(folderId, file.id)
    else openFolder(folderId)
  }
  return (
    <button type="button" onClick={open} className={OPEN_FILE_CLASS}>
      <FileText size={12} /> Open {fileName}
    </button>
  )
}

/** Exact name first, then case-insensitive: the order the daemon resolves the model's `name` in. */
function findFolderFileByName(files: FolderFile[], name: string): FolderFile | undefined {
  const lower = name.toLowerCase()
  return files.find((file) => file.name === name) ?? files.find((file) => file.name.toLowerCase() === lower)
}

/** How much of a failed call's reason its card shows unopened. */
const ERROR_LINE_CHARS = 300

function ToolCallCard({ call, chatFolderId }: { call: CardCall; chatFolderId?: ChatFolderId }) {
  const [expanded, setExpanded] = useState(false)
  const hasDiff = !!call.diff?.trim()
  const hasOutput = !!(call.result?.length) || hasDiff
  const awaitingApproval = call.status === 'awaiting_approval'

  const generic = (
    <div
      data-testid={call.status === 'error' ? 'chat.tool_call.failed' : undefined}
      className="overflow-hidden rounded-lg border bg-panel-2"
      style={awaitingApproval ? { borderColor: 'var(--warn)', background: 'color-mix(in srgb, var(--warn) 6%, transparent)' } : { borderColor: 'var(--border)' }}
    >
      <button
        type="button"
        onClick={() => { if (hasOutput) { track('chat', 'toggle_tool_call_detail'); setExpanded((e) => !e) } }}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left"
        style={{ cursor: hasOutput ? 'pointer' : 'default' }}
      >
        {call.status === 'pending'            && <Loader2 size={12} className="shrink-0 animate-spin" style={{ color: 'var(--accent)' }} />}
        {call.status === 'done'               && <CheckCircle2 data-testid="chat.tool_call.done_mark" size={12} className="shrink-0" style={{ color: 'var(--ok)' }} />}
        {call.status === 'error'              && <XCircle size={12} className="shrink-0" style={{ color: 'var(--err)' }} />}
        {call.status === 'awaiting_approval'  && <HelpCircle size={12} className="shrink-0" style={{ color: 'var(--warn)' }} />}
        <span className="font-mono text-[12px] font-medium text-ink">{friendlyName(call.name)}</span>
        <span data-testid="chat.tool_call.status" className="text-[11px] text-faint">
          {call.status === 'pending' ? 'running…' : call.status === 'error' ? 'error' : call.status === 'awaiting_approval' ? 'waiting on you' : 'done'}
        </span>
        {hasOutput && (
          <ChevronDown
            size={11}
            className={`ml-auto shrink-0 text-faint transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        )}
      </button>
      {/* A failed call says why without opening it (MGCH-C-005): the reason the daemon kept as its error. */}
      {call.status === 'error' && call.result && !expanded && <p className="px-3 pb-1.5 text-[12px] text-err">{call.result.slice(0, ERROR_LINE_CHARS)}</p>}
      <ToolFiles files={call.files} outputs={call.outputs} notKept={call.notKept} />
      <FolderFileOpener call={call} chatFolderId={chatFolderId} />
      {expanded && hasDiff && <DiffView diff={call.diff!} />}
      {expanded && !hasDiff && call.result && (
        <pre className="max-h-48 overflow-auto border-t border-border px-3 pb-3 pt-2 font-mono text-[11px] leading-relaxed text-muted whitespace-pre-wrap">
          {call.result.length > 2000 ? `${call.result.slice(0, 2000)}\n…(truncated)` : call.result}
        </pre>
      )}
    </div>
  )

  // Task 8: create_routine/update_routine get an inline confirm gate instead of the generic card.
  // Branching AFTER every hook above has run, per this file's hooks-safety rule — and on the tool
  // NAME only, which never changes for a given call, so the component type at this position is
  // stable across the running→done transition. The wrapper owns every other decision (has the call
  // finished? did it succeed? is the routine still fetchable?) and renders `generic` when the
  // answer is no. `generic` is only an element description — building it costs nothing when the
  // confirm card wins.
  if (call.notRun) return <GenerateCallRow tool={call.name} prompt={promptOf(call.args)} reason={call.notRun} />
  if (isRoutineConfirmTool(call.name)) return <div data-testid="chat.tool_call"><RoutineConfirmToolCard call={call} fallback={generic} superseded={call.supersededPreview} /></div>
  return <div data-testid="chat.tool_call">{generic}</div>
}

function ToolCallsPanel({ calls, chatFolderId }: { calls: CardCall[]; chatFolderId: ChatFolderId }) {
  if (!calls.length) return null
  return (
    <div className="mb-3 space-y-1">
      {calls.map((c) => <ToolCallCard key={c.id} call={c} chatFolderId={chatFolderId} />)}
    </div>
  )
}

// ── Live inline tool step (streaming) ─────────────────────────────────────────

/** Re-renders every second while `active`, so a long step never looks frozen. */
function useElapsedSeconds(active: boolean): number {
  const [, tick] = useState(0)
  const start = useRef<number | null>(null)
  useEffect(() => {
    if (!active) { start.current = null; return }
    start.current = Date.now()
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [active])
  if (!active || start.current == null) return 0
  return Math.floor((Date.now() - start.current) / 1000)
}

/** One tool call rendered inline in the streaming flow, with a live spinner +
 *  elapsed timer while it runs and an expandable result once it settles. */
function InlineToolStep({ call, superseded }: { call: LiveToolCall; superseded?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const pending = call.status === 'pending'
  const hasDiff = !!call.diff?.trim()
  const hasOutput = !!call.result?.length || hasDiff
  const elapsed = useElapsedSeconds(pending)
  const generic = (
    <div className="my-1.5 overflow-hidden rounded-lg border border-border bg-panel-2">
      <button
        type="button"
        onClick={() => { if (hasOutput) { track('chat', 'toggle_tool_call_detail'); setExpanded((e) => !e) } }}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left"
        style={{ cursor: hasOutput ? 'pointer' : 'default' }}
      >
        {pending && <Loader2 size={13} className="shrink-0 animate-spin" style={{ color: 'var(--accent)' }} />}
        {call.status === 'done'  && <CheckCircle2 data-testid="chat.tool_call.done_mark" size={13} className="shrink-0" style={{ color: 'var(--ok)' }} />}
        {call.status === 'error' && <XCircle size={13} className="shrink-0" style={{ color: 'var(--err)' }} />}
        <span className="font-mono text-[12px] font-medium text-ink">{friendlyName(call.name)}</span>
        <span data-testid="chat.tool_call.status" className="text-[11px]" style={{ color: pending ? 'var(--accent)' : 'var(--faint)' }}>
          {pending ? 'running…' : call.status === 'error' ? 'error' : 'done'}
        </span>
        {pending && elapsed > 0 && <span className="text-[11px] text-faint">· {elapsed}s</span>}
        {hasOutput && (
          <ChevronDown
            size={11}
            className={`ml-auto shrink-0 text-faint transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        )}
      </button>
      <ToolFiles files={call.files} outputs={call.outputs} notKept={call.notKept} />
      {expanded && hasDiff && <DiffView diff={call.diff!} />}
      {expanded && !hasDiff && call.result && (
        <pre className="max-h-48 overflow-auto border-t border-border px-3 pb-3 pt-2 font-mono text-[11px] leading-relaxed text-muted whitespace-pre-wrap">
          {call.result.length > 2000 ? `${call.result.slice(0, 2000)}\n…(truncated)` : call.result}
        </pre>
      )}
    </div>
  )

  // Same Task 8 branch as ToolCallCard's, after every hook (including useElapsedSeconds) has run.
  if (call.status === 'not_run' && call.notRun) return <GenerateCallRow tool={call.name} prompt={promptOf(call.args)} reason={call.notRun} />
  if (isRoutineConfirmTool(call.name)) return <div data-testid="chat.tool_call"><RoutineConfirmToolCard call={call} fallback={generic} superseded={superseded} /></div>
  return <div data-testid="chat.tool_call">{generic}</div>
}

// ── F-021: Confidence badge ───────────────────────────────────────────────────

function ConfidenceBadge({ confidence }: { confidence: number }) {
  const pct = Math.round(confidence * 100)
  const isHigh = confidence >= 0.8
  return (
    <span
      title="Model's self-assessed confidence. A local LLM never reaches 1.0 — that's expected."
      className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium"
      style={{
        background: isHigh ? 'color-mix(in srgb, var(--accent) 15%, transparent)' : 'color-mix(in srgb, var(--warn) 15%, transparent)',
        color: isHigh ? 'var(--accent)' : 'var(--warn)',
        border: `1px solid ${isHigh ? 'color-mix(in srgb, var(--accent) 30%, transparent)' : 'color-mix(in srgb, var(--warn) 30%, transparent)'}`,
      }}
    >
      Confidence {pct}%
    </span>
  )
}

// ── F-021: Sources panel ──────────────────────────────────────────────────────

function SourceRow({ source, idx }: { source: ResearchSource; idx: number }) {
  const [open, setOpen] = useState(false)
  const scoreColor = source.relevanceScore >= 0.7 ? 'var(--accent)' : source.relevanceScore >= 0.5 ? 'var(--warn)' : 'var(--faint)'
  return (
    <div className="rounded border border-border bg-panel-2 overflow-hidden">
      <button
        type="button"
        onClick={() => { track('chat', 'toggle_source_row'); setOpen((o) => !o) }}
        className="flex w-full items-start gap-2 px-3 py-1.5 text-left text-[12px]"
      >
        <span className="shrink-0 font-mono text-faint">{idx + 1}.</span>
        <span className="min-w-0 flex-1">
          <span className="font-medium text-ink truncate block">{source.title || source.domain}</span>
          <a
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-faint hover:text-accent truncate block"
            onClick={(e) => e.stopPropagation()}
          >
            {source.domain}
          </a>
        </span>
        <span
          className="shrink-0 rounded px-1 py-0.5 text-[10px] font-medium"
          style={{ background: 'color-mix(in srgb, currentColor 12%, transparent)', color: scoreColor }}
        >
          {Math.round(source.relevanceScore * 100)}%
        </span>
        {open ? <ChevronDown size={11} className="shrink-0 text-faint mt-0.5" /> : <ChevronRight size={11} className="shrink-0 text-faint mt-0.5" />}
      </button>
      {open && (
        <p className="border-t border-border px-3 pb-2 pt-1.5 text-[11px] leading-relaxed text-muted">
          {source.passage || '(no passage)'}
        </p>
      )}
    </div>
  )
}

function SourcesPanel({ meta }: { meta: ResearchMeta }) {
  const [open, setOpen] = useState(false)
  const sources = meta.sources ?? []
  if (sources.length === 0) return null
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => { track('chat', 'toggle_sources_panel'); setOpen((o) => !o) }}
        className="flex items-center gap-1 text-[12px] text-muted hover:text-ink"
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span>Sources [{sources.length}]</span>
      </button>
      {open && (
        <div className="mt-1.5 space-y-1">
          {sources.map((s, i) => (
            <SourceRow key={s.url} source={s} idx={i} />
          ))}
        </div>
      )}
    </div>
  )
}

// ── F-022: Annotated reply with inline referee badges ─────────────────────────

function AnnotatedReply({ content, verdicts }: { content: string; verdicts: ClaimVerdict[] }) {
  if (!verdicts.length) return <ReplyMarkdown>{content}</ReplyMarkdown>

  // Build a lookup: sentence → verdict
  const verdictMap = new Map<string, ClaimVerdict>()
  for (const v of verdicts) {
    verdictMap.set(v.sentence.trim(), v)
  }

  // Split content into sentences preserving delimiters, then annotate verified/unverified
  const parts: Array<{ text: string; verdict?: 'verified' | 'unverified' }> = []
  let remaining = content
  for (const [sentence, v] of verdictMap) {
    const idx = remaining.indexOf(sentence)
    if (idx === -1) continue
    if (idx > 0) parts.push({ text: remaining.slice(0, idx) })
    parts.push({ text: sentence, verdict: v.verdict === 'uncited' ? undefined : v.verdict })
    remaining = remaining.slice(idx + sentence.length)
  }
  if (remaining) parts.push({ text: remaining })

  return (
    <>
      {parts.map((p, i) => (
        <span key={i} className="relative">
          {p.verdict === 'verified' && (
            <span
              title="Claim found in cited source"
              className="inline-block text-[9px] font-bold ml-0.5 mr-0.5 align-super"
              style={{ color: 'var(--ok)' }}
            >✓</span>
          )}
          {p.verdict === 'unverified' && (
            <span
              title="Could not verify this claim in the cited source — check manually"
              className="inline-block text-[9px] font-bold ml-0.5 mr-0.5 align-super"
              style={{ color: 'var(--warn)' }}
            >?</span>
          )}
          <ReplyMarkdown>{p.text}</ReplyMarkdown>
        </span>
      ))}
    </>
  )
}

// ── Streaming message (in-progress) ──────────────────────────────────────────

export function StreamingBubble({
  timeline,
  reasoning,
  progress,
  liveGenTps,
  genTokens,
  voiceMode = false,
  convId,
  assistantId,
  waiting = null,
}: {
  timeline: LiveBlock[]
  reasoning: string
  progress: { phase: string; pct: number; tps: number } | null
  liveGenTps: number
  genTokens: number
  /** A voice conversation is on: its overlay shows the activity, so this bubble shows no spinner or prefill bar. */
  voiceMode?: boolean
  /** The chat and the reply, for the reply's generation cards (media-generation/chat). */
  convId?: string
  assistantId?: string
  /** The reply waits for the chat model, swapped out for media generation (MGCH-C-050). */
  waiting?: LiveWait | null
}) {
  const isPrefill = !!progress && progress.phase === 'prompt'
  const hasTool = timeline.some((b) => b.kind === 'tool')
  const pendingTool = timeline.some((b) => b.kind === 'tool' && b.call.status === 'pending')
  const generating = liveGenTps > 0
  // Same superseded-preview suppression the completed path applies, for the case where the model
  // previews AND applies an update inside one streaming turn — both blocks are on screen at once.
  const liveCalls = timeline.flatMap((b) => (b.kind === 'tool' ? [b.call] : []))
  const supersededCallIds = new Set(
    liveCalls.filter((_, i) => isSupersededUpdatePreview(liveCalls, i)).map((c) => c.id),
  )

  return (
    <div data-testid="chat.message.assistant" className="min-w-0 pt-0.5">
      {reasoning?.trim() && <ThinkingBlock reasoning={reasoning} streaming />}

      {/* Interleaved timeline: text the model wrote and tools it ran, in order */}
      {timeline.map((b, i) =>
        b.kind === 'text'
          ? (b.text
              ? <div key={i} data-testid="chat.reply.text" className="prose-tllm text-[15px] leading-[1.7] text-ink"><ReplyMarkdown streaming>{b.text}</ReplyMarkdown></div>
              : null)
          : b.kind === 'tool'
            ? <InlineToolStep key={b.call.id} call={b.call} superseded={supersededCallIds.has(b.call.id)} />
            : b.kind === 'generation' && convId && assistantId
              ? <LiveGenerationCard key={b.part.partId} part={b.part} convId={convId} messageId={assistantId} />
              : null, // 'turn' round-divider blocks are Code-only; chat never emits them
      )}
      {waiting && <WaitingNotice wait={waiting} />}

      {/* Prefill progress bar */}
      {isPrefill && !voiceMode && (
        <div className="mt-2 space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] text-faint">
            <Loader2 size={11} className="animate-spin" style={{ color: 'var(--accent)' }} />
            <span>Processing prompt</span>
            <span className="font-medium" style={{ color: 'var(--ink)' }}>{progress.pct}%</span>
            {progress.tps > 0 && <span>· {progress.tps.toFixed(0)} tok/s prefill</span>}
          </div>
          <div className="h-[3px] w-full overflow-hidden rounded-full" style={{ background: 'var(--border)' }}>
            <div
              className="h-full rounded-full transition-all duration-200"
              style={{ width: `${progress.pct}%`, background: 'var(--accent)' }}
            />
          </div>
        </div>
      )}

      {/* Always-on activity line — guarantees the bubble never looks hung.
          While a tool is running its inline step shows the spinner, so we only
          need a foot line for active generation and the gaps between steps. */}
      {!isPrefill && !pendingTool && !voiceMode && (
        generating ? (
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-faint">
            <span className="tllm-pulse">·</span>
            {genTokens > 0 && <span className="font-medium" style={{ color: 'var(--ink)' }}>{genTokens} tok</span>}
            <span>· {liveGenTps.toFixed(1)} tok/s</span>
          </div>
        ) : (
          <div className="mt-1.5 flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--accent)' }}>
            <Loader2 size={12} className="animate-spin" />
            <span>{hasTool ? 'Working…' : reasoning ? 'Generating…' : 'Thinking…'}</span>
          </div>
        )
      )}
    </div>
  )
}

// ── Edit-box geometry helpers ───────────────────────────────────────────────────
//
// Pure DOM helpers shared by the edit-click measurement and the column re-fit. They close
// over nothing, so they live at module level rather than as per-render component closures.

/** Content-box width of `col` (clientWidth minus horizontal padding): the width the
 *  message bubbles actually occupy inside it. */
function colContentWidth(col: HTMLElement | null): number | null {
  if (!col) return null
  const s = getComputedStyle(col)
  return col.clientWidth - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0)
}

/** The bubble root: the nearest `.group`-class ancestor of `node`. */
function bubbleRootOf(node: HTMLElement | null): HTMLElement | null {
  let b = node
  while (b && !(b.className || '').toString().includes('group')) b = b.parentElement
  return b
}

// ── Edit textarea ─────────────────────────────────────────────────────────────
//
// Editing a message used to drop it into a fixed 3/4-row box, so anything longer than a few
// lines collapsed into a small scrolling window and you lost sight of the text you came to
// edit. The box is now the SAME size as the message it replaces: the parent pins this
// wrapper to the bubble's measured width and mirrors the bubble's own type metrics (font,
// line-height, padding) into `className`, so the text re-wraps the SAME way it wrapped in
// the bubble — and the parent's fit() then lands the box at the same height, tracking it on
// every keystroke.
//
// There is deliberately NO max-height cap: any cap would shrink a long message back into a
// small scrolling window — the exact collapse this exists to remove. A very tall box pushes
// the composer down, but the composer is disabled while editing, and Ctrl/Cmd+Enter saves
// without scrolling. `overflow-y-auto` stays as a last resort for the transient frames
// between a width change and the re-fit that follows it.
function EditTextarea({
  value,
  onChange,
  onSave,
  onCancel,
  ref,
  className,
  minRows,
}: {
  value: string
  onChange: (v: string) => void
  onSave: () => void
  onCancel: () => void
  ref: Ref<HTMLTextAreaElement>
  /** Type metrics mirroring the display bubble this box replaces (font is in the base). */
  className: string
  minRows: number
}) {
  return (
    <textarea
      ref={ref}
      autoFocus
      className={`w-full resize-none overflow-y-auto rounded-[var(--radius-lg)] border border-accent bg-panel text-[15px] text-ink outline-none ${className}`}
      rows={minRows}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); onSave() }
        if (e.key === 'Escape') onCancel()
      }}
    />
  )
}

// ── Completed message bubble ──────────────────────────────────────────────────

/** PURE (GitHub #177) — is this bubble a placeholder row the daemon is STILL writing into?
 *
 *  The backend inserts the assistant row empty, with `stats: { aborted: false }`, before a single
 *  token exists (chat-routes.ts, `db.addMessage(convId, 'assistant', '', …)`). Any client that is
 *  not the tab which started the stream — after a reload, in a second tab, in a tab that was
 *  backgrounded — has no local `live` entry for it (ChatScreen's `liveByConv` is per-tab React
 *  state), so it fell straight through to the empty-message branch and painted a red
 *  "This message is empty." card over a turn that was generating perfectly well.
 *
 *  All three conditions are required:
 *   - `daemonGenerating` — /api/v1/status reports a `liveGeneration`. That is the DAEMON's view of
 *     the world and it survives reloads, which is precisely what the local state cannot do.
 *   - `isLast` — only the newest bubble can be the one being written into (ChatScreen passes
 *     `isLast={i === arr.length - 1 && !live && !compactingHere}`).
 *   - the row is an UNFINALIZED placeholder — finalization always writes `totalMs`
 *     (chat-routes.ts's stats object sets it unconditionally), so its ABSENCE is the durable
 *     marker for "nothing has finalized this message yet". This is the condition that keeps a
 *     genuinely empty FINISHED message showing its error card even while some other conversation
 *     is generating: `liveGeneration` is engine-wide and carries no conversation id, so the
 *     message row itself has to supply the "this one specifically is unfinished" evidence.
 *
 *  `aborted` is excluded on purpose: a stopped turn is finalized with `aborted: true` and must
 *  keep reading "Generation failed or was stopped." */
export function isAwaitingGeneration(
  message: { stats: Partial<MessageStats> },
  isLast: boolean,
  daemonGenerating: boolean,
): boolean {
  return daemonGenerating && isLast && message.stats?.totalMs === undefined && !message.stats?.aborted
}

/** What stands in for a clip whose player is hidden (hideAudioPlayers) on a message with no words, so the turn is not
 *  an empty hole. `label` is the hidden player's own label. */
function HiddenClipLine({ label }: { label: string }) {
  return <div className="mt-1 text-[13px] leading-[1.5] text-muted">{label}</div>
}

export function MessageBubble({
  message,
  convId,
  isLast,
  onEdit,
  onDelete,
  onRegenerate,
  onFork,
  editingId,
  onEditSave,
  onEditCancel,
  showThinking = true,
  daemonGenerating = false,
  compacting = false,
  hideAudioPlayers = false,
  chatFolderId,
}: {
  message: Message
  /** Needed for the chat-branching variant switcher (GitHub #52); optional so read-only
   *  share views can keep omitting it — the switcher just doesn't render without it. */
  convId?: string
  isLast: boolean
  /** When undefined, edit/delete/regenerate action buttons are hidden (read-only mode). */
  onEdit?: (m: Message) => void
  onDelete?: (m: Message) => void
  onRegenerate?: () => void
  /** "Fork from here" (GitHub issue 323): a new chat with the history up to and including this message. */
  onFork?: (m: Message) => void
  editingId: string | null
  onEditSave: (content: string) => void
  onEditCancel: () => void
  showThinking?: boolean
  /** GitHub #177: the DAEMON reports a generation in flight (`/api/v1/status` → `liveGeneration`).
   *  Defaults to false so every other caller (read-only share view, tests) is unchanged. */
  daemonGenerating?: boolean
  /** A manual Compact of this chat is running: the daemon refuses a version switch and an edit's
   *  Save until it ends (409 compaction_in_progress), so the switcher's arrows and Save are
   *  disabled rather than left to toast that refusal. */
  compacting?: boolean
  /** A hands-free voice conversation with a model that hears and speaks is running: the clips are heard live, so their
   *  players are left off the messages and only the words show. Off, every clip can be replayed. */
  hideAudioPlayers?: boolean
  /** The chat's folder, for a read_folder_file card's "Open <name>" (GitHub #341): omitted, the card shows no button;
   *  `null` (the chat is in no folder), a disabled one. */
  chatFolderId?: string | null
}) {
  const [editDraft, setEditDraft] = useState(message.content)
  const isEditing = editingId === message.id
  // Every edit starts from the message itself. beginEdit (the pencil) resets the draft, but the
  // composer's ArrowUp opens an edit by setting editingId directly — without this it reopened
  // whatever was typed into an earlier, cancelled edit, ready to be sent by "Save & Resend".
  useLayoutEffect(() => {
    if (isEditing) setEditDraft(message.content)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditing])

  // ── Edit-box sizing: the box IS the bubble ──────────────────────────────────────
  //
  // The edit box must end up the SAME size as the display bubble it replaces — same width,
  // same height — instead of a small fixed field. That requires tracking the bubble's real
  // geometry, which the old code never did:
  //
  // WIDTH — the display bubble's width is measured the moment Edit is clicked (displayRef)
  // and pinned onto the edit wrapper (editW; the +2px compensates the textarea's 1px border
  // so the box's USABLE width equals the bubble's usable width and the text re-wraps exactly
  // as it did in the bubble). For user bubbles the pin also fixes a collapse: that column is
  // shrink-to-fit (its width IS its widest child), so the old unpinned width:100% wrapper
  // resolved its percentage against a column as wide as its widest child — the ~160px
  // Save/Cancel button row — leaving the textarea a narrow strip no matter how much text it
  // held. Pinning makes the column follow the box instead.
  //
  // HEIGHT — fit() grows/shrinks the textarea to its full content at the current width, on
  // open and on every keystroke. A pixel height measured at one width goes stale the moment
  // the column width changes (the sidebar is collapsible AND drag-resizable), so while
  // editing we watch the COLUMN — the message list, which is in the DOM in every mode — and
  // re-pin + re-fit when its width changes. (The earlier version watched the textarea itself,
  // but that effect ran once at mount with stable deps — when no textarea was in the DOM yet
  // — and never ran again, so the re-fit was dead code in the real app. With a pinned width
  // the textarea's own width never changes at all, so the column is the only thing to watch.)
  //
  // There is deliberately NO max-height cap (see the EditTextarea doc comment): capping would
  // shrink a long message back into a small scrolling window — the exact collapse this exists
  // to remove.
  const displayRef = useRef<HTMLDivElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const [editW, setEditW] = useState<number | null>(null)
  const clickGeom = useRef<{ bubbleW: number; colW: number } | null>(null)

  const fit = useCallback(() => {
    const el = taRef.current
    if (!el) return
    el.style.height = 'auto'
    // `+ (offsetHeight - clientHeight)` is the 1px top/bottom border: box-sizing is border-box
    // here, so a plain scrollHeight leaves the box 2px short of its own content and the
    // textarea scrolls by a hairline even when everything fits. Resetting to 'auto' before
    // reading scrollHeight is what lets the box shrink again after a deletion, not just grow.
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`
  }, [])
  // Runs at mount, the moment editing starts (isEditing flips), and after every keystroke.
  // fit() bails itself out while the textarea is not mounted.
  useLayoutEffect(() => {
    if (isEditing) fit()
  }, [isEditing, editDraft, fit])

  // Re-pin to a NEW column width. Assistant: the display bubble is full-column-width, so the
  // pin just follows the column. User: the display width is min(longest line, column, cap) —
  // if the cap was already binding at click time it keeps binding (min(column, cap));
  // otherwise the content width is fixed and only a shrinking column can reduce it further.
  const applyPin = useCallback((colW: number) => {
    if (message.role === 'assistant') {
      setEditW(colW + 2)
      return
    }
    const g = clickGeom.current
    if (!g) return
    const cap = (w: number) => Math.min(0.88 * w, 900)
    const capBound = g.bubbleW >= Math.min(g.colW, cap(g.colW)) - 1
    setEditW((capBound ? Math.min(colW, cap(colW)) : Math.min(g.bubbleW, colW, cap(colW))) + 2)
  }, [message.role])

  // Enter edit mode: measure the bubble we are about to replace, pin the box to it.
  const beginEdit = () => {
    const d = displayRef.current
    const colW = colContentWidth(bubbleRootOf(d)?.parentElement ?? null)
    clickGeom.current = d && colW != null ? { bubbleW: d.offsetWidth, colW } : null
    // +2px = the textarea's 1px border on each side (see above). The >0 guard keeps
    // zero-width environments (jsdom) on the unpinned fallback path.
    setEditW(d && d.offsetWidth > 0 ? d.offsetWidth + 2 : null)
    setEditDraft(message.content)
    onEdit?.(message)
  }

  // While editing, re-pin + re-fit whenever the column width changes. The width-only guard
  // (lastW) keeps it from reacting to the height changes we make ourselves.
  useEffect(() => {
    if (!isEditing || typeof ResizeObserver === 'undefined') return
    const el = taRef.current
    if (!el) return
    const col = bubbleRootOf(el)?.parentElement ?? null
    if (!col) return
    let lastW = colContentWidth(col) ?? el.clientWidth
    const ro = new ResizeObserver(() => {
      const cur = taRef.current
      if (!cur) return
      const w = colContentWidth(col)
      if (w == null || w === lastW) return
      lastW = w
      applyPin(w)
      fit()
    })
    ro.observe(col)
    return () => ro.disconnect()
  }, [isEditing, fit, applyPin])

  if (message.role === 'user') {
    return (
      <div data-testid="chat.message.user" className="group flex justify-end gap-2">
        <div className="flex flex-col items-end gap-1">
          {isEditing ? (
            // The wrapper is pinned to the width the display bubble it replaces was actually
            // occupying (beginEdit measures it — see the sizing block above), so the box is
            // the SAME width as the bubble; because the textarea mirrors the bubble's
            // font/leading/padding (px-4 py-2.5 leading-[1.6]), the text re-wraps the same
            // way and the box lands on the same height. The pin also stops this shrink-to-fit
            // column from collapsing to the button row's width. Unpinned (measurement
            // unavailable) it falls back to the old cap behavior.
            <div
              className={editW != null ? undefined : 'w-full max-w-[min(88%,900px)]'}
              style={editW != null ? { width: editW } : undefined}
            >
              <EditTextarea
                ref={taRef}
                className="px-4 py-2.5 leading-[1.6]"
                value={editDraft}
                onChange={setEditDraft}
                onSave={() => onEditSave(editDraft)}
                onCancel={onEditCancel}
                minRows={1}
              />
              <div className="mt-1.5 flex gap-1.5 justify-end">
                <Button size="sm" variant="ghost" onClick={() => { track('chat', 'cancel_edit_message'); onEditCancel() }}>Cancel</Button>
                <Button size="sm" data-testid="chat.message.edit_save" disabled={compacting} onClick={() => { track('chat', 'save_edited_message'); onEditSave(editDraft) }}>Save & Resend</Button>
              </div>
            </div>
          ) : (
            <div className="flex max-w-[min(88%,900px)] flex-col items-end">
              {/* A voice message sent as audio has no words: its player below is the message, not an empty bubble. */}
              {(message.content || !message.attachments?.some(isAudioAttachment)) && (
                <div ref={displayRef} className="whitespace-pre-wrap break-words rounded-[var(--radius-lg)] bg-accent px-4 py-2.5 text-[15px] leading-[1.6] text-on-accent">
                  {message.content}
                </div>
              )}
              {hideAudioPlayers
                ? !message.content && !message.transcript && message.attachments?.some(isAudioAttachment) && <HiddenClipLine label="Voice message" />
                : message.attachments?.filter(isAudioAttachment).map((attachment, i) => (
                  <AttachmentAudio key={`clip-${i}`} attachment={attachment} />
                ))}
              {message.transcript && (
                <div className="mt-1 whitespace-pre-wrap break-words text-right text-[13px] leading-[1.5] text-muted">
                  {message.transcript}
                </div>
              )}
              {message.attachments?.filter(isImageAttachment).map((attachment, i) => (
                <AttachmentImage key={i} attachment={attachment} />
              ))}
              {message.textAttachments?.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1 justify-end">
                  {message.textAttachments.map((name, i) => (
                    <span key={i} className="flex items-center gap-1 rounded border border-border bg-panel-2 px-2 py-0.5 text-[12px] text-muted">
                      <FileText size={11} className="shrink-0" />
                      {name}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          {!isEditing && (
            <div className="flex items-center gap-0.5">
              {convId && message.variantGroup && <VariantSwitcher convId={convId} message={message} disabled={compacting} />}
              <div className="hover-actions flex items-center gap-0.5">
                <CopyButton text={message.content} className="rounded p-1 hover:bg-panel-2" screen="chat" />
                {onEdit && <ActionBtn testId="chat.message.edit" icon={<Pencil size={12} />}  label="Edit"   onClick={() => { track('chat', 'open_edit_message'); beginEdit() }} />}
                {onFork && <ActionBtn testId="chat.message.fork" icon={<GitBranch size={12} />} label="Fork from here" onClick={() => { track('chat', 'fork_message'); onFork(message) }} />}
                {onDelete && <ActionBtn icon={<Trash2 size={12} />} label="Delete" onClick={() => { track('chat', 'delete_message'); onDelete(message) }} destructive />}
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  // Assistant
  const toolCallRecords = message.toolCalls ?? []
  const completedToolCalls: CardCall[] = toolCallRecords.map((tc: ToolCallRecord, i: number) => ({
    id: tc.id,
    name: tc.name,
    // `?? {}` because a record persisted before args were stored (or a hand-built test fixture)
    // can arrive without them; the confirm gate then simply finds no routineId and stays generic.
    args: tc.args ?? {},
    status: tc.error ? 'error' : 'done',
    notRun: tc.notRun,
    result: tc.error ?? tc.result,
    files: tc.files,
    outputs: tc.outputs,
    notKept: tc.notKept,
    diff: tc.diff,
    // The two-phase update protocol leaves BOTH the preview and the apply in a finished
    // transcript. This mapping is the only place that sees the whole list, so it is the only
    // place that can tell the earlier record it has been superseded.
    supersededPreview: isSupersededUpdatePreview(toolCallRecords, i),
  }))
  // A message with no content, no reasoning, and no tool calls has nothing to show — render
  // the same fallback card an aborted-empty finish already used, instead of leaving a blank
  // "phantom" content area that still shows Copy/Edit/Regenerate/Delete on hover (the
  // streaming-side ADR-174 .trim() guard only ever covered the reasoning block above, never
  // this completed-message path).
  // researchMeta excluded (pre-release review, Finding E): a research-only turn can finish
  // with empty content/reasoning but a real sources panel + confidence badge below — showing
  // "This message is empty." above real, populated content would be self-contradictory.
  // A reply spoken by the model: its clip is shown under its words, and is the whole message when it has none.
  const spokenClips = message.attachments?.filter(isAudioAttachment) ?? []
  const replyText = visibleReplyText(message.content ?? '')
  const hasWords = !!replyText.trim()
  // A reply holding generated media (or the cards that make it) has something to show without words.
  const hasGenerations = !!message.generationParts?.length
  // The daemon marked it as ending with no answer (CHEF-C-098): the notice stands where its text would be.
  const showsNoAnswer = !!message.stats.noAnswer && !hasWords && !hasGenerations
  const isEmptyFinish = !hasWords && !message.reasoning?.trim() && completedToolCalls.length === 0 && !message.researchMeta && spokenClips.length === 0 && !hasGenerations
  // GitHub #177: "empty" and "failed" are not the same thing. An empty row whose generation the
  // DAEMON says is still running is simply not finished yet — show the generating affordance, not
  // a red error card. See isAwaitingGeneration for why all three of its conditions are needed.
  const stillGenerating = isEmptyFinish && isAwaitingGeneration(message, isLast, daemonGenerating)
  const hasError = isEmptyFinish && !stillGenerating
  const actsOnContent = !hasError && !stillGenerating && !showsNoAnswer && (hasWords || spokenClips.length === 0)
  // A reply the user interrupted before hearing any of it keeps its thinking and tool steps (only its text is cut): it
  // still says none of it was heard (QA E-33), where a fully empty one says so in the card above.
  const interruptedUnheard = !!message.stats.interrupted && !hasWords && !hasError && !stillGenerating
  const rm: ResearchMeta | undefined = message.researchMeta
  const verdicts = rm?.refereeVerdicts ?? []
  // Generate calls that never ran show at their place in the reply, between the text around them (MGCH-C-091.5).
  const inlineCalls = placedNotRunCalls(message.timeline, toolCallRecords)
  const panelCalls = completedToolCalls.filter((call) => !inlineCalls.has(call.id))
  // Nothing is shown above a reply's first generation card, so it sits where a text reply's first line would (MGCH-C-093.5).
  const leadsWithCard = !message.reasoning?.trim() && panelCalls.length === 0 && inlineCalls.size === 0 && !hasWords
  return (
    <div data-testid="chat.message.assistant" className="group min-w-0 pt-0.5">
      {message.reasoning?.trim() && (
        <ThinkingBlock reasoning={message.reasoning} thinkMs={message.stats.thinkMs} showThinking={showThinking} />
      )}
      <ToolCallsPanel calls={panelCalls} chatFolderId={chatFolderId} />
      {isEditing ? (
        // Pinned to the width the display bubble was occupying (beginEdit); the textarea
        // mirrors the prose display's metrics (leading-[1.7], no padding — the prose column
        // has none) so the text re-wraps the same way and the box lands on the same height.
        <div className="w-full" style={editW != null ? { width: editW } : undefined}>
          <EditTextarea
            ref={taRef}
            className="leading-[1.7]"
            value={editDraft}
            onChange={setEditDraft}
            onSave={() => onEditSave(editDraft)}
            onCancel={onEditCancel}
            minRows={2}
          />
          <div className="mt-1.5 flex gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => { track('chat', 'cancel_edit_message'); onEditCancel() }}>Cancel</Button>
            {/* GitHub #52: unlike a user-message edit, this only fixes the reply's own
                text in place — it doesn't resend or trigger a new generation. */}
            <Button size="sm" disabled={compacting} onClick={() => { track('chat', 'save_edited_reply'); onEditSave(editDraft) }}>Save</Button>
          </div>
        </div>
      ) : hasError ? (
        <div data-testid="chat.reply.error" className="rounded-lg border px-4 py-3 text-[13px]" style={{ borderColor: 'var(--err)', color: 'var(--err)', background: 'color-mix(in srgb, var(--err) 10%, transparent)' }}>
          {message.stats.error ?? emptyReplyText(message.stats)}
          {isLast && onRegenerate && <button type="button" className="ml-3 underline" onClick={() => { track('chat', 'regenerate_message'); onRegenerate() }}>Regenerate</button>}
        </div>
      ) : stillGenerating ? (
        // GitHub #177: the turn is in flight on the daemon but this tab isn't the one streaming it
        // (reload / second tab / restored background tab), so there's no StreamingBubble to show.
        // Same wording and spinner the send button uses while a generation runs.
        <div className="flex items-center gap-2 text-[13px] text-muted">
          <Loader2 size={13} className="animate-spin" />
          Generating…
        </div>
      ) : interruptedUnheard ? (
        <p className="text-[13px] text-muted">{emptyReplyText(message.stats)}</p>
      ) : inlineCalls.size > 0 ? (
        <div ref={displayRef}>
          {replySegments(message.content, message.timeline ?? [], toolCallRecords).map((segment) =>
            segment.kind === 'text'
              ? <div key={`text-${segment.at}`} data-testid="chat.reply.text" className="prose-tllm text-[15px] leading-[1.7] text-ink"><ReplyMarkdown>{segment.text}</ReplyMarkdown></div>
              : <GenerateCallRow key={segment.call.id} tool={segment.call.name} prompt={promptOf(segment.call.args ?? {})} reason={segment.call.notRun} />,
          )}
          {showsNoAnswer && <NoAnswerNotice />}
        </div>
      ) : showsNoAnswer ? (
        <NoAnswerNotice />
      ) : (hasWords || spokenClips.length === 0) && (
        <div ref={displayRef} data-testid={hasWords ? 'chat.reply.text' : undefined} className="prose-tllm text-[15px] leading-[1.7] text-ink">
          {verdicts.length > 0
            ? <AnnotatedReply content={message.content} verdicts={verdicts} />
            : <ReplyMarkdown>{replyText}</ReplyMarkdown>
          }
        </div>
      )}
      {!isEditing && <MessageGenerations parts={message.generationParts} timeline={message.timeline} convId={convId} messageId={message.id} leading={leadsWithCard} />}
      {!isEditing && !hasError && !stillGenerating && (hideAudioPlayers
        ? !hasWords && spokenClips.length > 0 && <HiddenClipLine label="Spoken reply" />
        : spokenClips.map((attachment, i) => (
          <AttachmentAudio key={`reply-clip-${i}`} attachment={attachment} label="Spoken reply" />
        )))}
      {/* F-021: confidence badge */}
      {rm?.confidence !== undefined && (
        <div className="mt-1.5">
          <ConfidenceBadge confidence={rm.confidence} />
        </div>
      )}
      {/* F-021: sources panel */}
      {rm && <SourcesPanel meta={rm} />}
      <div className="flex items-center gap-1.5">
        <StatsRow stats={message.stats} errorShown={hasError && !isEditing} />
        {/* GitHub #52: only ever set by an explicit in-place edit, never by generation. */}
        {message.edited && <span className="text-[11px] text-faint">· Edited</span>}
      </div>
      {!isEditing && (
        <div className="mt-1 flex items-center gap-0.5">
          {convId && message.variantGroup && <VariantSwitcher convId={convId} message={message} disabled={compacting} />}
          <div className="hover-actions flex items-center gap-0.5">
            {/* GitHub #52 (v1.7.5 fix was incomplete): Copy/Edit make no sense on a message
                with no content to copy or edit — hasError already replaces the content area
                with "This message is empty."/"Generation failed…", but this action row still
                rendered all four buttons underneath regardless, which is the "block" the
                follow-up report was pointing at. Delete/Regenerate stay: both are genuinely
                useful on a failed/empty message. */}
            {/* `stillGenerating` (GitHub #177) joins hasError here for the same reason: there is
                no text to copy or edit yet, and the row is about to be rewritten by the daemon. */}
            {/* A reply showing the no-answer notice has no content of its own to act on either (CHEF-R15-SB-4). */}
            {actsOnContent && <CopyButton text={message.content} className="rounded p-1 hover:bg-panel-2" screen="chat" />}
            {actsOnContent && <SpeakButton id={message.id} text={message.content} />}
            {actsOnContent && onEdit && <ActionBtn testId="chat.message.edit" icon={<Pencil size={12} />} label="Edit" onClick={() => { track('chat', 'open_edit_message'); beginEdit() }} />}
            {isLast && onRegenerate && <ActionBtn testId="chat.message.regenerate" icon={<RefreshCw size={12} />} label="Regenerate" onClick={() => { track('chat', 'regenerate_message'); onRegenerate() }} />}
            {!stillGenerating && onFork && <ActionBtn testId="chat.message.fork" icon={<GitBranch size={12} />} label="Fork from here" onClick={() => { track('chat', 'fork_message'); onFork(message) }} />}
            {onDelete && <ActionBtn icon={<Trash2 size={12} />} label="Delete" onClick={() => { track('chat', 'delete_message'); onDelete(message) }} destructive />}
          </div>
        </div>
      )}
    </div>
  )
}

// ── Chat branching (GitHub #52): ‹ 2/3 › switcher for regenerated sibling replies ──

function VariantSwitcher({ convId, message, disabled }: { convId: string; message: Message; disabled: boolean }) {
  const qc = useQueryClient()
  const group = message.variantGroup!
  const variantsQ = useQuery({
    queryKey: ['message-variants', group],
    queryFn: () => getMessageVariants(convId, message.id),
  })
  const [switching, setSwitching] = useState(false)

  const variants = variantsQ.data?.variants ?? []
  const index = variants.findIndex((v) => v.id === message.id)
  // Bail if still loading, a group that collapsed to one, or a stale query mid-refetch
  // (index -1 — this message isn't in the list yet) rather than risk indexing variants[-2].
  if (variants.length < 2 || index === -1) return null
  const go = async (targetId: string) => {
    setSwitching(true)
    try {
      await activateVariant(convId, targetId)
      await qc.invalidateQueries({ queryKey: ['message-variants', group] })
      await qc.invalidateQueries({ queryKey: ['conversation', convId] })
    } catch (e) {
      // Refused, e.g. 409 stale_message: this group left the shown branch (switched in another
      // tab or device). Say why and catch the view up now rather than on the next poll.
      toast.error(e instanceof ApiError ? e.message : 'Could not switch version.')
      void qc.invalidateQueries({ queryKey: ['message-variants'] })
      void qc.invalidateQueries({ queryKey: ['conversation', convId] })
    } finally {
      setSwitching(false)
    }
  }

  return (
    <div data-testid="chat.branch.switcher" className="flex items-center gap-0.5 text-[11px] text-faint">
      <button
        type="button"
        disabled={disabled || switching || index <= 0}
        onClick={() => { track('chat', 'switch_message_variant'); go(variants[index - 1].id) }}
        className="grid h-5 w-5 place-items-center rounded hover:bg-panel-2 disabled:pointer-events-none disabled:opacity-30"
        data-testid="chat.message.version_previous"
        title="Previous version"
      >
        <ChevronLeft size={12} />
      </button>
      <span className="tabular-nums">{index + 1}/{variants.length}</span>
      <button
        type="button"
        disabled={disabled || switching || index >= variants.length - 1}
        onClick={() => { track('chat', 'switch_message_variant'); go(variants[index + 1].id) }}
        className="grid h-5 w-5 place-items-center rounded hover:bg-panel-2 disabled:pointer-events-none disabled:opacity-30"
        data-testid="chat.message.version_next"
        title="Next version"
      >
        <ChevronRight size={12} />
      </button>
    </div>
  )
}

function ActionBtn({ icon, label, onClick, destructive, testId }: { icon: ReactNode; label: string; onClick: () => void; destructive?: boolean; testId?: string }) {
  return (
    <button
      type="button"
      data-testid={testId}
      title={label}
      onClick={onClick}
      className="rounded p-1 transition-colors hover:bg-panel-2"
      style={{ color: destructive ? 'var(--err)' : 'var(--faint)' }}
    >
      {icon}
    </button>
  )
}
