// The ComfyUI start command and working folder in Settings > ComfyUI (MGEN-C-003.7, MGEN-C-084.6): shown exactly as
// saved, edited as typed (nothing is trimmed: the command runs as typed), saved when a field is left. Both are
// described by the hint that says when TurboLLM runs the command.
import { useId, useState } from 'react'
import { toast } from '../components/ui/sonner'
import { ApiError } from '../lib/api'
import { useSettings } from '../lib/queries'
import { useMgenText } from './mgen-strings'

type StartField = 'startCommand' | 'workingFolder'

export function ComfyUiStartFields() {
  const t = useMgenText()
  const hintId = useId()
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <StartFieldInput field="startCommand" testId="mgen.settings.comfyui_start_command" label={t('mgen.settings.comfyui_start_command')} hintId={hintId} />
      <StartFieldInput field="workingFolder" testId="mgen.settings.comfyui_working_folder" label={t('mgen.settings.comfyui_working_folder')} hintId={hintId} />
      <p id={hintId} data-testid="mgen.settings.comfyui_start_hint" className="text-[12px] text-muted">
        {t('mgen.settings.comfyui_start_hint')}
      </p>
    </div>
  )
}

function StartFieldInput({ field, testId, label, hintId }: { field: StartField; testId: string; label: string; hintId: string }) {
  const inputId = useId()
  const { query, save } = useSettings()
  const saved = query.data?.comfyui?.[field] ?? ''
  // The text being edited; null while it is the saved value.
  const [draft, setDraft] = useState<string | null>(null)

  const commit = () => {
    if (draft === null || draft === saved) {
      setDraft(null)
      return
    }
    save.mutate(
      { comfyui: field === 'startCommand' ? { startCommand: draft } : { workingFolder: draft } },
      {
        onSuccess: () => setDraft(null),
        onError: (e) => toast.error(e instanceof ApiError ? e.message : String(e)),
      },
    )
  }

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-[13px] font-medium text-ink">
        {label}
      </label>
      <input
        id={inputId}
        type="text"
        data-testid={testId}
        aria-describedby={hintId}
        value={draft ?? saved}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        spellCheck={false}
        className="rounded-md border border-border bg-transparent px-2 py-1.5 font-mono text-[12px] text-ink"
      />
    </div>
  )
}
