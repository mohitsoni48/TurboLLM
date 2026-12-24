import { useState } from 'react'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '../../components/ui/alert-dialog'
import { Button, type ButtonProps } from '../../components/ui/button'

export interface Confirmation {
  question: string
  detail: string
  confirmId: string
  confirmLabel: string
  onConfirm: () => void
}

/** Asks before something is removed. Open while there is something to confirm, so a menu item can open it too. */
export function ConfirmDialog({ asked, onClose }: { asked: Confirmation | undefined; onClose: () => void }) {
  return (
    <AlertDialog open={!!asked} onOpenChange={(open) => { if (!open) onClose() }}>
      {asked && (
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{asked.question}</AlertDialogTitle>
            <AlertDialogDescription>{asked.detail}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction data-testid={asked.confirmId} onClick={asked.onConfirm}>{asked.confirmLabel}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  )
}

type Props = Omit<ButtonProps, 'onClick'> & Omit<Confirmation, 'confirmLabel'> & { children: string }

/** A button whose action happens only once it is confirmed. */
export function ConfirmButton({ question, detail, confirmId, onConfirm, children, ...button }: Props) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button {...button} onClick={() => setOpen(true)}>{children}</Button>
      <ConfirmDialog asked={open ? { question, detail, confirmId, onConfirm, confirmLabel: children } : undefined}
        onClose={() => setOpen(false)} />
    </>
  )
}
