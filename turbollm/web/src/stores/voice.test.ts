import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The store reads localStorage once, when its module is evaluated: each case seeds storage, then loads a fresh copy.
async function loadStore() {
  vi.resetModules()
  return (await import('./voice')).useVoiceStore
}

beforeEach(() => localStorage.clear())
afterEach(() => {
  const key = Symbol.for('tllm.voice.storageListener')
  const host = window as Window & { [key]?: (event: StorageEvent) => void }
  if (host[key]) window.removeEventListener('storage', host[key]!)
  delete host[key]
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('useVoiceStore defaults', () => {
  it('starts with the defaults when nothing is stored', async () => {
    const s = (await loadStore()).getState()
    expect(s.audioMode).toBe('ask')
    expect(s.autoSend).toBe(false)
    expect(s.autoStop).toBe(true)
    expect(s.readAloud).toBe('off')
    expect(s.ttsVoice).toBe('')
    expect(s.ttsRate).toBe(1)
    expect(s.onlineVoices).toBe(false)
  })

  it('reads what an earlier visit saved', async () => {
    localStorage.setItem('tllm.voice.audioMode', 'text')
    localStorage.setItem('tllm.voice.autoSend', 'true')
    localStorage.setItem('tllm.voice.autoStop', 'false')
    localStorage.setItem('tllm.voice.readAloud', 'always')
    localStorage.setItem('tllm.voice.ttsVoice', 'Samantha')
    localStorage.setItem('tllm.voice.ttsRate', '1.5')
    const s = (await loadStore()).getState()
    expect(s).toMatchObject({ audioMode: 'text', autoSend: true, autoStop: false, readAloud: 'always', ttsVoice: 'Samantha', ttsRate: 1.5 })
  })

  it('reads "audio" and "voice" as the other choices of the two modes', async () => {
    localStorage.setItem('tllm.voice.audioMode', 'audio')
    localStorage.setItem('tllm.voice.readAloud', 'voice')
    const s = (await loadStore()).getState()
    expect(s.audioMode).toBe('audio')
    expect(s.readAloud).toBe('voice')
  })

  it('falls back to the defaults for stored garbage', async () => {
    localStorage.setItem('tllm.voice.audioMode', 'banana')
    localStorage.setItem('tllm.voice.autoSend', 'yes')
    localStorage.setItem('tllm.voice.autoStop', 'nope')
    localStorage.setItem('tllm.voice.readAloud', '{}')
    localStorage.setItem('tllm.voice.ttsRate', 'fast')
    const s = (await loadStore()).getState()
    expect(s).toMatchObject({ audioMode: 'ask', autoSend: false, autoStop: true, readAloud: 'off', ttsRate: 1 })
  })

  it.each(['0.1', '3', '-1', 'Infinity', 'NaN'])('falls back to a rate of 1 for a stored rate of %s', async (stored) => {
    localStorage.setItem('tllm.voice.ttsRate', stored)
    expect((await loadStore()).getState().ttsRate).toBe(1)
  })

  it('uses the defaults when localStorage cannot be read', async () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => {} })
    const s = (await loadStore()).getState()
    expect(s).toMatchObject({ audioMode: 'ask', autoSend: false, autoStop: true, readAloud: 'off', ttsVoice: '', ttsRate: 1 })
  })
})

describe('useVoiceStore setters', () => {
  it('each updates the state and saves under its own tllm.voice key', async () => {
    const store = await loadStore()
    const s = store.getState()
    s.setAudioMode('audio')
    s.setAutoSend(true)
    s.setAutoStop(false)
    s.setReadAloud('voice')
    s.setTtsVoice('Daniel')
    s.setTtsRate(1.25)
    expect(store.getState()).toMatchObject({ audioMode: 'audio', autoSend: true, autoStop: false, readAloud: 'voice', ttsVoice: 'Daniel', ttsRate: 1.25 })
    expect(localStorage.getItem('tllm.voice.audioMode')).toBe('audio')
    expect(localStorage.getItem('tllm.voice.autoSend')).toBe('true')
    expect(localStorage.getItem('tllm.voice.autoStop')).toBe('false')
    expect(localStorage.getItem('tllm.voice.readAloud')).toBe('voice')
    expect(localStorage.getItem('tllm.voice.ttsVoice')).toBe('Daniel')
    expect(localStorage.getItem('tllm.voice.ttsRate')).toBe('1.25')
  })

  it('what a setter saved is what the next visit starts with', async () => {
    const first = await loadStore()
    first.getState().setAutoStop(false)
    first.getState().setAudioMode('text')
    first.getState().setTtsRate(0.75)
    const second = (await loadStore()).getState()
    expect(second).toMatchObject({ autoStop: false, audioMode: 'text', ttsRate: 0.75 })
  })

  it('clamps the rate to 0.5 to 2, in the state and in what is saved', async () => {
    const store = await loadStore()
    store.getState().setTtsRate(5)
    expect(store.getState().ttsRate).toBe(2)
    expect(localStorage.getItem('tllm.voice.ttsRate')).toBe('2')
    store.getState().setTtsRate(0.1)
    expect(store.getState().ttsRate).toBe(0.5)
    expect(localStorage.getItem('tllm.voice.ttsRate')).toBe('0.5')
  })

  it('still updates the state when saving throws (storage blocked)', async () => {
    const store = await loadStore()
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new DOMException('quota', 'QuotaExceededError') } })
    expect(() => store.getState().setAudioMode('text')).not.toThrow()
    expect(() => store.getState().setTtsRate(1.5)).not.toThrow()
    expect(store.getState().audioMode).toBe('text')
    expect(store.getState().ttsRate).toBe(1.5)
  })
})

