// The generation panel opened from the composer (MGCH-C-012 to MGCH-C-017, MGCH-C-041, MGCH-W-002): Image or Video, the
// prompt, size and length, an input image (from the composer, a result's Use as input, a file, a drop or a paste), an
// Advanced disclosure with seed, steps, negative prompt and workflow, and the setup card while the backend is not
// usable. The form itself is usePanelForm.
import { type ClipboardEvent, type DragEvent, type ReactNode, useId, useRef } from 'react'
import { browserLocale, formatCount } from '../mgen-strings'
import { useMgchText } from './mgch-strings'
import type { PanelField } from './panel-check'
import type { PanelInputImage, PanelSeed } from './panel-context'
import { SetupCard } from './SetupCard'
import { setupCategoryOfAvailability, setupForCategory } from './setup-card'
import type { ForcedSend } from './useForcedSend'
import type { MediaAccess } from './useMediaAccess'
import { useMediaFileUrl, useMediaRecord } from './useMediaItem'
import { BlurredMedia } from '../nsfw/BlurredMedia'
import { usePanelForm } from './usePanelForm'

type PanelForm = ReturnType<typeof usePanelForm>

const FIELD_CLASS = 'mt-1 w-full rounded-md border border-border bg-panel px-2 py-1.5 text-[13px] text-ink outline-none focus:border-[color:var(--accent)] disabled:opacity-50'
const LINK_CLASS = 'rounded-md px-2 py-1 text-[13px] font-medium text-accent hover:bg-panel-2 disabled:opacity-40'

/** The first image file a drop or a paste hands over. */
function imageFileOf(transfer: DataTransfer | null): File | null {
  const files = transfer ? [...transfer.files] : []
  const fromItems = transfer ? [...transfer.items].flatMap((item) => (item.kind === 'file' ? [item.getAsFile()] : [])) : []
  return [...files, ...fromItems].find((file): file is File => !!file && file.type.startsWith('image/')) ?? null
}

function FieldError({ error }: { error?: string }) {
  return error ? <p data-testid="mgch.panel.field_error" role="alert" className="mt-0.5 text-[12px] text-err">{error}</p> : null
}

function Field({ id, testId, label, error, note, children }: { id: string; testId: string; label: string; error?: string; note?: string; children: ReactNode }) {
  return (
    <div data-testid={testId} className="mt-2.5">
      <label htmlFor={id} className="text-[12px] font-medium text-muted">{label}</label>
      {children}
      {note && <p className="mt-0.5 text-[11px] text-faint">{note}</p>}
      <FieldError error={error} />
    </div>
  )
}

function InputPreview({ input, alt }: { input: PanelInputImage; alt: string }) {
  if (input.kind === 'file') return <img src={input.dataUrl} alt={alt} className="h-16 w-16 rounded-md bg-panel-2 object-cover" />
  return <MediaInputPreview mediaId={input.mediaId} alt={alt} />
}

/** A stored item chosen as the input image, blurred as its verdict and the setting say (MGNB-C-003.4). */
function MediaInputPreview({ mediaId, alt }: { mediaId: string; alt: string }) {
  const mediaUrl = useMediaFileUrl(mediaId, true)
  const record = useMediaRecord(mediaId)
  const verdict = record ? (record.nsfw_verdict ?? 'pending') : undefined
  return (
    <BlurredMedia surface="composer_input" mediaId={mediaId} jobId={record?.job_id ?? null} verdict={verdict} media="image" className="h-16 w-16 shrink-0 rounded-md">
      {({ blurred, withheld }) => (
        <img src={withheld ? undefined : (mediaUrl ?? undefined)} data-media-id={mediaId} alt={blurred ? '' : alt} className="h-16 w-16 bg-panel-2 object-cover" />
      )}
    </BlurredMedia>
  )
}

