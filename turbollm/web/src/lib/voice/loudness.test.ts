import { describe, expect, it } from 'vitest'
import { loudness } from './loudness'

describe('loudness', () => {
  it('is nothing for silence', () => {
    expect(loudness(0)).toBe(0)
  })

  it('lifts quiet speech, so a soft voice still moves the orb', () => {
    expect(loudness(0.01)).toBeCloseTo(0.18, 5)
    expect(loudness(0.01)).toBeGreaterThan(0.01 * 10)
  })

  it('fills the scale at ordinary speaking level and never goes past it', () => {
    expect(loudness(0.25)).toBeCloseTo(0.9, 5)
    expect(loudness(0.5)).toBe(1)
    expect(loudness(4)).toBe(1)
  })
})
