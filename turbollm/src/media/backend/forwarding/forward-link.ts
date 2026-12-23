// The Turbo Link this device forwards media generation to (MGEN-C-005, MGEN-C-006, MGEN-C-107): the link chosen in
// Settings > Media generation, its machine name, and its availability read from the host's hello. A host whose link
// API version predates media generation, or that cannot be reached, is `forward_unreachable`; a token without
// `media:generate` is `forward_forbidden`. A call that hears nothing is retried with the same body (and so the same
// request key) a few times before the host counts as unreachable.
import type { Config, DeepReadonly } from '../../../config/config'
import { LinkClient } from '../../../link/link-client'
import { MEDIA_LINK_API_VERSION } from '../../../link/protocol'
import type { MediaClock } from '../../clock'
import { availabilityOf, type LinkFacts } from '../../domain/availability'
import { MEDIA_CAPABILITY } from '../../domain/access'
import { type HostAnswer, LinkMediaClient } from './link-media-client'

export interface ChosenLink {
  id: string
  /** The host's machine name as this device knows the link. */
  machine: string
  client: LinkMediaClient
}

export interface ForwardAvailability {
  state: string
  modes: string[]
  machine?: string
  /** The setup action shown with the state: Settings > Media generation, where the link is chosen (MGEN-C-006.1). */
  action?: 'open_link_settings'
}

/** Waits before each retry of a call that heard nothing (MGEN-C-007.3). */
const RETRY_DELAYS_MS = [250, 1000, 2000]

export class ForwardLink {
  constructor(
    private readonly config: () => DeepReadonly<Config>,
    private readonly clock: MediaClock,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** The link chosen in Settings > Media generation, or null when none is chosen or it no longer exists. */
  chosen(): ChosenLink | null {
    const id = this.config().mediaGeneration.linkId
    return id ? this.byId(id) : null
  }

  /** Link `id`, for a job or item made through a link that may no longer be the chosen one. */
  byId(id: string): ChosenLink | null {
    const record = this.config().links.find((link) => link.id === id)
    if (!record) return null
    return { id: record.id, machine: record.name, client: new LinkMediaClient(record, this.fetchImpl, this.clock) }
  }

  async availability(): Promise<ForwardAvailability> {
    const link = this.chosen()
    const record = link ? this.config().links.find((each) => each.id === link.id) : undefined
    if (!link || !record) return { state: availabilityOf({ backend: 'forward', link: null }), modes: [], action: 'open_link_settings' }
    const facts = await linkFacts(new LinkClient(record, { fetchImpl: this.fetchImpl }))
    const state = availabilityOf({ backend: 'forward', link: facts })
    if (state !== 'ready') return { state, modes: [], machine: link.machine }
    const host = await link.client.availability()
    if (host.kind === 'unreachable') return { state: 'forward_unreachable', modes: [], machine: link.machine }
    const modes = Array.isArray(host.body.modes) ? host.body.modes.filter((mode): mode is string => typeof mode === 'string') : []
    return { state, modes, machine: link.machine }
  }

  /** Runs `call` until the host answers, retrying on silence; `unreachable` after the last retry. */
  async withRetries(call: () => Promise<HostAnswer>): Promise<HostAnswer> {
    let answer = await call()
    for (const delay of RETRY_DELAYS_MS) {
      if (answer.kind === 'answer') return answer
      await this.sleep(delay)
      answer = await call()
    }
    return answer
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.clock.setTimeout(resolve, ms))
  }
}

async function linkFacts(client: LinkClient): Promise<LinkFacts> {
  const probe = await client.hello()
  if (probe.kind !== 'ok') return { isReachable: false, supportsMedia: false, grantsMediaGenerate: false }
  return {
    isReachable: true,
    supportsMedia: probe.version >= MEDIA_LINK_API_VERSION,
    grantsMediaGenerate: probe.capabilities.includes(MEDIA_CAPABILITY),
  }
}
