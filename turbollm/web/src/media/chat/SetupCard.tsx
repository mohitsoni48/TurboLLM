// The setup card (MGCH-C-040, MGCH-C-041): the parent's setup or failure text, the settings link for a backend that is
// not set up, and Retry where a stored part can be submitted again.
import { useNavigate } from 'react-router-dom'
import { useMgchText } from './mgch-strings'
import type { SetupView } from './setup-card'

/** Settings at Network focused on its ComfyUI section, or at Media generation for a link. */
const SETTINGS_PATH = { open_settings: '/settings?section=network&focus=comfyui', open_link_settings: '/settings?section=media_generation' } as const

export function SetupCard({ view, reason, values, onRetry, retrying }: {
  view: SetupView
  /** The parent's reason, shown for the failures that carry one. */
  reason?: string
  /** Values the setup text names (`machine`). */
  values?: Record<string, string>
  onRetry?: () => void
  retrying?: boolean
}) {
  const t = useMgchText()
  const navigate = useNavigate()
  const message = view.usesReason && reason ? reason : t(view.key, values)
  const action = view.action
  return (
    <div data-testid="mgch.setup_card" className="mt-2 rounded-lg border border-border bg-panel-2 px-3 py-2.5 text-[13px]">
      <p data-testid="mgch.setup_card.message" className="text-ink">{message}</p>
      <div className="mt-2 flex flex-wrap gap-3">
        {action && (
          <button type="button" data-testid="mgch.setup_card.open_settings" onClick={() => navigate(SETTINGS_PATH[action])} className="font-medium text-accent hover:underline">
            {t(`mgen.setup.${action}`)}
          </button>
        )}
        {onRetry && (
          <button type="button" data-testid="mgch.setup_card.retry" disabled={retrying} onClick={onRetry} className="font-medium text-accent hover:underline disabled:opacity-40">
            {t('mgch.card.retry')}
          </button>
        )}
      </div>
    </div>
  )
}
