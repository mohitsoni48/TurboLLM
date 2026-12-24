// The one place a workflow's version is rendered (MGWF-C-074.3, MGWF-C-112): always labelled, never a bare number.
import type { MgwfText } from './mgwf-text'

export function versionLabel(version: number, text: MgwfText): string {
  return text.t('mgwf.row.version', { version })
}
