// The ComfyUI start command and working folder in Settings > ComfyUI (MGEN-C-003.7, MGEN-C-084.6): shown exactly as
// saved, edited as typed (nothing is trimmed: the command runs as typed), saved when a field is left. Both are
// described by the hint that says when TurboLLM runs the command. In a browser on another device (MGEN-C-003.8) both
// are read-only, still reached by Tab, and also described by the note that they can be changed only on this computer:
// the daemon refuses their change from any other client.
import { useId, useState } from 'react'
import { toast } from '../components/ui/sonner'
import { ApiError } from '../lib/api'
import { useNetworkInfo, useSettings } from '../lib/queries'
import { useMgenText } from './mgen-strings'

type StartField = 'startCommand' | 'workingFolder'

export function ComfyUiStartFields() {
  const t = useMgenText()
  const hintId = useId()
  const localOnlyId = useId()
  // Read-only once the daemon said this browser is not on its computer; until it answered, the fields are as on this
  // computer, and a change the daemon refuses is reported as any refused save is.
  const isRemoteBrowser = useNetworkInfo().data?.isHost === false
  const describedBy = isRemoteBrowser ? `${localOnlyId} ${hintId}` : hintId
  const fieldProps = { hintIds: describedBy, isReadOnly: isRemoteBrowser }
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <StartFieldInput field="startCommand" testId="mgen.settings.comfyui_start_command" label={t('mgen.settings.comfyui_start_command')} {...fieldProps} />
      <StartFieldInput field="workingFolder" testId="mgen.settings.comfyui_working_folder" label={t('mgen.settings.comfyui_working_folder')} {...fieldProps} />
      {isRemoteBrowser && (
        <p id={localOnlyId} data-testid="mgen.settings.local_only" className="text-[12px] text-muted">
          {t('mgen.settings.local_only')}
        </p>
      )}
      <p id={hintId} data-testid="mgen.settings.comfyui_start_hint" className="text-[12px] text-muted">
        {t('mgen.settings.comfyui_start_hint')}
      </p>
    </div>
  )
}

interface StartFieldInputProps {
  field: StartField
  testId: string
  label: string
  hintIds: string
  isReadOnly: boolean
}

function StartFieldInput({ field, testId, label, hintIds, isReadOnly }: StartFieldInputProps) {
  const inputId = useId()
  const { query, save } = useSettings()
  const saved = query.data?.comfyui?.[field] ?? ''
  // The text being edited; null while it is the saved value.
  const [draft, setDraft] = useState<string | null>(null)

  const commit = () => {
    if (isReadOnly || draft === null || draft === saved) {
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
        aria-describedby={hintIds}
        readOnly={isReadOnly}
        value={isReadOnly ? saved : (draft ?? saved)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        spellCheck={false}
        className="rounded-md border border-border bg-transparent px-2 py-1.5 font-mono text-[12px] text-ink"
      />
    </div>
  )
}
