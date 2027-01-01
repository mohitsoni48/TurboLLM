// A result's settings, one step away (MGCH-C-038): the mode, prompt, negative prompt, resolved size, length and each
// item's duration for video, seed, steps, the workflow name and version, and the fields the workflow ignored, from the
// job and media records the part's Details read returns. Numbers follow the browser's locale (MGCH-C-070.2). A read
// that fails, does not answer or answers another shape shows the inline Details error in this card only; closing and
// opening Details reads again (MGCH-C-094).
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { readPartDetails } from '../../lib/mgch-api'
import { browserLocale, formatCount } from '../mgen-strings'
import { type ShownDetails, shownDetails } from './details-answer'
import { useMgchText } from './mgch-strings'
import type { PartRef } from './useJobCard'

/** The most fraction digits an item's duration is shown with. */
const DURATION_DIGITS = 2

const AREA_CLASS = 'mt-2 rounded-lg border border-border bg-panel-2 px-3 py-2 text-[12px]'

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

function detailRows(shown: ShownDetails, t: ReturnType<typeof useMgchText>, locale: string): Row[] {
  const ignored = shown.ignoredFields
  const count = (value: unknown) => {
    const number = numberOf(value)
    return number === null ? null : formatCount(number, locale)
  }
  const width = count(shown.size.width)
  const height = count(shown.size.height)
  const rows: Row[] = [
    { label: t('mgch.panel.prompt'), value: textOf(shown.prompt), ignored: false },
    { label: t('mgch.panel.negative_prompt'), value: textOf(shown.negativePrompt), ignored: ignored.includes('negative_prompt') },
    { label: t('mgch.panel.size'), value: width !== null && height !== null ? `${width} × ${height}` : null, ignored: ignored.includes('width') || ignored.includes('height') },
    ...(shown.durationsS ? [{ label: t('mgch.panel.length'), value: lengthText(count(shown.lengthS), shown.durationsS, locale), ignored: ignored.includes('length_s') }] : []),
    { label: t('mgch.panel.seed'), value: count(shown.seed), ignored: ignored.includes('seed') },
    { label: t('mgch.panel.steps'), value: count(shown.steps), ignored: ignored.includes('steps') },
    { label: t('mgch.panel.workflow'), value: textOf(shown.workflow.name) === null ? null : `${shown.workflow.name} ${shown.workflow.version}`, ignored: false },
  ]
  return rows.filter((row) => row.value !== null)
}

/** A video's length from its job record, with each item's own duration beside it (MGCH-C-038.4). */
function lengthText(length: string | null, durations: readonly unknown[], locale: string): string | null {
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: DURATION_DIGITS })
  const measured = durations.flatMap((duration) => {
    const seconds = numberOf(duration)
    return seconds === null ? [] : [format.format(seconds)]
  })
  if (measured.length === 0) return length
  return length === null ? measured.join(', ') : `${length} (${measured.join(', ')})`
}

export function ResultDetails({ part }: { part: PartRef }) {
  const t = useMgchText()
  const details = useQuery({
    queryKey: ['mgch-details', part.convId, part.messageId, part.partId],
    // The read is not tied to the query's abort signal: a remount (React's development double mount) would abort it
    // and read again, so a failed read could be replaced by a second one. The read ends at its own deadline; one
    // activation of Details makes one read, and closing and opening Details reads again (MGCH-C-094.3).
    queryFn: () => readPartDetails(part.convId, part.messageId, part.partId),
    retry: false,
  })
  if (details.isError) {
    return (
      <p data-testid="mgch.result.details_error" role="alert" className={`${AREA_CLASS} text-err`}>
        {t('mgch.result.details_failed')}
      </p>
    )
  }
  if (!details.data) return null
  const shown = shownDetails(details.data)
  return (
    <div data-testid="mgch.result.details_panel" className={AREA_CLASS}>
      <p className="font-medium text-ink">{t(shown.mode)}</p>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {detailRows(shown, t, browserLocale()).map((row) => (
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
