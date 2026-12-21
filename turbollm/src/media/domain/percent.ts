// The percent sent to clients: over the whole workflow, never decreasing, never above 100 (MGEN-C-040.2, MGEN-C-105).

export function clampPercent(lastSent: number, computed: number): number {
  return Math.min(100, Math.max(lastSent, computed))
}

/** Whole-workflow percent from executed nodes and the current node's sampling steps. */
export function workflowPercent(progress: { step: number; total: number; nodesDone: number; nodesTotal: number }): number {
  if (progress.nodesTotal <= 0) return progress.total > 0 ? (100 * progress.step) / progress.total : 0
  const nodeShare = progress.total > 0 ? progress.step / progress.total : 0
  const doneBefore = Math.max(0, progress.nodesDone - 1)
  return (100 * (doneBefore + nodeShare)) / progress.nodesTotal
}
