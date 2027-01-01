// "Blur NSFW results" in Settings > Media generation (MGNB-C-002, MGNB-C-012, MGNB-C-013.3), inside the parent's
// section: the switch, its help, and the on-device check's state line. The switch shows the setting as the media
// status holds it (pushed by `mgnb.state` to every open screen), never as the settings read does (SB-3), so a refused
// write leaves it as it was and says why. On a forwarding device the help and the line name the media host, whose
// check judges its items.
import { useId } from 'react'
import { toast } from '../../components/ui/sonner'
import { ApiError } from '../../lib/api'
import { useMediaGenerationStatus } from '../../lib/mgen-queries'
import { useSettings } from '../../lib/queries'
import { browserLocale, formatCount } from '../mgen-strings'
import { classifierLine } from './classifier-line'
import { useMgnbText } from './mgnb-strings'

export function BlurSetting() {
  const t = useMgnbText()
  const switchId = useId()
  const { save } = useSettings()
  const nsfw = useMediaGenerationStatus().data?.nsfw
  const line = nsfw ? classifierLine(nsfw.classifier) : null
  const machine = line?.machine ?? ''
  const count = line?.count === null || line?.count === undefined ? '' : formatCount(line.count, browserLocale())

  const change = (blurNsfw: boolean) => {
    save.mutate({ mediaGeneration: { blurNsfw } }, { onError: (error) => toast.error(error instanceof ApiError ? error.message : String(error)) })
  }

  return (
    <div className="mt-2 border-t border-border pt-2">
      <label htmlFor={switchId} className="flex cursor-pointer items-center justify-between py-2">
        <span className="text-[14px] font-medium text-ink">{t('mgnb.settings.blur')}</span>
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          data-testid="mgnb.settings.blur"
          checked={nsfw?.blur === true}
          aria-checked={nsfw?.blur === true}
          disabled={!nsfw}
          onChange={(event) => change(event.target.checked)}
          className="h-4 w-4 accent-[var(--accent)]"
        />
      </label>
      <p data-testid="mgnb.settings.blur_help" className="text-[12px] text-muted">
        {t(line?.help ?? 'mgnb.settings.blur_help', { machine })}
      </p>
      {line && (
        <p data-testid="mgnb.settings.classifier_state" className="mt-1 text-[12px] text-muted">
          {t(line.line, { machine, state: t(line.state, { count, machine }) })}
        </p>
      )}
    </div>
  )
}
