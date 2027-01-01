// The total progress a mode's row shows for its downloading model set (MGWF-C-023): received over total bytes of the
// set, never lower than the percent shown before, so a file restarting from zero (MGWF-C-025.3) holds the percent.

export interface SetProgress {
  report(file: string, received: number): number
}

export function createSetProgress(totals: Record<string, number>): SetProgress {
  const received = new Map(Object.keys(totals).map((name) => [name, 0]))
  const total = Object.values(totals).reduce((sum, bytes) => sum + bytes, 0)
  let shown = 0
  return {
    report(file, bytes) {
      received.set(file, bytes)
      const sum = [...received.values()].reduce((acc, value) => acc + value, 0)
      shown = Math.max(shown, total === 0 ? 0 : (100 * sum) / total)
      return shown
    },
  }
}
