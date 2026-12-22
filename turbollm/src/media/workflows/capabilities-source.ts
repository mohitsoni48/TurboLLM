// Where a daemon's workflow capabilities read comes from (MGWF-C-060.3): its own catalog on a media host, the linked
// media host's read on a forwarding device, which never answers with local values.
import type { WorkflowCapabilities } from '../../contract/media-workflows'
import type { WorkflowCatalog } from './workflow-catalog'

export type CapabilitiesRead = { ok: true; capabilities: WorkflowCapabilities } | { ok: false; status: number; body: Record<string, unknown> }

export interface CapabilitiesSource {
  read(): Promise<CapabilitiesRead>
}

/** The media host's own read. */
export function localCapabilities(catalog: WorkflowCatalog): CapabilitiesSource {
  return { read: async () => ({ ok: true, capabilities: await catalog.capabilities() }) }
}
