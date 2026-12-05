// Whether a model's per-layer embedding table ends up in RAM. Measured on the real engine: under
// mmap the table is file-backed whatever --lazy-mode says; with mmap off it is loaded into RAM
// unless lazily read. Drives the two warnings in the model dialog.

/** llama.cpp's `--lazy-mode auto` reads the table from disk once it is bigger than this. */
export const LAZY_AUTO_THRESHOLD_BYTES = 4 * 2 ** 30

/** `--load-mode` values that turn mmap off, so the table is read into RAM instead of mapped. */
export const MMAP_OFF_LOAD_MODES: readonly string[] = ['none', 'mlock', 'dio']

/** `--load-mode` values that keep mmap on but lock the mapped pages into physical RAM. */
export const MMAP_LOCKING_LOAD_MODES: readonly string[] = ['mmap+mlock']

/** True when the engine will read the table from disk for these settings. */
export function wouldReadFromDisk(tableBytes: number, lazyMode: string | undefined): boolean {
  if (lazyMode === 'on') return true
  if (lazyMode === 'off') return false
  return tableBytes > LAZY_AUTO_THRESHOLD_BYTES
}

/** True when the profile turns mmap off (No-mmap, or a load mode that does). */
export function turnsMmapOff(
  p: { noMmap?: boolean; loadMode?: string },
  mmapOffModes: readonly string[],
): boolean {
  return p.noMmap === true || (p.loadMode !== undefined && mmapOffModes.includes(p.loadMode))
}

/** True when the table is loaded into RAM: mmap is off and the engine does not read it lazily. */
export function loadsTableIntoRam(
  tableBytes: number,
  p: { noMmap?: boolean; loadMode?: string; lazyMode?: string },
  mmapOffModes: readonly string[],
): boolean {
  return turnsMmapOff(p, mmapOffModes) && !wouldReadFromDisk(tableBytes, p.lazyMode)
}

/** True when the load mode locks the table into RAM; independent of lazy mode, which mlock overrides. */
export function locksTableIntoRam(
  p: { loadMode?: string },
  lockingModes: readonly string[],
): boolean {
  return p.loadMode !== undefined && lockingModes.includes(p.loadMode)
}
