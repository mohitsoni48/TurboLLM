// Where this device's media lives (MGGL-C-050): on a forwarding device the media host is the linked machine, named by
// the media status, and while the link is down nothing of the media files can be read.
import { useMediaGenerationStatus } from '../../lib/mgen-queries'

export interface MediaHost {
  /** The media host's name on a forwarding device, else null. */
  machine: string | null
  /** The media host's name while a forwarding device cannot reach it, else null. */
  unreachableHost: string | null
  /** The link's state, a key for reads that must be done again when it changes. */
  linkState: string | undefined
}

export function useMediaHost(): MediaHost {
  const status = useMediaGenerationStatus().data
  const link = status?.backend === 'forward' ? status.link : null
  const machine = link?.machine ?? null
  return { machine, unreachableHost: link?.state === 'unreachable' ? machine : null, linkState: link?.state }
}
