// The reload-failed notice in the app shell's header (MGEN-C-036.7 to .10): the model ComfyUI unloaded could not be
// loaded again. It names the model and the reason, offers load again (the daemon loads the model with its recorded
// options) and dismiss, which hides it in this browser only (SF-4). The failure comes from the status read's
// `engine.reloadFailure` and from the `engine.reload_failed` event, whichever is newer; the daemon sends either only to
// a credential that may load models (SF-7). A new failure is announced once, politely, without taking focus.
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from '../components/ui/sonner'
import { ApiError, reloadAgain } from '../lib/api'
import { useStatus } from '../lib/queries'
import { type ReloadEventState, reloadEventKey, type ShownReloadFailure } from '../lib/reload-stream'
import { useMgenText } from './mgen-strings'

const DISMISSED_KEY = 'tllm.mgen.reload_notice.dismissed'

/** One failure's identity: a newer failure (another model or another reason) shows the notice again. */
const signatureOf = (failure: ShownReloadFailure): string => `${failure.modelKey}\n${failure.reason}`

function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY)
  } catch {
    return null
  }
}

function writeDismissed(signature: string): void {
  try {
    localStorage.setItem(DISMISSED_KEY, signature)
  } catch (error) {
    console.warn('[mgen] the dismissed reload notice could not be remembered', error)
  }
}

/** The failure to show: the event's when it came after the status read, else the status read's. */
function useReloadFailure(): ShownReloadFailure | null {
  const status = useStatus()
  const event = useQuery<ReloadEventState | null>({ queryKey: reloadEventKey, queryFn: () => null, enabled: false, staleTime: Number.POSITIVE_INFINITY }).data
  const fromStatus = status.data?.engine.reloadFailure ?? null
  if (event && event.at >= status.dataUpdatedAt) return event.failure
  return fromStatus
}

export function ReloadNotice() {
  const t = useMgenText()
  const failure = useReloadFailure()
  const [dismissed, setDismissed] = useState(readDismissed)
  const [announced, setAnnounced] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const shown = failure && signatureOf(failure) !== dismissed ? failure : null
  const message = shown ? `${t('mgen.error.reload_failed', { model: shown.modelName })} ${shown.reason}` : ''
  if (shown && signatureOf(shown) !== announced) {
    setAnnounced(signatureOf(shown))
    setAnnouncement(message)
  }

  const dismiss = () => {
    if (!shown) return
    writeDismissed(signatureOf(shown))
    setDismissed(signatureOf(shown))
    // The focused dismiss button goes with the notice: focus moves to the screen's content, not the page body.
    const main = document.querySelector<HTMLElement>('main')
    if (main) {
      main.tabIndex = -1
      main.focus()
    }
  }
  const loadAgain = () => {
    reloadAgain().catch((error: unknown) => toast.error(error instanceof ApiError ? error.message : String(error)))
  }

  return (
    <>
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>
      {shown && (
        <div data-testid="mgen.reload.notice" className="flex flex-wrap items-center gap-3 border-b border-border bg-panel-2 px-4 py-2 text-[13px] text-ink">
          {/* Below 640 px the text takes the whole line and the actions wrap under it, so it is not squeezed beside them. */}
          <span data-testid="mgen.reload.notice.text" className="min-w-0 basis-full sm:flex-1 sm:basis-0">
            {message}
          </span>
          {/* Ink on a panel, as the media status chip, not accent text: accent on panel-2 is 3.5:1 in the light theme. */}
          <button
            type="button"
            data-testid="mgen.reload.load_again"
            onClick={loadAgain}
            className="rounded-full border border-border bg-panel px-3 py-1 font-medium text-ink hover:border-accent"
          >
            {t('mgen.reload.load_again', { model: shown.modelName })}
          </button>
          <button type="button" data-testid="mgen.reload.dismiss" onClick={dismiss} className="text-muted hover:text-ink">
            {t('mgen.reload.dismiss')}
          </button>
        </div>
      )}
    </>
  )
}
