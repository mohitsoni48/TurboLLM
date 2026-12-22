// A result's settings, one step away (MGCH-C-038): the mode, prompt, negative prompt, resolved size, length for
// video, seed, steps, the workflow name and version, and the fields the workflow ignored, from the job and media
// records the part's Details read returns. Numbers follow the browser's locale (MGCH-C-070.2).
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { readPartDetails } from '../../lib/mgch-api'
import { browserLocale, formatCount } from '../mgen-strings'
import type { PartDetails } from './generation-types'
import { useMgchText } from './mgch-strings'
import type { PartRef } from './useJobCard'

function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

interface Row {
  label: string
  value: ReactNode
  ignored: boolean
}

function detailRows(details: PartDetails, t: ReturnType<typeof useMgchText>, locale: string): Row[] {
  const { requested, resolved, ignored_fields: ignored, workflow, mode } = details.job
  const count = (value: number | null) => (value === null ? null : formatCount(value, locale))
  const pick = (field: string) => resolved[field] ?? requested[field]
  const width = numberOf(pick('width'))
  const height = numberOf(pick('height'))
  const rows: (Row & { shown: unknown })[] = [
    { label: t('mgch.panel.prompt'), value: textOf(requested.prompt), shown: requested.prompt, ignored: false },
    { label: t('mgch.panel.negative_prompt'), value: textOf(requested.negative_prompt), shown: requested.negative_prompt, ignored: ignored.includes('negative_prompt') },
    { label: t('mgch.panel.size'), value: width !== null && height !== null ? `${count(width)} × ${count(height)}` : null, shown: width, ignored: ignored.includes('width') || ignored.includes('height') },
    ...(mode.endsWith('_video') ? [{ label: t('mgch.panel.length'), value: count(numberOf(pick('length_s'))), shown: pick('length_s'), ignored: ignored.includes('length_s') }] : []),
    { label: t('mgch.panel.seed'), value: count(numberOf(pick('seed'))), shown: pick('seed'), ignored: ignored.includes('seed') },
    { label: t('mgch.panel.steps'), value: count(numberOf(pick('steps'))), shown: pick('steps'), ignored: ignored.includes('steps') },
    { label: t('mgch.panel.workflow'), value: `${workflow.name} ${workflow.version}`, shown: workflow.name, ignored: false },
  ]
  return rows.filter((row) => row.value !== null && row.shown !== undefined && row.shown !== null)
}

export function ResultDetails({ part }: { part: PartRef }) {
  const t = useMgchText()
  const details = useQuery({
    queryKey: ['mgch-details', part.convId, part.messageId, part.partId],
    queryFn: ({ signal }) => readPartDetails(part.convId, part.messageId, part.partId, signal),
    retry: false,
  })
  if (!details.data) return null
  const locale = browserLocale()
  const mode = details.data.job.mode
  return (
    <div data-testid="mgch.result.details_panel" className="mt-2 rounded-lg border border-border bg-panel-2 px-3 py-2 text-[12px]">
      <p className="font-medium text-ink">{t(mode.endsWith('_video') ? 'mgch.panel.mode_video' : 'mgch.panel.mode_image')}</p>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {detailRows(details.data, t, locale).map((row) => (
          <div key={row.label} className="contents">
            <dt className="text-muted">{row.label}</dt>
            <dd className="text-ink">
              {row.value}
              {row.ignored && <span className="ml-1 text-faint">({t('mgch.panel.field_unused')})</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
