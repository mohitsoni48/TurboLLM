import { useEffect, useState, type FormEvent } from 'react'
import { TerminalSquare } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { ApiError } from '../../lib/api'
import { validateCustomShell } from '../../lib/code-api'
import type { ShellOption } from '../../lib/code-types'

/** Lets a host user point a session at a shell binary of their own. The daemon decides whether the
 *  path is usable; this dialog only refuses an empty field. */
export function CustomShellDialog({ open, onClose, onValidated, scope = 'session' }: {
  open: boolean
  /** What the chosen shell is for: this session (the launchpad, a fork) or the default for new sessions (Settings). */
  scope?: 'session' | 'default'
  onClose(): void
  onValidated(option: ShellOption): void
}) {
  const [path, setPath] = useState('')
  const [refusal, setRefusal] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    if (open) { setPath(''); setRefusal(null) }
  }, [open])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setChecking(true)
    setRefusal(null)
    try {
      const verdict = await validateCustomShell(path.trim())
      if (!verdict.ok) { setRefusal(verdict.message); return }
      onValidated(verdict.option)
      onClose()
    } catch (e) {
      setRefusal(validationFailureMessage(e))
    } finally {
      setChecking(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TerminalSquare size={16} className="text-muted" /> Custom shell
            </DialogTitle>
            <DialogDescription>
              Enter the full path to a shell on this computer. {scope === 'default' ? 'It becomes the default for new Code sessions.' : 'It is used for this session only.'}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            aria-label="Shell path"
            placeholder="Full path to the shell"
            spellCheck={false}
            autoComplete="off"
          />
          {refusal && <p role="alert" className="mt-2 text-[12px] text-[color:var(--err)]">{refusal}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!path.trim() || checking}>
              {checking ? 'Checking…' : 'Use this shell'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function validationFailureMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Could not check that shell.'
}
