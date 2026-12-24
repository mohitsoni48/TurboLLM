// Settings > Media generation (MGEN-C-001, MGEN-C-002.3, MGEN-C-084.1, .2, MGEN-W-001): the backends this platform
// offers with the selected one marked, the modes it reports, the not-configured setup with its way to Settings >
// ComfyUI, whether ComfyUI shares this computer's GPU, and media-generation/nsfw-blur's "Blur NSFW results" (its own
// part, nsfw/BlurSetting.tsx). An availability change is announced once, politely.
import { useId, useState } from 'react'
import { toast } from '../components/ui/sonner'
import { ApiError } from '../lib/api'
import { useMediaGenerationStatus } from '../lib/mgen-queries'
import { useSettings, useSysInfo } from '../lib/queries'
import { useMgenText } from './mgen-strings'
import { BlurSetting } from './nsfw/BlurSetting'

/** The backends a platform offers (web.md: ComfyUI only on a desktop daemon; android.md: forwarding only). */
function backendsFor(inAndroidApp: boolean): { id: string; label: string }[] {
  return inAndroidApp ? [{ id: 'forward', label: 'mgen.settings.backend_forward' }] : [{ id: 'comfyui', label: 'mgen.settings.backend_comfyui' }]
}

export function MediaGenerationSection({ onOpenComfyUi }: { onOpenComfyUi: () => void }) {
  const t = useMgenText()
  const titleId = useId()
  const { query, save } = useSettings()
  const status = useMediaGenerationStatus().data
  const inAndroidApp = !!useSysInfo().data?.bundledEnginesOnly
  const media = query.data?.mediaGeneration
  const selected = media?.backend ?? 'comfyui'
  const sharesGpu = media?.sharesGpu ?? false

  const change = (patch: { backend?: string; sharesGpu?: boolean }) => {
    save.mutate({ mediaGeneration: patch }, { onError: (e) => toast.error(e instanceof ApiError ? e.message : String(e)) })
  }

  return (
    <section data-testid="mgen.settings.section" aria-labelledby={titleId} className="rounded-lg border border-border bg-panel p-4">
      <h2 id={titleId} data-testid="mgen.settings.heading" className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-faint">
        {t('mgen.settings.title')}
      </h2>
      <AvailabilityAnnouncer availability={status?.availability} />
      <fieldset data-testid="mgen.settings.backend" className="mb-3">
        <legend className="mb-1 text-[14px] font-medium text-ink">{t('mgen.settings.backend')}</legend>
        {backendsFor(inAndroidApp).map((backend) => (
          <label key={backend.id} data-testid={`mgen.settings.backend.option.${backend.id}`} className="flex items-center gap-2 py-1 text-[13px] text-ink">
            <input
              type="radio"
              name="mgen-backend"
              value={backend.id}
              checked={selected === backend.id}
              onChange={() => change({ backend: backend.id })}
              className="accent-[var(--accent)]"
            />
            {t(backend.label)}
          </label>
        ))}
      </fieldset>
      <div data-testid="mgen.settings.modes" className="mb-3 text-[12px] text-muted">
        {(status?.modes ?? []).map((mode) => t(`mgen.mode.${mode}`)).join(', ')}
      </div>
      {status?.availability === 'not_configured' && (
        <div className="mb-3 flex flex-col items-start gap-2 rounded-md border border-border px-3 py-2">
          <div data-testid="mgen.settings.setup.message" className="text-[13px] text-ink">
            {t('mgen.setup.not_configured')}
          </div>
          <button type="button" data-testid="mgen.settings.setup.open_settings" onClick={onOpenComfyUi} className="text-[13px] font-medium text-accent hover:underline">
            {t('mgen.setup.open_settings')}
          </button>
        </div>
      )}
      <label className="flex cursor-pointer items-center justify-between py-2">
        <span className="text-[14px] font-medium text-ink">{t('mgen.settings.shares_gpu')}</span>
        <input
          type="checkbox"
          data-testid="mgen.settings.shares_gpu"
          checked={sharesGpu}
          onChange={(e) => change({ sharesGpu: e.target.checked })}
          className="h-4 w-4 accent-[var(--accent)]"
        />
      </label>
      <BlurSetting />
    </section>
  )
}

/** A polite live region that speaks the availability each time it changes from one known state to another. */
function AvailabilityAnnouncer({ availability }: { availability: string | undefined }) {
  const t = useMgenText()
  const [seen, setSeen] = useState(availability)
  const [announcement, setAnnouncement] = useState('')
  if (availability !== seen) {
    setSeen(availability)
    if (seen !== undefined && availability !== undefined) setAnnouncement(t('mgen.status.backend_state', { state: availability }))
  }
  return (
    <div aria-live="polite" className="sr-only">
      {announcement}
    </div>
  )
}
