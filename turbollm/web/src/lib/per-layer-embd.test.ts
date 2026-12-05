import { describe, it, expect } from 'vitest'
import { defeatsDiskReading, LAZY_AUTO_THRESHOLD_BYTES, MMAP_OFF_LOAD_MODES, wouldReadFromDisk } from './per-layer-embd'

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

describe('defeatsDiskReading', () => {
  it('true with No-mmap on', () => {
    expect(defeatsDiskReading({ noMmap: true }, MMAP_OFF_LOAD_MODES)).toBe(true)
  })
  it('true with a load mode that turns mmap off', () => {
    expect(defeatsDiskReading({ loadMode: 'none' }, MMAP_OFF_LOAD_MODES)).toBe(true)
  })
  it('false with mmap load mode and No-mmap off', () => {
    expect(defeatsDiskReading({ loadMode: 'mmap' }, MMAP_OFF_LOAD_MODES)).toBe(false)
    expect(defeatsDiskReading({}, MMAP_OFF_LOAD_MODES)).toBe(false)
  })
})
