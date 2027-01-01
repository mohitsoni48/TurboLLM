// The building blocks Settings sections share (MGWF-C-112): the space between sections and between cards, the card,
// the section heading and the section header with an action at its end. A section built from these looks like its
// siblings without sizes or gaps of its own.
import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '../../lib/utils'

/** The vertical space between Settings sections and between the cards of a section. */
export const SETTINGS_STACK_GAP = 'gap-6'

type CardElement = 'section' | 'fieldset' | 'div'

export function SettingsCard({ as: Element = 'section', className, ...props }: HTMLAttributes<HTMLElement> & { as?: CardElement }) {
  return <Element className={cn('m-0 min-w-0 rounded-lg border border-border bg-panel p-4', className)} {...props} />
}

export function SettingsHeading({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn('text-[13px] font-semibold uppercase tracking-wide text-faint', className)} {...props} />
}

/** A section's header: its heading, and an optional action at the end, centred on the heading and wrapping below it
 *  when the window is too narrow for both. */
export function SettingsSectionHeader({ heading, action, className, ...props }: HTMLAttributes<HTMLDivElement> & { heading: ReactNode; action?: ReactNode }) {
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-x-3 gap-y-2', className)} {...props}>
      {heading}
      {action}
    </div>
  )
}
