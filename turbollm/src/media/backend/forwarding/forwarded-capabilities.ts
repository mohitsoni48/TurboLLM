// The workflow capabilities on a forwarding device (MGWF-C-060.3, MGWF-C-060.4): the linked media host's read, named
// by the host's machine name, and the host's `mgwf.*` events passed on to this device's subscribers. With the host
// out of reach the read is `forward_unreachable`, never local values.
import type { WorkflowCapabilities } from '../../../contract/media-workflows'
import type { MediaEventSink } from '../../events/media-event-hub'
import { fillString } from '../../strings'
import type { CapabilitiesRead, CapabilitiesSource } from '../../workflows/capabilities-source'
import type { ForwardLink } from './forward-link'

function unreachable(machine?: string): CapabilitiesRead {
  const reason = fillString('mgen.error.forward_unreachable', { machine: machine ?? 'The media host' })
  return { ok: false, status: 503, body: { error: { code: 'forward_unreachable', category: 'forward_unreachable', reason, ...(machine ? { machine } : {}) } } }
}

export class ForwardedCapabilities implements CapabilitiesSource {
  constructor(
    private readonly link: ForwardLink,
    private readonly events: MediaEventSink,
  ) {}

  async read(): Promise<CapabilitiesRead> {
    const chosen = this.link.chosen()
    if (!chosen) return unreachable()
    const answer = await chosen.client.workflowCapabilities()
    if (answer.kind === 'unreachable' || answer.status >= 500) return unreachable(chosen.machine)
    if (answer.status !== 200) return { ok: false, status: answer.status === 403 ? 403 : 503, body: answer.body }
    return { ok: true, capabilities: { ...(answer.body as unknown as WorkflowCapabilities), host: chosen.machine } }
  }

  /** A host `mgwf.*` event: passed on, the capabilities in it named by the host. */
  hostEvent(event: { name: string; data: Record<string, unknown> }): void {
    if (event.name !== 'mgwf.capabilities' && event.name !== 'mgwf.download') return
    const machine = this.link.chosen()?.machine ?? null
    const capabilities = event.data.capabilities as WorkflowCapabilities | undefined
    const data = capabilities ? { ...event.data, capabilities: { ...capabilities, host: machine } } : event.data
    this.events.publish({ name: event.name, credential: null, data })
  }
}