function BasicFields({ form, fieldId }: { form: PanelForm; fieldId: (field: string) => string }) {
  const t = useMgchText()
  const locale = browserLocale()
  const { values, set, view, errorOf } = form
  return (
    <>
      <Field id={fieldId('prompt')} testId="mgch.panel.prompt" label={t('mgch.panel.prompt')} error={errorOf('prompt', t('mgch.panel.prompt'))}>
        <textarea id={fieldId('prompt')} rows={2} value={values.prompt} onChange={(event) => set('prompt', event.target.value)} className={FIELD_CLASS} />
      </Field>
      <Field id={fieldId('size')} testId="mgch.panel.size" label={t('mgch.panel.size')} error={errorOf('size', t('mgch.panel.size'))}>
        <select id={fieldId('size')} value={values.size ?? ''} onChange={(event) => set('size', event.target.value)} className={FIELD_CLASS}>
          {view.presets.map((preset) => (
            <option key={preset.name} value={preset.name}>{`${formatCount(preset.width, locale)} × ${formatCount(preset.height, locale)}`}</option>
          ))}
        </select>
      </Field>
      {values.mode === 'video' && (
        <Field id={fieldId('length')} testId="mgch.panel.length" label={t('mgch.panel.length')} error={errorOf('length_s', t('mgch.panel.length'))}>
          <input id={fieldId('length')} type="text" inputMode="numeric" value={values.length} onChange={(event) => set('length', event.target.value)} className={FIELD_CLASS} />
        </Field>
      )}
    </>
  )
}

function InputImageField({ form }: { form: PanelForm }) {
  const t = useMgchText()
  const pickerRef = useRef<HTMLInputElement>(null)
  const { values, set, takeFile, errorOf } = form
  const label = t('mgch.panel.input_image')
  return (
    <fieldset data-testid="mgch.panel.input_image" className="mt-2.5 min-w-0">
      <legend className="text-[12px] font-medium text-muted">{label}</legend>
      <div className="mt-1 flex items-center gap-2">
        {values.input && <InputPreview input={values.input} alt={label} />}
        {values.input && (
          <button type="button" data-testid="mgch.panel.input_remove" onClick={() => set('input', null)} className={LINK_CLASS}>{t('mgch.panel.input_remove')}</button>
        )}
        <span>
          <button type="button" data-testid="mgch.panel.input_add" onClick={() => pickerRef.current?.click()} className={LINK_CLASS}>{t('mgch.panel.input_add')}</button>
          <input ref={pickerRef} type="file" accept="image/*" hidden onChange={(event) => { void takeFile(event.target.files?.[0] ?? null); event.target.value = '' }} />
        </span>
      </div>
      <FieldError error={errorOf('input_image', label)} />
    </fieldset>
  )
}

function AdvancedFields({ form, fieldId }: { form: PanelForm; fieldId: (field: string) => string }) {
  const t = useMgchText()
  const { values, set, view, mode, check, errorOf } = form
  const unusedNote = (field: PanelField) => (check.unused.includes(field) ? t('mgch.panel.field_unused') : undefined)
  return (
    <div id={fieldId('advanced')}>
      <Field id={fieldId('seed')} testId="mgch.panel.seed" label={t('mgch.panel.seed')} error={errorOf('seed', t('mgch.panel.seed'))} note={unusedNote('seed')}>
        <input id={fieldId('seed')} type="text" inputMode="numeric" placeholder={t('mgch.panel.seed_random')} disabled={check.unused.includes('seed')} value={values.seed} onChange={(event) => set('seed', event.target.value)} className={FIELD_CLASS} />
      </Field>
      <Field id={fieldId('steps')} testId="mgch.panel.steps" label={t('mgch.panel.steps')} error={errorOf('steps', t('mgch.panel.steps'))} note={unusedNote('steps')}>
        <input id={fieldId('steps')} type="text" inputMode="numeric" disabled={check.unused.includes('steps')} value={values.steps} onChange={(event) => set('steps', event.target.value)} className={FIELD_CLASS} />
      </Field>
      <Field id={fieldId('negative')} testId="mgch.panel.negative_prompt" label={t('mgch.panel.negative_prompt')} error={errorOf('negative_prompt', t('mgch.panel.negative_prompt'))} note={unusedNote('negative_prompt')}>
        <input id={fieldId('negative')} type="text" disabled={check.unused.includes('negative_prompt')} value={values.negativePrompt} onChange={(event) => set('negativePrompt', event.target.value)} className={FIELD_CLASS} />
      </Field>
      <Field id={fieldId('workflow')} testId="mgch.panel.workflow" label={t('mgch.panel.workflow')} error={errorOf('workflow', t('mgch.panel.workflow'))}>
        <select id={fieldId('workflow')} value={view.selected?.id ?? ''} onChange={(event) => set('workflow', event.target.value)} className={FIELD_CLASS}>
          {view.workflows.map((workflow) => (
            <option key={workflow.id} value={workflow.id}>{workflow.name === mode ? t(`mgen.mode.${mode}`) : workflow.name}</option>
          ))}
        </select>
      </Field>
    </div>
  )
}

