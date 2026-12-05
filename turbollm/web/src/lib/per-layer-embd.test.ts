import { describe, it, expect } from 'vitest'
import { locksTableIntoRam, MMAP_LOCKING_LOAD_MODES, loadsTableIntoRam, LAZY_AUTO_THRESHOLD_BYTES, MMAP_OFF_LOAD_MODES, turnsMmapOff, wouldReadFromDisk } from './per-layer-embd'

const GIB = 2 ** 30

describe('wouldReadFromDisk', () => {
  it('true for qwen4 table under default', () => {
    expect(wouldReadFromDisk(10.73 * GIB, undefined)).toBe(true)
  })
  it('false for gemma table under default', () => {
    expect(wouldReadFromDisk(2.15 * GIB, undefined)).toBe(false)
  })
  it('true for gemma when lazyMode is on', () => {
    expect(wouldReadFromDisk(2.15 * GIB, 'on')).toBe(true)
  })
  it('false when lazyMode is off, whatever the size', () => {
    expect(wouldReadFromDisk(10.73 * GIB, 'off')).toBe(false)
  })
  it('treats auto and empty like the default and the threshold as exclusive', () => {
    expect(wouldReadFromDisk(LAZY_AUTO_THRESHOLD_BYTES, 'auto')).toBe(false)
    expect(wouldReadFromDisk(LAZY_AUTO_THRESHOLD_BYTES + 1, '')).toBe(true)
  })
})

describe('turnsMmapOff', () => {
  it('true with No-mmap on', () => {
    expect(turnsMmapOff({ noMmap: true }, MMAP_OFF_LOAD_MODES)).toBe(true)
  })
  it('true with a load mode that turns mmap off', () => {
    expect(turnsMmapOff({ loadMode: 'none' }, MMAP_OFF_LOAD_MODES)).toBe(true)
  })
  it('false with mmap load mode and No-mmap off', () => {
    expect(turnsMmapOff({ loadMode: 'mmap' }, MMAP_OFF_LOAD_MODES)).toBe(false)
    expect(turnsMmapOff({}, MMAP_OFF_LOAD_MODES)).toBe(false)
  })
})

describe('loadsTableIntoRam', () => {
  const modes = MMAP_OFF_LOAD_MODES
  it('false under mmap whatever the lazy mode', () => {
    expect(loadsTableIntoRam(10.73 * GIB, { lazyMode: 'off' }, modes)).toBe(false)
    expect(loadsTableIntoRam(2.15 * GIB, { loadMode: 'mmap+mlock', lazyMode: 'off' }, modes)).toBe(false)
  })
  it('false with mmap off when the table is lazily read', () => {
    expect(loadsTableIntoRam(10.73 * GIB, { loadMode: 'none' }, modes)).toBe(false)
    expect(loadsTableIntoRam(2.15 * GIB, { loadMode: 'none', lazyMode: 'on' }, modes)).toBe(false)
  })
  it('true with mmap off when the table is not lazily read', () => {
    expect(loadsTableIntoRam(10.73 * GIB, { loadMode: 'none', lazyMode: 'off' }, modes)).toBe(true)
    expect(loadsTableIntoRam(2.15 * GIB, { noMmap: true }, modes)).toBe(true)
    expect(loadsTableIntoRam(2.15 * GIB, { loadMode: 'dio', lazyMode: 'auto' }, modes)).toBe(true)
  })
})

describe('locksTableIntoRam', () => {
  it('true for mmap+mlock', () => {
    expect(locksTableIntoRam({ loadMode: 'mmap+mlock' }, MMAP_LOCKING_LOAD_MODES)).toBe(true)
  })
  it('false for other or missing load modes', () => {
    expect(locksTableIntoRam({ loadMode: 'none' }, MMAP_LOCKING_LOAD_MODES)).toBe(false)
    expect(locksTableIntoRam({ loadMode: 'mmap' }, MMAP_LOCKING_LOAD_MODES)).toBe(false)
    expect(locksTableIntoRam({}, MMAP_LOCKING_LOAD_MODES)).toBe(false)
  })
  it('never overlaps the mmap-off modes', () => {
    expect(MMAP_LOCKING_LOAD_MODES.filter((m) => MMAP_OFF_LOAD_MODES.includes(m))).toEqual([])
  })
})
