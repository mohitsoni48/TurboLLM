// Mounted once for the app: keeps the Computer data current, and says on any other screen that a run is waiting.
import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Button } from '../../components/ui/button'
import { useComputerEnabled, useComputerEvents, useComputerOverview } from '../../lib/computer-queries'

const TOAST_ID = 'computer-waiting'

export function ComputerNotice() {
  const enabled = useComputerEnabled() === true
  useComputerEvents(enabled)
  const pendingId = useComputerOverview(enabled).data?.activeRun?.pending?.id
  const elsewhere = useLocation().pathname !== '/computer'
  const navigate = useNavigate()
  useEffect(() => {
    if (!pendingId || !elsewhere) return
    toast.custom(() => (
      <div data-testid="computer-waiting-toast" className="flex items-center gap-3 rounded-md border border-border bg-panel p-3 text-[13px] text-ink">
        <span>The browser agent is waiting for you.</span>
        <Button size="sm" onClick={() => navigate('/computer')}>Open Computer</Button>
      </div>
    ), { id: TOAST_ID, duration: Infinity })
    return () => { toast.dismiss(TOAST_ID) }
  }, [pendingId, elsewhere, navigate])
  return null
}
