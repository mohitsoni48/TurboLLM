// The percent sent to clients: over the whole workflow, never decreasing, never above 100 (MGEN-C-040.2, MGEN-C-105).

export function clampPercent(lastSent: number, computed: number): number {
  return Math.min(100, Math.max(lastSent, computed))
}

/**
 * Whole-workflow percent where every executed node and every sampling step of the running node is one unit
 * (owner clarify, revision 48): the running node counts as its steps, so a long sampler moves the bar steadily
 * instead of sharing one node's slice.
 */
export function workflowPercent(progress: { step: number; total: number; nodesDone: number; nodesTotal: number }): number {
  if (progress.nodesTotal <= 0) return progress.total > 0 ? (100 * progress.step) / progress.total : 0
  const stepUnits = Math.max(0, progress.total)
  const otherNodes = Math.max(0, progress.nodesTotal - 1)
  const nodesBefore = Math.min(otherNodes, Math.max(0, progress.nodesDone - 1))
  const unitsTotal = otherNodes + stepUnits
  if (unitsTotal === 0) return 0
  const stepsDone = Math.min(stepUnits, Math.max(0, progress.step))
  return (100 * (nodesBefore + stepsDone)) / unitsTotal
}
