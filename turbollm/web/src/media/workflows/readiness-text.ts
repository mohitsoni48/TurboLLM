// A readiness as its `mgwf.readiness.*` text (MGWF-C-010): the count of missing files, the missing node types, the
// reason an invalid workflow cannot run, or that ComfyUI is not running.
import type { Readiness } from '@contract/media-workflows'
import type { MgwfText } from './mgwf-text'

export function readinessText(readiness: Readiness, text: MgwfText): string {
  switch (readiness.state) {
    case 'ready':
      return text.t('mgwf.readiness.ready')
    case 'models_missing':
      return text.t('mgwf.readiness.models_missing', { count: readiness.missingModels.length })
    case 'nodes_missing':
      return text.t('mgwf.readiness.nodes_missing', { nodes: readiness.missingNodes.join(', ') })
    case 'invalid':
      return text.t('mgwf.readiness.invalid', { reason: readiness.reason ? text.t(readiness.reason) : '' })
    case 'not_checked':
      return text.t('mgwf.readiness.not_checked')
  }
}
