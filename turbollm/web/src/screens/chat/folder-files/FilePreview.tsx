// The selected folder file, shown by kind (GitHub #341): Markdown rendered, code highlighted, plain text as-is, images
// from a blob URL fetched with the auth header (the AttachmentImage pattern), PDFs as a download only. File text is
// never parsed as HTML: Markdown goes through the chat's own renderer (no raw HTML), code sits inside a fence longer
// than any backtick run in it.
import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import type { FolderFile } from '@contract/folder-files'
import { Button } from '../../../components/ui/button'
import { isArtifactLang } from '../../../components/ArtifactCard'
import { ApiError } from '../../../lib/api'
import { fetchFolderFileContent } from '../../../lib/folder-files-api'
import { Markdown } from '../MessageBubble'
import { toast } from '../../../components/ui/sonner'

export const PREVIEW_MAX_BYTES = 1024 * 1024

const MARKDOWN_EXTS = new Set(['md', 'markdown'])
const PLAIN_TEXT_EXTS = new Set(['txt', 'log', 'csv', 'tsv'])
const MUTED = 'px-4 py-3 text-[12px] text-muted'

interface PreviewProps {
  folderId: string
  file: FolderFile
}

export function FilePreview({ folderId, file }: PreviewProps) {
  if (file.kind === 'pdf') return <PdfPreview folderId={folderId} file={file} />
  if (file.kind === 'image') return <ImagePreview folderId={folderId} file={file} />
  return <TextPreview folderId={folderId} file={file} />
}

function PdfPreview({ folderId, file }: PreviewProps) {
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-3">
      <p className="text-[12px] text-muted">PDFs are not previewed here.</p>
      <DownloadButton folderId={folderId} file={file} />
    </div>
  )
}

function ImagePreview({ folderId, file }: PreviewProps) {
  const content = useFolderFileContent(folderId, file.id, toObjectUrl, revokeObjectUrl)
  if (content.state !== 'ready') return <ContentStatus content={content} />
  return <img src={content.value} alt={file.name} className="max-w-full object-contain p-4" />
}

function TextPreview({ folderId, file }: PreviewProps) {
  const content = useFolderFileContent(folderId, file.id, readPreviewText)
  if (content.state !== 'ready') return <ContentStatus content={content} />
  const { text, truncated } = content.value
  return (
    <div className="min-w-0">
      {truncated && (
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2">
          <span className="text-[12px] text-muted">Preview truncated to the first 1 MB.</span>
          <DownloadButton folderId={folderId} file={file} />
        </div>
      )}
      <TextBody ext={file.ext} text={text} />
    </div>
  )
}

function TextBody({ ext, text }: { ext: string; text: string }) {
  if (PLAIN_TEXT_EXTS.has(ext)) {
    return <pre className="whitespace-pre-wrap break-words px-4 py-3 font-mono text-[13px] text-ink">{text}</pre>
  }
  const markdown = MARKDOWN_EXTS.has(ext) ? text : fencedCode(text, codeLanguage(ext))
  return <div className="prose-tllm px-4 py-3 text-[14px] leading-[1.7] text-ink"><Markdown>{markdown}</Markdown></div>
}

function DownloadButton({ folderId, file }: PreviewProps) {
  const [busy, setBusy] = useState(false)
  const download = async () => {
    setBusy(true)
    try {
      saveBlobAs(await fetchFolderFileContent(folderId, file.id, { download: true }), file.name)
    } catch (e) {
      toast.error(`Could not download "${file.name}": ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button variant="outline" size="sm" onClick={() => void download()} disabled={busy}>
      <Download size={14} /> Download
    </Button>
  )
}

type Content<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed'; message: string }

function ContentStatus({ content }: { content: Content<unknown> }) {
  if (content.state === 'failed') return <p className={MUTED}>{content.message}</p>
  return <p className={MUTED}>Loading…</p>
}

/** Fetches a file once per id and turns its bytes into what the preview shows; `release` frees that on change or unmount. */
function useFolderFileContent<T>(
  folderId: string, fileId: string, toValue: (blob: Blob) => Promise<T>, release?: (value: T) => void,
): Content<T> {
  const [content, setContent] = useState<Content<T>>({ state: 'loading' })
  useEffect(() => {
    let cancelled = false
    let shown: { value: T } | null = null
    setContent({ state: 'loading' })
    fetchFolderFileContent(folderId, fileId)
      .then(toValue)
      .then((value) => {
        if (cancelled) return release?.(value)
        shown = { value }
        setContent({ state: 'ready', value })
      })
      .catch((e: unknown) => { if (!cancelled) setContent({ state: 'failed', message: failureMessage(e) }) })
    return () => {
      cancelled = true
      if (shown) release?.(shown.value)
    }
  }, [folderId, fileId, toValue, release])
  return content
}

function failureMessage(e: unknown): string {
  return e instanceof ApiError ? e.message : 'This file could not be loaded.'
}

async function toObjectUrl(blob: Blob): Promise<string> {
  return URL.createObjectURL(blob)
}

function revokeObjectUrl(url: string): void {
  URL.revokeObjectURL(url)
}

async function readPreviewText(blob: Blob): Promise<{ text: string; truncated: boolean }> {
  const truncated = blob.size > PREVIEW_MAX_BYTES
  return { text: await readBlobText(truncated ? blob.slice(0, PREVIEW_MAX_BYTES) : blob), truncated }
}

function readBlobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'))
    reader.readAsText(blob)
  })
}

/** A fence longer than any backtick run in the text, so no line inside can close it. */
export function fencedCode(text: string, language: string): string {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longestRun + 1))
  const body = text.endsWith('\n') ? text : `${text}\n`
  return `${fence}${language}\n${body}${fence}`
}

/** The highlight language for a code file. A language the chat renders as a live artifact (html) is highlighted as
 *  xml instead, so a file's markup is only ever shown as text. */
function codeLanguage(ext: string): string {
  return isArtifactLang(ext) ? 'xml' : ext
}

function saveBlobAs(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.rel = 'noopener'
    document.body.appendChild(link)
    link.click()
    link.remove()
  } finally {
    URL.revokeObjectURL(url)
  }
}
