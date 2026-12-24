// Importing a chat file (MGGL-C-040 to MGGL-C-043, MGGL-C-053, MGGL-W-003; refactor R4 moves it out of ChatScreen):
// the picked file itself goes to the daemon by XMLHttpRequest, never read into the page, with its upload percent shown;
// a refusal says why, and on a forwarding device the refusal dialog sends the same file again with or without its
// media. A chat file (not an archive) small enough to read is read only for the model it names, so the page can say
// when this machine does not have it, as before.
import { useRef, useState } from 'react'
import { GalleryRefusal, readFileText, uploadChatImport } from '../../../lib/mggl-api'
import { browserLocale, formatSize, type MgenText } from '../../mgen-strings'
import type { MgglCountText } from '../count-text'
import { useMgglCountText, useMgglText } from '../mggl-strings'

/** A chat file larger than this is not read for its model (the daemon still imports it). */
const MODEL_READ_LIMIT = 64 * 1024 * 1024

export type ImportRefusalKind = 'forward_unreachable' | 'forward_not_configured' | 'forward_forbidden'

export type ImportState =
  | { phase: 'idle' }
  | { phase: 'sending'; percent: number }
  | { phase: 'said'; text: string }
  | { phase: 'refused'; kind: ImportRefusalKind; message: string }

export interface ChatImportCallbacks {
  /** The daemon made chat `id` from the file; `notice` is the result line the import says, or null. */
  onImported(id: string, notice: string | null): void
  /** The file names `model`; true when this machine has it. */
  hasModel(model: string): boolean
  onModelMissing(model: string): void
}

export interface ChatImport {
  state: ImportState
  pick(file: File): void
  /** From the refusal dialog: the same file again, with its media or without. */
  sendAgain(withoutMedia: boolean): void
  dismiss(): void
}

const REFUSALS: Record<ImportRefusalKind, string> = {
  forward_unreachable: 'mggl.import.media_unreachable',
  forward_not_configured: 'mggl.import.media_not_linked',
  forward_forbidden: 'mggl.import.media_forbidden',
}

function isChatFile(file: File): boolean {
  return !file.name.toLowerCase().endsWith('.zip') && file.size <= MODEL_READ_LIMIT
}

/** The model a chat file names, or null for an archive, an unreadable file or a file naming none. */
async function namedModel(file: File): Promise<string | null> {
  if (!isChatFile(file)) return null
  try {
    const parsed: unknown = JSON.parse(await readFileText(file))
    const model = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as { model?: unknown }).model : undefined
    return typeof model === 'string' && model !== '' ? model : null
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof DOMException) return null
    throw error
  }
}

/** What a refused import shows: the refusal dialog for a forwarding device's media host, else a result line. */
function refusedState(t: MgenText, count: MgglCountText, error: unknown): ImportState {
  if (!(error instanceof GalleryRefusal)) return { phase: 'said', text: error instanceof Error ? error.message : String(error) }
  const locale = browserLocale()
  const machine = error.details.machine ?? ''
  if (error.category in REFUSALS) {
    const kind = error.category as ImportRefusalKind
    return { phase: 'refused', kind, message: t(REFUSALS[kind], { machine }) }
  }
  if (error.category === 'too_large') {
    const size = formatSize(error.details.max_bytes ?? 0, locale)
    return { phase: 'said', text: count('mggl.import.too_large', error.details.max_entries ?? 0, { size }) }
  }
  if (error.category === 'invalid') return { phase: 'said', text: t('mggl.import.invalid') }
  return { phase: 'said', text: error.message }
}

/** `notice` is a result line an import made elsewhere hands to this screen (imported-chat-handoff.ts), shown first. */
export function useChatImport(callbacks: ChatImportCallbacks, notice: string | null = null): ChatImport {
  const t = useMgglText()
  const count = useMgglCountText()
  const [state, setState] = useState<ImportState>(() => (notice === null ? { phase: 'idle' } : { phase: 'said', text: notice }))
  const picked = useRef<File | null>(null)
  const sending = useRef<AbortController | null>(null)

  const send = async (file: File, withoutMedia: boolean) => {
    sending.current?.abort()
    const controller = new AbortController()
    sending.current = controller
    let shown = 0
    setState({ phase: 'sending', percent: 0 })
    const onProgress = (sent: number) => {
      shown = Math.max(shown, Math.floor(sent * 100))
      setState({ phase: 'sending', percent: shown })
    }
    try {
      const created = await uploadChatImport({ file, withoutMedia, onProgress, signal: controller.signal })
      const skipped = created.skipped ?? 0
      const notice = skipped > 0 ? count('mggl.import.skipped', skipped) : null
      setState(notice === null ? { phase: 'idle' } : { phase: 'said', text: notice })
      callbacks.onImported(created.id, notice)
    } catch (error) {
      if (controller.signal.aborted) return
      setState(refusedState(t, count, error))
    }
  }

  return {
    state,
    pick(file) {
      picked.current = file
      // The model read only adds the banner: its unexpected failure is one console line, and the upload goes on
      // (error surfacing ERRS-C-008.4).
      namedModel(file)
        .then((model) => {
          if (model && !callbacks.hasModel(model)) callbacks.onModelMissing(model)
        })
        .catch((error: unknown) => console.warn(`[chat import] reading the file for its model failed: ${String(error)}`))
      void send(file, false)
    },
    sendAgain(withoutMedia) {
      if (picked.current) void send(picked.current, withoutMedia)
    },
    dismiss: () => setState({ phase: 'idle' }),
  }
}
