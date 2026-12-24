// Whether this page may change workflows (SF-35, MGWF-C-070): only a credential with configuration access, and never
// on a forwarding device, whose media host owns the workflows (MGWF-C-060.3). Unknown until both the settings read and
// the capabilities read have answered, so no write control shows before the read confirms this device is the media
// host (SB-15).
import { useConfigAccess } from '../../lib/config-access'

export type WorkflowAccess = 'unknown' | 'write' | 'read'

/** `host` is the capabilities read's media host: a machine name on a forwarding device, null on the host itself, and
 *  undefined while no read has answered. */
export function useWorkflowAccess(host: string | null | undefined): WorkflowAccess {
  const access = useConfigAccess()
  if (access === 'unknown' || host === undefined) return 'unknown'
  return access === 'write' && host === null ? 'write' : 'read'
}
