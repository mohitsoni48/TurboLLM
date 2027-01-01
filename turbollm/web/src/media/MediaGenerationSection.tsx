// Settings > Media generation (MGEN-C-001, MGEN-C-002.3, MGEN-C-009, MGEN-C-084.1, .2, MGEN-W-001): the backend this
// platform offers as a read-only row (a choice when it offers more) whose description is the modes it reports, the
// not-configured setup with its way to Settings > ComfyUI, whether ComfyUI shares this computer's GPU, and
// media-generation/nsfw-blur's "Blur NSFW results" (its own part, nsfw/BlurSetting.tsx). The rows use the General
// rows' layout (SettingRow). An availability change is announced once, politely.
import { type ReactNode, useId, useState } from 'react'
import { SETTING_DESCRIPTION_CLASS, SETTING_TITLE_CLASS, SettingRow } from '../components/SettingRow'
import { toast } from '../components/ui/sonner'
import { ApiError } from '../lib/api'
import { useMediaGenerationStatus } from '../lib/mgen-queries'
import { useSettings, useSysInfo } from '../lib/queries'
import { useMgenText } from './mgen-strings'
import { BlurSetting } from './nsfw/BlurSetting'

const BACKEND_LABEL: Record<string, string> = { comfyui: 'mgen.settings.backend_comfyui', forward: 'mgen.settings.backend_forward' }

/** The backends the daemon's platform offers (`offered` of the status; web.md: ComfyUI only on a desktop daemon,
 *  android.md: forwarding only). A daemon that does not say is taken to offer this page's platform's one. */
function offeredBackends(offered: string[] | undefined, inAndroidApp: boolean): string[] {
  if (offered && offered.length > 0) return offered
  return inAndroidApp ? ['forward'] : ['comfyui']
}

export function MediaGenerationSection({ onOpenComfyUi }: { onOpenComfyUi: () => void }) {
  const t = useMgenText()
  const titleId = useId()
  const { query, save } = useSettings()
  const status = useMediaGenerationStatus().data
  const inAndroidApp = !!useSysInfo().data?.bundledEnginesOnly
  const media = query.data?.mediaGeneration
  const selected = media?.backend ?? 'comfyui'
  const offered = offeredBackends(status?.offered, inAndroidApp)

  const change = (patch: { backend?: string; sharesGpu?: boolean }) => {
    save.mutate({ mediaGeneration: patch }, { onError: (e) => toast.error(e instanceof ApiError ? e.message : String(e)) })
  }
  const modes = <ModesLine modes={status?.modes ?? []} />

  return (
    <section data-testid="mgen.settings.section" aria-labelledby={titleId} className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
      <h2 id={titleId} data-testid="mgen.settings.heading" className="text-[13px] font-semibold uppercase tracking-wide text-faint">
        {t('mgen.settings.title')}
      </h2>
      <AvailabilityAnnouncer availability={status?.availability} />
      {offered.length === 1 ? (
        <SettingRow
          testId="mgen.settings.backend_row"
          titleTestId="mgen.settings.backend_row.title"
          title={t('mgen.settings.backend_line', { backend: t(BACKEND_LABEL[offered[0]] ?? offered[0]) })}
          description={modes}
        />
      ) : (
        <BackendChoice offered={offered} selected={selected} modes={modes} onChoose={(backend) => change({ backend })} />
      )}
      {status?.availability === 'not_configured' && (
        <div className="flex flex-col items-start gap-2 rounded-md border border-border px-3 py-2">
          <div data-testid="mgen.settings.setup.message" className="text-[13px] text-ink">
            {t('mgen.setup.not_configured')}
          </div>
          <button type="button" data-testid="mgen.settings.setup.open_settings" onClick={onOpenComfyUi} className="text-[13px] font-medium text-accent hover:underline">
            {t('mgen.setup.open_settings')}
          </button>
        </div>
      )}
      <SharesGpuRow checked={media?.sharesGpu ?? false} onChange={(sharesGpu) => change({ sharesGpu })} />
      <BlurSetting />
    </section>
  )
}

/** The modes the backend reports under their visible label (MGEN-C-009.2): the backend row's description. */
function ModesLine({ modes }: { modes: string[] }) {
  const t = useMgenText()
  return <span data-testid="mgen.settings.modes">{t('mgen.settings.modes_line', { modes: modes.map((mode) => t(`mgen.mode.${mode}`)).join(', ') })}</span>
}

/** More than one backend offered: a choice labelled Backend with the selected one marked (MGEN-C-009.6). */
function BackendChoice({ offered, selected, modes, onChoose }: { offered: string[]; selected: string; modes: ReactNode; onChoose: (backend: string) => void }) {
  const t = useMgenText()
  return (
    <div data-testid="mgen.settings.backend_row">
      <fieldset data-testid="mgen.settings.backend">
        <legend data-part="title" className={SETTING_TITLE_CLASS}>
          {t('mgen.settings.backend')}
        </legend>
        {offered.map((backend) => (
          <label key={backend} data-testid={`mgen.settings.backend.option.${backend}`} className="flex items-center gap-2 py-1 text-[13px] text-ink">
            <input type="radio" name="mgen-backend" value={backend} checked={selected === backend} onChange={() => onChoose(backend)} className="accent-[var(--accent)]" />
            {t(BACKEND_LABEL[backend] ?? backend)}
          </label>
        ))}
      </fieldset>
      <div data-part="description" className={SETTING_DESCRIPTION_CLASS}>
        {modes}
      </div>
    </div>
  )
}

/** ComfyUI shares this computer's GPU: the checkbox named by the row's title and described by its hint (MGEN-C-009.3,
 *  .5). */
function SharesGpuRow({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const t = useMgenText()
  const titleId = useId()
  const hintId = useId()
  return (
    <SettingRow
      testId="mgen.settings.shares_gpu_row"
      titleId={titleId}
      descriptionId={hintId}
      descriptionTestId="mgen.settings.shares_gpu_row.description"
      title={t('mgen.settings.shares_gpu')}
      description={t('mgen.settings.shares_gpu_hint')}
      control={
        <input
          type="checkbox"
          data-testid="mgen.settings.shares_gpu"
          data-part="control"
          aria-labelledby={titleId}
          aria-describedby={hintId}
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="h-4 w-4 shrink-0 accent-[var(--accent)]"
        />
      }
    />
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
