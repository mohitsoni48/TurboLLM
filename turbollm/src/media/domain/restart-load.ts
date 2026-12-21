// Which model loads at daemon start (MGEN-C-060, MGEN-C-109): a durable swap record wins over "Load the last model at
// startup", and at most one model loads.

export interface ModelChoice<O = string> {
  model: string
  options: O
}

export function startupLoads<O>(start: {
  swapRecord: ModelChoice<O> | null
  loadLastOnStart: boolean
  lastModel: ModelChoice<O> | null
}): ModelChoice<O>[] {
  if (start.swapRecord) return [start.swapRecord]
  if (start.loadLastOnStart && start.lastModel) return [start.lastModel]
  return []
}
