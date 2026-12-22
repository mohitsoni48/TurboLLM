// The modal every Workflows dialog uses (MGWF-C-072.2, MGWF-C-072.4): the app's Dialog root (hardware Back closes it),
// focus moved inside and held there, Escape closing it, and focus returned to the control that opened it. No
// built-in close button with fixed English text: each dialog's own decline control closes it (MGWF-C-073.1).
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { type ReactNode, useState } from 'react'
import { Dialog } from '../../components/ui/dialog'

export function ModalShell({
  testId,
  title,
  onClose,
  wide,
  children,
}: {
  testId: string
  title: string
  onClose: () => void
  wide?: boolean
  children: ReactNode
}) {
  // Radix returns focus to a Dialog.Trigger; these dialogs open from ordinary buttons, so the control focused when the
  // dialog opened is kept and focused again on close.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null))
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <DialogPrimitive.Content
          data-testid={testId}
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            if (!opener?.isConnected) return
            event.preventDefault()
            opener.focus()
          }}
          className={`fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100%_-_2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[var(--radius-lg)] border border-border bg-panel p-5 shadow-[var(--shadow-2)] focus:outline-none ${wide ? 'max-w-2xl' : 'max-w-md'}`}
        >
          <DialogPrimitive.Title className="mb-3 text-[16px] font-semibold text-ink">{title}</DialogPrimitive.Title>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </Dialog>
  )
}
