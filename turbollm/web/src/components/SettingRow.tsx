// One settings row in the layout of the General category's rows (MGEN-C-009): a title, a one-line description under it
// in the description style, and the row's control, if it has one, at the end of the row (below the text on a narrow
// screen). Each part carries `data-part` (title, description, control) so a layout check can measure it.
import type { ReactNode } from 'react'
import { cn } from '../lib/utils'

/** The row's text styles, shared with the General rows written out by hand. */
export const SETTING_TITLE_CLASS = 'text-[14px] font-medium text-ink'
export const SETTING_DESCRIPTION_CLASS = 'text-[12px] text-muted'
export const SETTING_ROW_CLASS = 'flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between'

export interface SettingRowProps {
  testId: string
  title: ReactNode
  description: ReactNode
  /** The title's element ID, for a control it names (aria-labelledby). */
  titleId?: string
  /** The description's element ID, for a control it describes (aria-describedby). */
  descriptionId?: string
  titleTestId?: string
  descriptionTestId?: string
  /** The row's control; it must carry `data-part="control"` itself. */
  control?: ReactNode
  className?: string
}

export function SettingRow({ testId, title, description, titleId, descriptionId, titleTestId, descriptionTestId, control, className }: SettingRowProps) {
  return (
    <div data-testid={testId} className={cn(SETTING_ROW_CLASS, className)}>
      <div className="min-w-0">
        <div id={titleId} data-testid={titleTestId} data-part="title" className={SETTING_TITLE_CLASS}>
          {title}
        </div>
        <div id={descriptionId} data-testid={descriptionTestId} data-part="description" className={SETTING_DESCRIPTION_CLASS}>
          {description}
        </div>
      </div>
      {control}
    </div>
  )
}
