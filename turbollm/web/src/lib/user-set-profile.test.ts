import { describe, expect, it } from 'vitest'
import { defaultGpu, defaultLitertLm, defaultVllm, type LoadProfile, type UserSetProfile } from './types'
import { userSetPayload, userSetView, withUserGroupValue, withUserSet, withUserValue } from './user-set-profile'

function auto(over: Partial<LoadProfile> = {}): LoadProfile {
  return {
    ctx: 8192, ngl: 99, nCpuMoe: 0, parallel: 1, kvUnified: true, kvTypeK: 'f16', kvTypeV: 'f16',
    flashAttn: 'on', kvOffload: true, threads: 0, threadsBatch: 0, useMmproj: false, mmprojGpu: true,
    imageMaxTokens: 0, cacheReuse: 256, useJinja: true, chatTemplateFile: '', speculative: 'off',
    mtpHeadPath: '', draftModelPath: '',
    sampling: { temp: 0.8, topP: 0.95, topK: 40, minP: 0.05, repeatPenalty: 1, presencePenalty: 0, frequencyPenalty: 0, stop: [] },
    contextOverflow: 'shift', nKeep: 0, ropeScalingType: 'none', ropeFreqBase: 0, ropeFreqScale: 0,
    gpu: defaultGpu(), vllm: defaultVllm(), litertLm: defaultLitertLm(), extraArgs: [],
    ...over,
  }
}

describe('user-set-profile', () => {
  it('reads a profile an earlier build stored whole as the fields that differ from the automatic profile, and its offload numbers', () => {
    const whole = { ...auto(), ctx: 4096, sampling: { ...auto().sampling, topK: 20 }, litertLm: { backend: 'gpu' as const } }
    expect(userSetView(whole, auto())).toEqual({ ctx: 4096, ngl: 99, nCpuMoe: 0, sampling: { topK: 20 }, litertLm: { backend: 'gpu' } })
  })

  it('reads a marked profile as the user\'s in every field', () => {
    expect(userSetView({ ctx: 8192, sampling: { temp: 0.8 }, userSetOnly: true }, auto())).toEqual({ ctx: 8192, sampling: { temp: 0.8 } })
  })

  it('records a top-level and a grouped choice without touching the rest', () => {
    const u = withUserGroupValue(withUserValue({ ctx: 6000 }, 'flashAttn', 'off'), 'sampling', 'temp', 0.5)
    expect(u).toEqual({ ctx: 6000, flashAttn: 'off', sampling: { temp: 0.5 } })
  })

  it('shows the user\'s choices over the automatic profile, the groups key by key', () => {
    const p = withUserSet(auto(), { sampling: { temp: 0.3 }, ctx: 2048 })
    expect(p.ctx).toBe(2048)
    expect(p.sampling).toEqual({ ...auto().sampling, temp: 0.3 })
    expect(p.ngl).toBe(99)
  })

  it('marks what it sends', () => {
    expect(userSetPayload({ ctx: 6000 })).toEqual({ ctx: 6000, userSetOnly: true })
    expect(userSetPayload({})).toEqual({ userSetOnly: true })
  })

  // Offload (plan task 9): the daemon's userSetProfile rule. An earlier build's whole draft keeps a stored Auto-fit
  // flag even when it equals the automatic one, and no view ever carries an inferred fit key.
  describe('offload against an automatic profile that asks for llama.cpp\'s fit', () => {
    const fitAuto = () => auto({ nglFit: true, nCpuMoeFit: true, nCpuMoe: 6 })
    const fitKeysOf = (u: UserSetProfile) => ({ nglFit: u.nglFit, nCpuMoeFit: u.nCpuMoeFit })

    it('(a) an old whole draft keeps its offload numbers, equal to the automatic ones or not, and gets no fit keys', () => {
      const sameAsAuto = userSetView({ ...auto(), ngl: 99, nCpuMoe: 6 }, fitAuto())
      expect(fitKeysOf(sameAsAuto)).toEqual({ nglFit: undefined, nCpuMoeFit: undefined })
      expect(sameAsAuto).toMatchObject({ ngl: 99, nCpuMoe: 6 })
      const moved = userSetView({ ...auto(), ngl: 99, nCpuMoe: 9 }, fitAuto())
      expect(moved.nCpuMoe).toBe(9)
      expect(fitKeysOf(moved)).toEqual({ nglFit: undefined, nCpuMoeFit: undefined })
    })

    // The daemon's re-save rows (src/models/profile.user-set.test.ts): the stored numbers are what keeps the load pinned.
    it.each([
      ['dense', 0, { ctx: 16384, ngl: 99, nCpuMoe: 0 }],
      ['MoE with nCpuMoe equal to the automatic one', 6, { ctx: 16384, ngl: 99, nCpuMoe: 6 }],
      ['MoE with nCpuMoe moved off the automatic one', 6, { ctx: 16384, ngl: 99, nCpuMoe: 9 }],
    ])('an old whole draft is sent back with its stored numbers and no fit keys: %s', (_name, automaticNCpuMoe, stored) => {
      const automatic = { ...fitAuto(), nCpuMoe: automaticNCpuMoe }
      expect(userSetPayload(userSetView({ ...auto(), ...stored }, automatic))).toEqual({ ...stored, userSetOnly: true })
    })

    it('(a′) an old whole draft keeps a stored Auto-fit off', () => {
      expect(userSetView({ ...auto(), nCpuMoeFit: false }, fitAuto()).nCpuMoeFit).toBe(false)
    })

    it('(a″) an old whole draft keeps a stored Auto-fit on, even when it equals the automatic profile', () => {
      expect(userSetView({ ...auto(), nCpuMoeFit: true }, fitAuto()).nCpuMoeFit).toBe(true)
      expect(userSetView({ ...auto(), nglFit: true }, fitAuto()).nglFit).toBe(true)
    })

    it('(b) a marked profile without offload is returned as stored', () => {
      expect(userSetView({ ctx: 4096, userSetOnly: true }, fitAuto())).toEqual({ ctx: 4096 })
    })

    it('(b′) and (c) a marked profile with offload numbers gets no inferred fit keys', () => {
      expect(userSetView({ nCpuMoe: 3, userSetOnly: true }, fitAuto())).toEqual({ nCpuMoe: 3 })
      expect(userSetView({ ngl: 99, nCpuMoe: 2, userSetOnly: true }, fitAuto())).toEqual({ ngl: 99, nCpuMoe: 2 })
    })
  })
})
