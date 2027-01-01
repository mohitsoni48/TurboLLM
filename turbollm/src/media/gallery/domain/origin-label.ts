// The origin label of an item with no chat (MGGL-C-001.4): `mggl.origin.api`, or `mggl.origin.forwarded` naming the
// device by the link token's current name without its `link:` prefix (SF-12).

export interface OriginLabelValue {
  origin_key: 'mggl.origin.api' | 'mggl.origin.forwarded'
  origin_params: Record<string, string>
}

const LINK_PREFIX = 'link:'

export function originLabel(originKind: string, device: string | null): OriginLabelValue | null {
  if (originKind === 'api') return { origin_key: 'mggl.origin.api', origin_params: {} }
  if (originKind === 'forwarded') return { origin_key: 'mggl.origin.forwarded', origin_params: { device: deviceName(device ?? '') } }
  return null
}

/** A link token's name as the gallery shows it: `link:Pixel 8` is `Pixel 8`. */
export function deviceName(tokenName: string): string {
  return tokenName.startsWith(LINK_PREFIX) ? tokenName.slice(LINK_PREFIX.length) : tokenName
}
