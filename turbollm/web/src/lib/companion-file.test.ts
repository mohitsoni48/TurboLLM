import { describe, expect, it } from 'vitest'
import { isSpeculativeCompanion } from './companion-file'

describe('isSpeculativeCompanion', () => {
  it.each([
    'mtp.gguf',
    'mtp-gemma-4-E2B-it.gguf',
    'gemma-4-mtp-assistant.gguf',
    'gemma-4-E2B-it-MTP-assistant-Q8_0.gguf',
    'draft.gguf',
    'draft-dflash.gguf',
    'draft-Qwen3-0.6B-Q4_K_M.gguf',
    'Qwen3.6-27B-draft-Q8_0.gguf',
    'Qwen3.6-27B-DFlash-Q8_0.gguf',
    'Llama-3.1-8B-EAGLE3-Q4_K_M.gguf',
    'speculative/draft-Q8_0.gguf',
  ])('recognises %s', (name) => {
    expect(isSpeculativeCompanion(name)).toBe(true)
  })

  // A false match takes a real model out of the automatic pick, which is worse than missing a companion.
  it.each([
    'Qwen3.6-35B-A3B-Q4_K_M.gguf',
    'Qwen3.6-35B-A3B-MTP-Q4_K_M.gguf', // the full model with its MTP head built in
    'GLM-4.7-Flash-MTP.gguf',
    'eagle-7b-Q4_K_M.gguf', // RWKV Eagle, a chat model
    'Eagle2.5-8B-Q4_K_M.gguf',
    'Overdraft-8B-Q4_K_M.gguf',
    'Draftsman-12B-Q4_K_M.gguf',
    'mtpilot-7b-Q4_K_M.gguf',
    'draft/Qwen3-8B-Q4_K_M.gguf', // the folder says nothing about the file
  ])('leaves %s alone', (name) => {
    expect(isSpeculativeCompanion(name)).toBe(false)
  })
})
