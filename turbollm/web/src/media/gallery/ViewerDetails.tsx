// What made the item, as the viewer shows it (MGGL-C-006.1, MGGL-C-050.3): type, mode, prompt, negative prompt, size,
// a video's length, seed, steps, workflow name and version, its chat or origin, created time and file size, from the
// record alone, so a forwarding device shows them while its media host cannot be reached.
import type { ReactNode } from 'react'
import { browserLocale, formatCount, formatSize, type MgenText } from '../mgen-strings'
import { kindOf } from './gallery-list'
import { durationText, modeName, momentText, originText, typeWord } from './gallery-text'
import { useMgglText } from './mggl-strings'
import type { ItemRead } from './wire'

interface Field {
  name: string
  label: string | null
  value: ReactNode
}

function numberField(resolved: Record<string, unknown>, field: string): number | null {
  const value = resolved[field]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function originOf(t: MgenText, item: ItemRead): string | null {
  if (item.deleted) return null
  return item.chat?.title ?? originText(t, item)
}

function fieldsOf(t: MgenText, item: ItemRead, locale: string): Field[] {
  const count = (value: number | null) => (value === null ? null : formatCount(value, locale))
  const negative = item.resolved.negative_prompt
  const size = item.width !== null && item.height !== null ? `${count(item.width)} × ${count(item.height)}` : null
  const fields: Field[] = [
    { name: 'type', label: null, value: typeWord(t, item) },
    { name: 'mode', label: null, value: modeName(t, item.mode) },
    { name: 'prompt', label: t('mgch.panel.prompt'), value: item.prompt },
    { name: 'negative_prompt', label: t('mgch.panel.negative_prompt'), value: typeof negative === 'string' && negative !== '' ? negative : null },
    { name: 'size', label: t('mgch.panel.size'), value: size },
    { name: 'length', label: t('mgch.panel.length'), value: kindOf(item) === 'video' && item.duration_s !== null ? durationText(t, item.duration_s, locale) : null },
    { name: 'seed', label: t('mgch.panel.seed'), value: count(numberField(item.resolved, 'seed')) },
    { name: 'steps', label: t('mgch.panel.steps'), value: count(numberField(item.resolved, 'steps')) },
    { name: 'workflow', label: t('mgch.panel.workflow'), value: item.workflow ? `${item.workflow.name} ${item.workflow.version}` : null },
    { name: 'origin', label: null, value: originOf(t, item) },
    { name: 'created', label: null, value: momentText(item.created_at, locale) },
    { name: 'file_size', label: null, value: formatSize(item.bytes, locale) },
  ]
  return fields.filter((field) => field.value !== null)
}

export function ViewerDetails({ item }: { item: ItemRead }) {
  const t = useMgglText()
  return (
    <div className="flex flex-col gap-1 text-[13px]">
      {fieldsOf(t, item, browserLocale()).map((field) => (
        <p key={field.name} data-testid={`mggl.viewer.${field.name}`} className="break-words text-ink">
          {field.label !== null && <span className="mr-2 text-muted">{field.label}</span>}
          {field.value}
        </p>
      ))}
    </div>
  )
}
