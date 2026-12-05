// Whether a model's per-layer embedding table would be read from disk on demand, and which
// settings stop that from happening. Drives the two warnings in the model dialog.

/** llama.cpp's `--lazy-mode auto` reads the table from disk once it is bigger than this. */
export const LAZY_AUTO_THRESHOLD_BYTES = 4 * 2 ** 30

/** `--load-mode` values that turn mmap off, so the table is read into RAM instead of mapped. */
export const MMAP_OFF_LOAD_MODES: readonly string[] = ['none', 'mlock', 'dio']

/** True when the engine will read the table from disk for these settings. */
export function wouldReadFromDisk(tableBytes: number, lazyMode: string | undefined): boolean {
  if (lazyMode === 'on') return true
  if (lazyMode === 'off') return false
  return tableBytes > LAZY_AUTO_THRESHOLD_BYTES
}

/** True when the profile turns mmap off, which pulls the whole table into RAM. */
export function defeatsDiskReading(
  p: { noMmap?: boolean; loadMode?: string },
  mmapOffModes: readonly string[],
): boolean {
  return p.noMmap === true || (p.loadMode !== undefined && mmapOffModes.includes(p.loadMode))
}
