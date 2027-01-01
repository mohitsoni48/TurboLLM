// Which version of a default workflow is in effect after an update (MGWF-C-005, MGWF-C-101): the shipped version
// when it reads ready, when the kept copy does not, or when there is no kept copy; otherwise the kept copy. While the
// backend is not ready the last decision is reused. Taking effect replaces the kept copy.

export interface VersionReadiness {
  version: number
  readiness: string
}

export interface VersionDecision {
  inEffect: number
  waiting: number | null
  keptAfter: number
}

export function versionInEffect(request: {
  backendReady: boolean
  shipped: VersionReadiness
  kept: VersionReadiness | null
  lastDecision: number | null
}): VersionDecision {
  const { shipped, kept } = request
  const inEffect = decidedVersion(request)
  const takesEffect = inEffect === shipped.version || kept === null
  return { inEffect, waiting: takesEffect ? null : shipped.version, keptAfter: takesEffect ? shipped.version : kept.version }
}

function decidedVersion(request: { backendReady: boolean; shipped: VersionReadiness; kept: VersionReadiness | null; lastDecision: number | null }): number {
  const { shipped, kept } = request
  if (!request.backendReady && request.lastDecision !== null) return request.lastDecision
  if (shipped.readiness === 'ready' || kept === null || kept.readiness !== 'ready') return shipped.version
  return kept.version
}