describe('useVoiceStore onlineVoices', () => {
  it('is off unless saved as true', async () => {
    expect((await loadStore()).getState().onlineVoices).toBe(false)
    localStorage.setItem('tllm.voice.onlineVoices', 'yes')
    expect((await loadStore()).getState().onlineVoices).toBe(false)
  })

  it('reads what an earlier visit saved', async () => {
    localStorage.setItem('tllm.voice.onlineVoices', 'true')
    expect((await loadStore()).getState().onlineVoices).toBe(true)
  })

  it('is saved under tllm.voice.onlineVoices', async () => {
    const store = await loadStore()
    store.getState().setOnlineVoices(true)
    expect(store.getState().onlineVoices).toBe(true)
    expect(localStorage.getItem('tllm.voice.onlineVoices')).toBe('true')
    store.getState().setOnlineVoices(false)
    expect(localStorage.getItem('tllm.voice.onlineVoices')).toBe('false')
    expect((await loadStore()).getState().onlineVoices).toBe(false)
  })
})

describe('useVoiceStore conversation opt-in across tabs', () => {
  it('follows another tab turning it off or on', async () => {
    localStorage.setItem('tllm.voice.conversation', 'true')
    const store = await loadStore()
    expect(store.getState().conversation).toBe(true)
    localStorage.setItem('tllm.voice.conversation', 'false')
    window.dispatchEvent(new StorageEvent('storage', { key: 'tllm.voice.conversation', newValue: 'false' }))
    expect(store.getState().conversation).toBe(false)
    localStorage.setItem('tllm.voice.conversation', 'true')
    window.dispatchEvent(new StorageEvent('storage', { key: 'tllm.voice.conversation', newValue: 'true' }))
    expect(store.getState().conversation).toBe(true)
  })

  it('reads off when the other tab cleared all of storage, and ignores other keys', async () => {
    localStorage.setItem('tllm.voice.conversation', 'true')
    const store = await loadStore()
    window.dispatchEvent(new StorageEvent('storage', { key: 'tllm.voice.ttsRate', newValue: '1.5' }))
    expect(store.getState().conversation).toBe(true)
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(store.getState().conversation).toBe(false)
  })
})

describe('voice storage listener lifetime', () => {
  it('replaces the old module listener instead of stacking handlers', async () => {
    const first = await loadStore()
    const oldUpdate = vi.fn()
    const unsubscribe = first.subscribe(oldUpdate)
    const second = await loadStore()
    const currentUpdate = vi.fn()
    const unsubscribeCurrent = second.subscribe(currentUpdate)
    try {
      localStorage.setItem('tllm.voice.conversation', 'true')
      window.dispatchEvent(new StorageEvent('storage', { key: 'tllm.voice.conversation' }))
      expect(second.getState().conversation).toBe(true)
      expect(currentUpdate).toHaveBeenCalledOnce()
      expect(oldUpdate).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
      unsubscribeCurrent()
    }
  })

  it('still handles storage clearing after a reload', async () => {
    await loadStore()
    localStorage.setItem('tllm.voice.conversation', 'true')
    const store = await loadStore()
    expect(store.getState().conversation).toBe(true)
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(store.getState().conversation).toBe(false)
  })
})

