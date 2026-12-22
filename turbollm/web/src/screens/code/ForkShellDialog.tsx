import { useState } from 'react'
import { TerminalSquare } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { Button } from '../../components/ui/button'
import { ApiError } from '../../lib/api'
import { forkCodeSession } from '../../lib/code-api'
import type { ShellOption } from '../../lib/code-types'
import { CustomShellDialog } from './CustomShellDialog'
import { ShellPicker, useShellCatalog } from './ShellPicker'

interface ForkShellDialogProps {
  sessionId: string
  /** The message the fork keeps the transcript up to; null keeps the dialog closed. */
  forkFrom: string | null
  goneShell: string
  onClose(): void
  onForked(forkedSessionId: string): void
}

/** Forks a session whose shell is gone into a shell the user picks (GitHub #52 item 4). Shown only once the
 *  shell is known gone; a session whose shell still works forks in one click without it. */
export function ForkShellDialog({ forkFrom, onClose, ...rest }: ForkShellDialogProps) {
  return (
    <Dialog open={forkFrom !== null} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent>
        {forkFrom !== null && <ForkShellForm forkFrom={forkFrom} onClose={onClose} {...rest} />}
      </DialogContent>
    </Dialog>
  )
}

/** The dialog's body. It unmounts when the dialog closes, so each opening starts on the gone shell with no refusal. */
function ForkShellForm({ sessionId, forkFrom, goneShell, onClose, onForked }: ForkShellDialogProps & { forkFrom: string }) {
  const shell = useForkShellChoice(goneShell)
  const request = useForkRequest(sessionId, onForked)
  const [customShellOpen, setCustomShellOpen] = useState(false)

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <TerminalSquare size={16} className="text-muted" /> Fork with another shell
        </DialogTitle>
        <DialogDescription>
          {shell.stillGone ? 'This session\'s shell is no longer available — pick another.' : 'The fork runs its commands in this shell.'}
        </DialogDescription>
      </DialogHeader>
      <div>
        <ShellPicker
          value={shell.choice}
          options={shell.catalog?.shells ?? []}
          canUseCustom={shell.catalog?.canUseCustom ?? false}
          loading={shell.detecting}
          onChange={shell.choose}
          onRefresh={shell.redetect}
          onCustom={() => setCustomShellOpen(true)}
          extraOption={shell.customOption}
        />
      </div>
      {request.refusal && <p role="alert" className="text-[12px] text-[color:var(--err)]">{request.refusal}</p>}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={shell.stillGone || request.forking} onClick={() => void request.fork(forkFrom, shell.choice)}>
          {request.forking ? 'Forking…' : 'Fork'}
        </Button>
      </DialogFooter>
      <CustomShellDialog open={customShellOpen} onClose={() => setCustomShellOpen(false)} onValidated={shell.acceptCustom} />
    </>
  )
}

/** The shell picked for the fork. It starts on the gone shell, which cannot be forked into, so the user has to choose. */
function useForkShellChoice(goneShell: string) {
  const { catalog, detecting, redetect } = useShellCatalog(true)
  const [choice, setChoice] = useState(goneShell)
  const [customOption, setCustomOption] = useState<ShellOption>()

  const acceptCustom = (option: ShellOption) => {
    setCustomOption(option)
    setChoice(option.ref)
  }

  return { catalog, detecting, redetect, choice, choose: setChoice, customOption, acceptCustom, stillGone: choice === goneShell }
}

function useForkRequest(sessionId: string, onForked: (forkedSessionId: string) => void) {
  const [forking, setForking] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)

  const fork = async (forkFrom: string, shell: string) => {
    setForking(true)
    setRefusal(null)
    try {
      const forked = await forkCodeSession(sessionId, forkFrom, shell)
      onForked(forked.sessionId)
    } catch (e) {
      setRefusal(e instanceof ApiError ? e.message : 'Could not fork this session.')
    } finally {
      setForking(false)
    }
  }

  return { fork, forking, refusal }
}