export function GenerationPanel({ seed, onClose, onGenerate, access }: { seed: PanelSeed; onClose: () => void; onGenerate: ForcedSend; access: MediaAccess }) {
  const t = useMgchText()
  const ids = useId()
  const form = usePanelForm(seed, onGenerate, onClose)
  const setup = setupForCategory(setupCategoryOfAvailability(access.availability) ?? undefined)
  const fieldId = (field: string) => `${ids}-${field}`
  const takeTransfer = (event: DragEvent<HTMLElement> | ClipboardEvent<HTMLElement>, transfer: DataTransfer | null) => {
    const file = imageFileOf(transfer)
    if (!file) return
    event.preventDefault()
    void form.takeFile(file)
  }
  return (
    <section
      data-testid="mgch.panel"
      aria-label={t('mgch.panel.open')}
      onDrop={(event) => takeTransfer(event, event.dataTransfer)}
      onDragOver={(event) => event.preventDefault()}
      onPaste={(event) => takeTransfer(event, event.clipboardData)}
      className="mb-2 rounded-[var(--radius-lg)] border border-border bg-panel p-3 shadow-[var(--shadow-2)]"
    >
      <div className="flex items-center gap-1.5">
        <button type="button" data-testid="mgch.panel.mode_image" aria-pressed={form.values.mode === 'image'} onClick={() => form.set('mode', 'image')} className={LINK_CLASS}>{t('mgch.panel.mode_image')}</button>
        <button type="button" data-testid="mgch.panel.mode_video" aria-pressed={form.values.mode === 'video'} onClick={() => form.set('mode', 'video')} className={LINK_CLASS}>{t('mgch.panel.mode_video')}</button>
      </div>
      {setup && <SetupCard view={setup} values={access.machine ? { machine: access.machine } : undefined} />}
      <BasicFields form={form} fieldId={fieldId} />
      <InputImageField form={form} />
      <button type="button" data-testid="mgch.panel.advanced" aria-expanded={form.advanced} aria-controls={fieldId('advanced')} onClick={() => form.setAdvanced((open) => !open)} className={`mt-2.5 ${LINK_CLASS}`}>
        {t('mgch.panel.advanced')}
      </button>
      {form.advanced && <AdvancedFields form={form} fieldId={fieldId} />}
      {form.failure && <p role="alert" className="mt-2 text-[12px] text-err">{form.failure}</p>}
      <div className="mt-3 flex items-center justify-end gap-1.5">
        <button type="button" data-testid="mgch.panel.close" onClick={onClose} className={LINK_CLASS}>{t('mgch.panel.close')}</button>
        <button type="button" data-testid="mgch.panel.generate" disabled={!form.check.generateEnabled || form.sending || !!setup || access.denied} onClick={() => void form.generate()} className="rounded-md bg-accent px-3 py-1.5 text-[13px] font-medium text-on-accent disabled:opacity-40">
          {t('mgch.panel.generate')}
        </button>
      </div>
    </section>
  )
}
