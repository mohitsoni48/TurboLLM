// The one-time grant migration of MGEN-C-070.6 / MGEN-C-111: a link token whose grant lists exactly the capabilities
// of the previous full preset gains `media:generate`; every other grant is unchanged; running it again changes nothing.
import { MEDIA_CAPABILITY } from './access'

export interface GrantedKey {
  id: string
  grant: null | { kind?: 'link' | 'remote'; capabilities: string[] }
}

export function migrateGrants<K extends GrantedKey>(keys: K[], previousFullPreset: readonly string[]): K[] {
  return keys.map((key) => (isPreviousFullLinkGrant(key, previousFullPreset) ? withMediaGenerate(key) : key))
}

/** Whether a key is a link token holding exactly the previous full preset. */
export function isPreviousFullLinkGrant(key: GrantedKey, previousFullPreset: readonly string[]): boolean {
  if (!key.grant || (key.grant.kind ?? 'link') !== 'link') return false
  const held = new Set(key.grant.capabilities)
  const preset = new Set(previousFullPreset)
  return held.size === preset.size && [...preset].every((capability) => held.has(capability))
}

function withMediaGenerate<K extends GrantedKey>(key: K): K {
  const grant = key.grant as NonNullable<GrantedKey['grant']>
  return { ...key, grant: { ...grant, capabilities: [...grant.capabilities, MEDIA_CAPABILITY] } }
}
