// The media generation status inside Settings > ComfyUI (MGEN-C-080): the same rows as the status panel, live.
import { MediaStatusDetails } from './MediaStatusDetails'
import { useMediaStatusText } from './mgen-status-text'
import { useMgenText } from './mgen-strings'

export function MediaStatusBlock() {
  const t = useMgenText()
  const { details } = useMediaStatusText()
  return (
    <div data-testid="mgen.status.block" className="mb-3 rounded-md border border-border px-3 py-2">
      <div className="mb-1 text-[13px] font-medium text-ink">{t('mgen.status.title')}</div>
      {details && <MediaStatusDetails details={details} />}
    </div>
  )
}
