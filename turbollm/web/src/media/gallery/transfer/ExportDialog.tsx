// Export chat (MGGL-C-010.2, MGGL-C-021.2, MGGL-C-030 to MGGL-C-036, MGGL-W-002.4, SB-21): asks first, with include
// media off every time it opens; the option's detail shows what the shown branch's media would add, or that there is
// none. Every export, with media or not, is saved from an export address named in the page's time zone and handed to
// the browser's download manager; a with-media export the daemon refuses says why and offers the text-only export.
import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import type { ExportPlan } from '@contract/media-gallery'
import { GalleryRefusal, readExportPlan, requestExportAddress } from '../../../lib/mggl-api'
import { browserLocale, formatSize, type MgenText } from '../../mgen-strings'
import type { MgglCountText } from '../count-text'
import { ModalShell } from '../../workflows/ModalShell'
import { useMgglCountText, useMgglText } from '../mggl-strings'
import { saveFromAddress } from '../../../lib/save-from-address'
import { pageTimeZone } from '../use-gallery-queries'

/** Why a with-media export was refused, from the daemon's refusal and the plan's own figures. */
function refusalText(t: MgenText, count: MgglCountText, error: unknown, plan: ExportPlan | undefined): string {
  if (!(error instanceof GalleryRefusal)) return error instanceof Error ? error.message : String(error)
  const locale = browserLocale()
  if (error.category === 'host_unreachable' || error.category === 'forward_unreachable') {
    return t('mggl.export.host_unreachable', { machine: error.details.machine ?? plan?.machine ?? '' })
  }
  if (error.category === 'too_large') {
    const size = formatSize(error.details.max_bytes ?? plan?.max_bytes ?? 0, locale)
    return count('mggl.export.too_large', error.details.max_entries ?? plan?.max_entries ?? 0, { size })
  }
  if (error.status === 403) return t('mgen.error.permission_denied', { capability: 'media:generate' })
  return error.message
}

export function ExportDialog({ convId, onClose }: { convId: string; onClose(): void }) {
  const t = useMgglText()
  const count = useMgglCountText()
  const plan = useQuery({ queryKey: ['mggl-export-plan', convId], queryFn: ({ signal }) => readExportPlan(convId, signal), staleTime: 0 }).data
  const [includeMedia, setIncludeMedia] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const optionId = useId()
  const hasMedia = plan !== undefined && plan.decision !== 'no_media' && plan.files > 0

  const start = async (withMedia: boolean) => {
    setBusy(true)
    setRefusal(null)
    try {
      saveFromAddress((await requestExportAddress(convId, withMedia, pageTimeZone())).url)
      onClose()
    } catch (error) {
      if (withMedia) setRefusal(refusalText(t, count, error, plan))
      else toast.error(refusalText(t, count, error, plan))
    } finally {
      setBusy(false)
    }
  }
  const button = 'rounded-md px-3 py-1.5 text-[13px] font-medium disabled:opacity-50'
  return (
    <ModalShell testId="mggl.export.dialog" title={t('mggl.export.title')} onClose={onClose}>
      <div className="flex items-start gap-2">
        <input
          id={optionId}
          type="checkbox"
          data-testid="mggl.export.include_media"
          checked={includeMedia && hasMedia}
          disabled={!hasMedia}
          onChange={(event) => setIncludeMedia(event.target.checked)}
          className="mt-0.5"
        />
        <label htmlFor={optionId} className="text-[13px] text-ink">
          {t('mggl.export.include_media')}
        </label>
      </div>
      <ExportPlanLines plan={plan} hasMedia={hasMedia} t={t} />
      {refusal !== null && (
        <div className="mt-3 flex flex-col items-start gap-2">
          <p data-testid="mggl.export.message" role="alert" className="text-[13px] text-[color:var(--err)]">{refusal}</p>
          <button type="button" data-testid="mggl.export.without_media" disabled={busy} onClick={() => void start(false)} className={`${button} border border-border text-ink hover:bg-panel-2`}>
            {t('mggl.export.without_media')}
          </button>
        </div>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={`${button} border border-border text-ink hover:bg-panel-2`}>{t('mgch.panel.close')}</button>
        <button type="button" data-testid="mggl.export.start" disabled={busy} onClick={() => void start(includeMedia && hasMedia)} className={`${button} bg-accent text-[color:var(--on-accent)]`}>
          {t('mggl.export.start')}
        </button>
      </div>
    </ModalShell>
  )
}

function ExportPlanLines({ plan, hasMedia, t }: { plan: ExportPlan | undefined; hasMedia: boolean; t: MgenText }) {
  const count = useMgglCountText()
  if (!plan) return null
  const locale = browserLocale()
  const line = 'mt-1 pl-6 text-[12px] text-muted'
  if (!hasMedia) return <p data-testid="mggl.export.no_media" className={line}>{t('mggl.export.no_media')}</p>
  return (
    <>
      <p data-testid="mggl.export.include_media_detail" className={line}>
        {count('mggl.export.include_media_detail', plan.files, { size: formatSize(plan.bytes, locale) })}
      </p>
      <p data-testid="mggl.export.metadata_notice" className={line}>{t('mggl.metadata_notice')}</p>
    </>
  )
}