describe('useVoiceStore turnPatienceMs', () => {
  it('waits 3000 ms by default', async () => {
    expect((await loadStore()).getState().turnPatienceMs).toBe(3000)
  })

  it('reads a saved value inside 1000..6000', async () => {
    localStorage.setItem('tllm.voice.turnPatienceMs', '4500')
    expect((await loadStore()).getState().turnPatienceMs).toBe(4500)
  })

  it.each(['999', '6001', 'soon', ''])('falls back to 3000 for a stored %j', async (stored) => {
    localStorage.setItem('tllm.voice.turnPatienceMs', stored)
    expect((await loadStore()).getState().turnPatienceMs).toBe(3000)
  })

  it('clamps what is set to 1000..6000, in the state and in what is saved', async () => {
    const store = await loadStore()
    store.getState().setTurnPatienceMs(9000)
    expect(store.getState().turnPatienceMs).toBe(6000)
    expect(localStorage.getItem('tllm.voice.turnPatienceMs')).toBe('6000')
    store.getState().setTurnPatienceMs(200)
    expect(store.getState().turnPatienceMs).toBe(1000)
  })

  it('what was set is what the next visit starts with', async () => {
    ;(await loadStore()).getState().setTurnPatienceMs(5000)
    expect((await loadStore()).getState().turnPatienceMs).toBe(5000)
  })
})

describe('useVoiceStore overlayCollapsed', () => {
  it('shows the overlay expanded by default', async () => {
    expect((await loadStore()).getState().overlayCollapsed).toBe(false)
  })

  it('keeps the collapse for the next visit, and the expand too', async () => {
    ;(await loadStore()).getState().setOverlayCollapsed(true)
    expect(localStorage.getItem('tllm.voice.overlayCollapsed')).toBe('true')
    const next = await loadStore()
    expect(next.getState().overlayCollapsed).toBe(true)
    next.getState().setOverlayCollapsed(false)
    expect((await loadStore()).getState().overlayCollapsed).toBe(false)
  })

  it('is expanded when storage cannot be read, and still collapses for this visit', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
      clear: () => {},
    })
    const store = await loadStore()
    expect(store.getState().overlayCollapsed).toBe(false)
    store.getState().setOverlayCollapsed(true)
    expect(store.getState().overlayCollapsed).toBe(true)
  })
})

describe('useVoiceStore barge-in settings', () => {
  it('lets the user interrupt by speaking, tuned for speakers, by default', async () => {
    const s = (await loadStore()).getState()
    expect(s.bargeIn).toBe(true)
    expect(s.echoProfile).toBe('speakers')
  })

  it('reads what an earlier visit saved', async () => {
    localStorage.setItem('tllm.voice.bargeIn', 'false')
    localStorage.setItem('tllm.voice.echoProfile', 'headphones')
    expect((await loadStore()).getState()).toMatchObject({ bargeIn: false, echoProfile: 'headphones' })
  })

  it('falls back to the defaults for stored garbage', async () => {
    localStorage.setItem('tllm.voice.bargeIn', 'nope')
    localStorage.setItem('tllm.voice.echoProfile', 'earbuds')
    expect((await loadStore()).getState()).toMatchObject({ bargeIn: true, echoProfile: 'speakers' })
  })

  it('each setter updates the state and saves under its own key', async () => {
    const store = await loadStore()
    store.getState().setBargeIn(false)
    store.getState().setEchoProfile('headphones')
    expect(store.getState()).toMatchObject({ bargeIn: false, echoProfile: 'headphones' })
    expect(localStorage.getItem('tllm.voice.bargeIn')).toBe('false')
    expect(localStorage.getItem('tllm.voice.echoProfile')).toBe('headphones')
    expect((await loadStore()).getState()).toMatchObject({ bargeIn: false, echoProfile: 'headphones' })
  })

  it('follows another tab changing either setting', async () => {
    const store = await loadStore()
    localStorage.setItem('tllm.voice.bargeIn', 'false')
    window.dispatchEvent(new StorageEvent('storage', { key: 'tllm.voice.bargeIn', newValue: 'false' }))
    expect(store.getState().bargeIn).toBe(false)
    localStorage.setItem('tllm.voice.echoProfile', 'headphones')
    window.dispatchEvent(new StorageEvent('storage', { key: 'tllm.voice.echoProfile', newValue: 'headphones' }))
    expect(store.getState().echoProfile).toBe('headphones')
  })

  it('returns both to their defaults when another tab cleared all of storage', async () => {
    localStorage.setItem('tllm.voice.bargeIn', 'false')
    localStorage.setItem('tllm.voice.echoProfile', 'headphones')
    const store = await loadStore()
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(store.getState()).toMatchObject({ bargeIn: true, echoProfile: 'speakers' })
  })

  it('leaves both alone when another tab changes an unrelated key', async () => {
    localStorage.setItem('tllm.voice.bargeIn', 'false')
    const store = await loadStore()
    localStorage.setItem('tllm.voice.bargeIn', 'true')
    window.dispatchEvent(new StorageEvent('storage', { key: 'tllm.voice.ttsRate', newValue: '1.5' }))
    expect(store.getState().bargeIn).toBe(false)
  })
})
