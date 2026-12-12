import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DUCK_MIN_MS,
  ECHO_MARGIN_DB,
  ECHO_POLICY,
  PAUSE_RELIABLE,
  bargeInAllowed,
  bargeInRule,
  currentEngineFamily,
  engineFamily,
  headphonesNeededToInterrupt,
  type EchoOutcome,
  type EchoProfile,
  type EngineFamily,
} from './echo-policy'

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const EDGE_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 ' +
  'Edg/131.0.0.0'
const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'
const SAFARI_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
const CHROME_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 ' +
  'Mobile/15E148 Safari/604.1'
const FIREFOX_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 ' +
  'Mobile/15E148 Safari/605.1.15'
const ANDROID_WEBVIEW =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 ' +
  'Chrome/131.0.6778.39 Mobile Safari/537.36'
const CHROME_ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile ' +
  'Safari/537.36'

const FAMILIES: readonly EngineFamily[] = ['chromium', 'gecko', 'webkit', 'android-webview']
const PROFILES: readonly EchoProfile[] = ['speakers', 'headphones']

describe('engineFamily', () => {
  it.each([
    ['Chrome on Windows', CHROME_WINDOWS, 'chromium'],
    ['Edge on Windows', EDGE_WINDOWS, 'chromium'],
    ['Chrome on Android (a browser, not the app)', CHROME_ANDROID, 'chromium'],
    ['Firefox on Linux', FIREFOX_LINUX, 'gecko'],
    ['Safari on macOS', SAFARI_MAC, 'webkit'],
    ['Chrome on iOS (WebKit underneath)', CHROME_IOS, 'webkit'],
    ['Firefox on iOS (WebKit underneath)', FIREFOX_IOS, 'webkit'],
    ['an Android WebView without the bridge', ANDROID_WEBVIEW, 'android-webview'],
  ] as const)('reads %s as %s', (_name, userAgent, family) => {
    expect(engineFamily(userAgent, false)).toBe(family)
  })

  it('reads any page with the native bridge as the Android app, whatever its user agent says', () => {
    expect(engineFamily(ANDROID_WEBVIEW, true)).toBe('android-webview')
    expect(engineFamily(CHROME_WINDOWS, true)).toBe('android-webview')
  })
})

describe('ECHO_POLICY (spikes.md section 4, provisional)', () => {
  it('lets the desktop engines duck on headphones and gate on speakers', () => {
    for (const family of ['chromium', 'gecko', 'webkit'] as const) {
      expect(ECHO_POLICY[family]).toEqual({ speakers: 'B', headphones: 'A' })
    }
  })

  it('keeps the Android app half-duplex on both profiles until it is measured on the phone', () => {
    expect(ECHO_POLICY['android-webview']).toEqual({ speakers: 'C', headphones: 'C' })
  })

  it('carries the margin and the minimum speech before a duck', () => {
    expect(ECHO_MARGIN_DB).toBe(9)
    expect(DUCK_MIN_MS).toEqual({ speakers: 250, headphones: 120 })
  })

  it('re-queues on every engine instead of trusting pause', () => {
    for (const family of FAMILIES) expect(PAUSE_RELIABLE[family]).toBe(false)
  })
})

describe('bargeInAllowed', () => {
  const cells = FAMILIES.flatMap((family) => PROFILES.map((profile) => [family, profile] as const))

  it.each(cells)('%s on %s follows the outcome with Silero', (family, profile) => {
    const outcome: EchoOutcome = ECHO_POLICY[family][profile]
    expect(bargeInAllowed(family, profile, { vad: 'silero' })).toBe(outcome !== 'C')
  })

  it.each(cells)('%s on %s is never allowed on the loudness fallback', (family, profile) => {
    expect(bargeInAllowed(family, profile, { vad: 'energy' })).toBe(false)
  })

  it('covers each outcome at least once', () => {
    const outcomes = new Set(cells.map(([family, profile]) => ECHO_POLICY[family][profile]))
    expect(outcomes).toEqual(new Set(['A', 'B', 'C']))
  })
})

describe('currentEngineFamily', () => {
  afterEach(() => {
    delete (globalThis as { TurboLLMNative?: unknown }).TurboLLMNative
    vi.unstubAllGlobals()
  })

  it('reads this page\'s user agent', () => {
    vi.stubGlobal('navigator', { userAgent: FIREFOX_LINUX })
    expect(currentEngineFamily()).toBe('gecko')
  })

  it('reads the Android app from its native bridge', () => {
    vi.stubGlobal('navigator', { userAgent: CHROME_WINDOWS })
    ;(globalThis as { TurboLLMNative?: unknown }).TurboLLMNative = { postMessage: () => {}, addEventListener: () => {} }
    expect(currentEngineFamily()).toBe('android-webview')
  })

  it('does not take a stray global without the message port for the bridge', () => {
    vi.stubGlobal('navigator', { userAgent: CHROME_WINDOWS })
    ;(globalThis as { TurboLLMNative?: unknown }).TurboLLMNative = {}
    expect(currentEngineFamily()).toBe('chromium')
  })
})

describe('bargeInRule', () => {
  it.each(FAMILIES.flatMap((family) => PROFILES.map((profile) => [family, profile] as const)))(
    '%s on %s: the policy outcome with the margin and the speech a duck needs on that profile', (family, profile) => {
      expect(bargeInRule(family, profile)).toEqual({
        profile, outcome: ECHO_POLICY[family][profile], marginDb: ECHO_MARGIN_DB, duckMinMs: DUCK_MIN_MS[profile],
      })
    },
  )
})

describe('headphonesNeededToInterrupt', () => {
  it('is true only where speakers are half-duplex (C) and the user chose speakers', () => {
    expect(headphonesNeededToInterrupt('android-webview', 'speakers')).toBe(true)
    expect(headphonesNeededToInterrupt('android-webview', 'headphones')).toBe(false)
    expect(headphonesNeededToInterrupt('chromium', 'speakers')).toBe(false)
    expect(headphonesNeededToInterrupt('gecko', 'headphones')).toBe(false)
  })
})
