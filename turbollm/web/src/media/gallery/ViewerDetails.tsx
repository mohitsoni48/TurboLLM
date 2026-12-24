// What made the item, as the viewer shows it (MGGL-C-006.1, MGGL-C-050.3, MGGL-C-066): a description list of labelled
// rows (viewer-rows.ts) from the record alone, so a forwarding device shows them while its media host cannot be
// reached. Each row is a term with its label and a definition with the value in the locale's format; the definition
// carries the field's own test ID (`mggl.viewer.prompt`, `mggl.viewer.chat`, ...).
import type { GalleryItemAnswer } from '@contract/media-gallery'
import { browserLocale, formatCount, formatSize, type MgenText } from '../mgen-strings'
import type { MgglCountText } from './count-text'
import { durationText, momentText } from './gallery-text'
import { useMgglCountText, useMgglText } from './mggl-strings'
import { type ViewerRow, viewerRows } from './viewer-rows'

export function ViewerDetails({ item }: { item: GalleryItemAnswer }) {
  const t = useMgglText()
  const count = useMgglCountText()
  const locale = browserLocale()
  return (
    <dl data-testid="mggl.viewer.details" className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
      {viewerRows(item).map((row) => (
        <div key={row.labelKey} data-testid="mggl.viewer.row" className="contents">
          <dt data-testid="mggl.viewer.label" className="text-muted">
            {t(row.labelKey)}
          </dt>
          <dd data-testid={row.labelKey} className="min-w-0 break-words text-ink">
            {valueText(t, count, row, locale)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function valueText(t: MgenText, count: MgglCountText, row: ViewerRow, locale: string): string {
  switch (row.labelKey) {
    case 'mggl.viewer.type':
    case 'mggl.viewer.mode':
      return t(row.value)
    case 'mggl.viewer.size':
      return `${formatCount(row.value.width, locale)} × ${formatCount(row.value.height, locale)}`
    case 'mggl.viewer.length':
      return durationText(count, row.value)
    case 'mggl.viewer.seed':
    case 'mggl.viewer.steps':
      return formatCount(row.value, locale)
    case 'mggl.viewer.workflow':
      return `${row.value.name} ${row.value.version}`
    case 'mggl.viewer.origin': {
      const { key, ...params } = row.value
      return t(key, params)
    }
    case 'mggl.viewer.created':
      return momentText(row.value, locale)
    case 'mggl.viewer.file_size':
      return formatSize(row.value, locale)
    case 'mggl.viewer.prompt':
    case 'mggl.viewer.negative_prompt':
    case 'mggl.viewer.chat':
      return row.value
  }
}
