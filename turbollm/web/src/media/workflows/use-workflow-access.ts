// Whether this page may change workflows (SF-35, MGWF-C-070): only a credential with configuration access, and never
// on a forwarding device, whose media host owns the workflows (MGWF-C-060.3). Unknown until the settings read settles.
import { useConfigAccess } from '../../lib/config-access'

export type WorkflowAccess = 'unknown' | 'write' | 'read'

export function useWorkflowAccess(host: string | null | undefined): WorkflowAccess {
  const access = useConfigAccess()
  if (access === 'unknown') return 'unknown'
  return access === 'write' && !host ? 'write' : 'read'
}
