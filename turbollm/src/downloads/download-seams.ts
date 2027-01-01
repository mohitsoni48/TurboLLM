// What the download manager reaches outside itself through (DLSF-C-103): its HTTP source, the free space of a folder,
// its clock and timers, and the daemon log. The daemon passes nothing and gets the system's; a test passes its own,
// so outcomes do not depend on the machine's disk, on real time or on other tests in the same process.
import { existsSync, statfsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { DownloadGet } from './http-get'

export interface DownloadClock {
  now(): number
  setTimeout(fire: () => void, ms: number): unknown
  clearTimeout(timer: unknown): void
}

/** The free bytes of the volume holding a folder, or null when they cannot be read. Never logs: the disk rule does. */
export type FreeSpace = (dir: string) => number | null

/** Writes one line to the daemon log. */
export type Warn = (line: string) => void

export interface DownloadSeams {
  get: DownloadGet
  freeSpace: FreeSpace
  clock: DownloadClock
  warn: Warn
}

export const systemClock: DownloadClock = {
  now: () => Date.now(),
  setTimeout: (fire, ms) => setTimeout(fire, ms).unref(),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
}

/** The daemon's own seams around `get`. */
export function systemSeams(get: DownloadGet): DownloadSeams {
  return { get, freeSpace: freeBytesAt, clock: systemClock, warn: (line) => console.warn(line) }
}

/** The free bytes of the volume holding `dir` (its nearest existing folder), or null when they cannot be read. */
export function freeBytesAt(dir: string): number | null {
  let probe = resolve(dir)
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe)
  try {
    const st = statfsSync(probe)
    return st.bavail * st.bsize
  } catch (error) {
    if (error instanceof Error) return null
    throw error
  }
}
