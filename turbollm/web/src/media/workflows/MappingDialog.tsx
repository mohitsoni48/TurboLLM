// The mapping step of an import, an edit or a replacement (MGWF-C-040-049): mode and name, the eight field blocks, the
// readiness of the staged file, the daemon's problems on a refused save (every one, by field), and Save. A modal that
// holds focus and returns it (MGWF-C-072).
import type { WorkflowField, WorkflowMode } from '@contract/media-workflows'
import { useState } from 'react'
import { Button } from '../../components/ui/button'
import { type StagedFile, WorkflowCallError, workflowApi } from '../../lib/mgwf-api'
import { FieldBlock } from './FieldBlock'
import { isVideo, type MappingForm, savedSettings, startForm, withoutTarget, withRange, withTarget } from './mapping-form'
import { ModalShell } from './ModalShell'
import { FIELD_ORDER, MODE_ORDER, type MgwfText, type Problem, useMgwfText } from './mgwf-text'
import { readinessText } from './readiness-text'

/** What the step saves: a new import, or an edit of `workflowId` (with a replacement file when one was staged). */
export type MappingTarget = { kind: 'import'; staged: StagedFile } | { kind: 'edit'; workflowId: string; mode: WorkflowMode; name: string; staged: StagedFile }

export function MappingDialog({ target, onClose }: { target: MappingTarget; onClose: () => void }) {
  const text = useMgwfText()
  const [mode, setMode] = useState<WorkflowMode>(target.kind === 'edit' ? target.mode : 'text_to_image')
  const [name, setName] = useState(target.kind === 'edit' ? target.name : (target.staged.name ?? ''))
  const [form, setForm] = useState<MappingForm>(() => startForm(target.staged, mode))
  const [problems, setProblems] = useState<Problem[]>(target.staged.problems ?? [])
  const [saving, setSaving] = useState(false)

  const save = () => {
    if (saving) return
    setSaving(true)
    send(target, mode, name, form)
      .then(onClose)
      .catch((failure: unknown) => {
        setSaving(false)
        setProblems(problemsOf(failure))
      })
  }
  const chooseMode = (next: WorkflowMode) => {
    setMode(next)
    setForm(startForm(target.staged, next))
    setProblems([])
  }
  const topProblems = problems.filter((problem) => !problem.field || !FIELD_ORDER.includes(problem.field as WorkflowField))

  return (
    <ModalShell testId="mgwf.mapping.dialog" title={text.t('mgwf.mapping.title')} onClose={onClose} wide>
      <div className="flex flex-col gap-3">
        <Identity text={text} mode={mode} name={name} modeFixed={target.kind === 'edit'} onMode={chooseMode} onName={setName} />
        {target.staged.readiness && (
          <p data-testid="mgwf.mapping.readiness" className="text-[12px] text-muted">
            {readinessText(target.staged.readiness, text)}
          </p>
        )}
        {topProblems.map((problem) => (
          <p key={problem.code} data-testid="mgwf.import.error" role="alert" className="text-[12px] text-[var(--err)]">
            {text.problem(problem)}
          </p>
        ))}
        {FIELD_ORDER.map((field) => (
          <FieldBlock
            key={field}
            field={field}
            form={form}
            nodes={target.staged.nodes}
            frames={isVideo(mode) ? (target.staged.frames ?? null) : null}
            problems={problems.filter((problem) => problem.field === field)}
            text={text}
            onAdd={(t) => setForm((current) => withTarget(current, field, t))}
            onRemove={(t) => setForm((current) => withoutTarget(current, field, t))}
            onRange={(part, value) => setForm((current) => withRange(current, field, part, value))}
            onFps={(fps) => setForm((current) => ({ ...current, fps }))}
          />
        ))}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {text.t('mgwf.confirm.decline')}
          </Button>
          <Button data-testid="mgwf.import.save" onClick={save} disabled={saving}>
            {text.t('mgwf.import.save')}
          </Button>
        </div>
      </div>
    </ModalShell>
  )
}

function Identity({ text, mode, name, modeFixed, onMode, onName }: { text: MgwfText; mode: WorkflowMode; name: string; modeFixed: boolean; onMode(mode: WorkflowMode): void; onName(name: string): void }) {
  return (
    <div className="flex flex-wrap gap-3 text-[13px]">
      <label className="flex flex-col gap-0.5">
        <span className="text-muted">{text.t('mgwf.import.mode')}</span>
        <select data-testid="mgwf.import.mode" className="rounded border border-border bg-panel px-2 py-1" value={mode} disabled={modeFixed} onChange={(event) => onMode(event.target.value as WorkflowMode)}>
          {MODE_ORDER.map((each) => (
            <option key={each} value={each}>
              {text.mode(each)}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-0.5">
        <span className="text-muted">{text.t('mgwf.import.name')}</span>
        <input data-testid="mgwf.import.name" className="rounded border border-border bg-panel px-2 py-1" value={name} onChange={(event) => onName(event.target.value)} />
      </label>
    </div>
  )
}

function send(target: MappingTarget, mode: WorkflowMode, name: string, form: MappingForm): Promise<unknown> {
  const settings = savedSettings(form, mode)
  if (target.kind === 'import') return workflowApi.saveImport(target.staged.importId ?? '', { ...settings, mode, name })
  const replacementId = target.staged.replacementId
  return workflowApi.edit(target.workflowId, { ...settings, ...(name === target.name ? {} : { name }), ...(replacementId ? { replacementId } : {}) })
}

/** A refused save's problems: each listed one, or the refusal's own code when it lists none. */
function problemsOf(failure: unknown): Problem[] {
  if (!(failure instanceof WorkflowCallError)) return [{ code: failure instanceof Error ? failure.message : String(failure) }]
  const listed = failure.body.problems ?? []
  if (listed.length > 0) return listed
  return failure.body.code ? [{ code: failure.body.code, params: failure.body.params }] : []
}
