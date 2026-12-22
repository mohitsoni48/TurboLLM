// The classifier state line of Settings > Media generation (MGNB-C-012, MGNB-C-105, MGNB-C-106; vector
// mgnb_classifier_state): from the status's `nsfw.classifier` block, the line's key (naming the media host on a
// forwarding device), the state's key, the count left while checking, the host's machine and the help text's key.
import type { MediaNsfwStatus } from '@contract/media-status'

export interface ClassifierLine {
  line: string
  state: string
  count: number | null
  machine: string | null
  help: string
}

export function classifierLine(classifier: MediaNsfwStatus['classifier']): ClassifierLine {
  const forwarded = classifier.forwarded
  return {
    line: forwarded ? 'mgnb.settings.classifier_state_host' : 'mgnb.settings.classifier_state',
    state: `mgnb.state.${classifier.state}`,
    count: classifier.state === 'checking' ? classifier.count : null,
    machine: forwarded ? classifier.machine : null,
    help: forwarded ? 'mgnb.settings.blur_help_forwarded' : 'mgnb.settings.blur_help',
  }
}
