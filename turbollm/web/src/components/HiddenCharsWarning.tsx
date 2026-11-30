import { AlertTriangle } from 'lucide-react'

/** Said above a tool call to approve when what it shows holds hidden characters (lib/hidden-chars.ts), before the user
 *  reads past it to the buttons. Announced as an alert: the markers alone are easy to miss in a long block of code. */
export function HiddenCharsWarning({ count }: { count: number }) {
  return (
    <p role="alert" className="mt-1.5 flex items-start gap-1.5 text-[12px] font-medium text-[color:var(--warn)]">
      <AlertTriangle size={13} className="mt-px shrink-0" aria-hidden />
      <span>
        This contains {count === 1 ? 'a hidden character' : `${count} hidden characters`}, marked below. They can make
        text look different from what runs.
      </span>
    </p>
  )
}
