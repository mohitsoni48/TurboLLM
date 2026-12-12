// Whether the user may interrupt a reply by speaking, per browser engine and output (ADR-464, arch 1.5). The reply
// is read by the OS speech engine, outside the browser's audio renderer, so the echo canceller may not hear it:
//   A: the echo is cancelled; duck on speech.
//   B: the echo leaks but the user is louder; duck only on speech well above the echo floor.
//   C: neither; no voice duck while a reply plays (tap and Stop still interrupt).
//
// Values: spikes.md section 4, PROVISIONAL (founder ruling "Build now, test live", 2026-12-12): no E1/E2 recording
// was made; the P3b-L live check on the founder's setup tunes them. The Android app stays C until P6-L measures it on
// the phone (plan PG-6).
//
// PURE except currentEngineFamily, which reads this page's user agent and the Android app's bridge.
import type { BargeInProfile } from './vad/protocol'

export type EngineFamily = 'chromium' | 'gecko' | 'webkit' | 'android-webview'
export type EchoProfile = 'speakers' | 'headphones'
export type EchoOutcome = 'A' | 'B' | 'C'

export const ECHO_POLICY: Readonly<Record<EngineFamily, Readonly<Record<EchoProfile, EchoOutcome>>>> = {
  chromium: { speakers: 'B', headphones: 'A' },
  gecko: { speakers: 'B', headphones: 'A' },
  webkit: { speakers: 'B', headphones: 'A' },
  'android-webview': { speakers: 'C', headphones: 'C' },
}

/** How far above the echo floor (rolling median frame RMS while a reading plays) speech must be to duck, outcome B. */
export const ECHO_MARGIN_DB = 9

/** The speech a duck needs, per profile: longer on speakers, where a burst of echo is likelier. */
export const DUCK_MIN_MS: Readonly<Record<EchoProfile, number>> = { speakers: 250, headphones: 120 }

/** speechSynthesis.pause() is unreliable across Chromium voices, so every engine re-queues the interrupted sentence. */
export const PAUSE_RELIABLE: Readonly<Record<EngineFamily, boolean>> = {
  chromium: false,
  gecko: false,
  webkit: false,
  'android-webview': false,
}

/** The engine this page runs on. The bridge is the message port the Android app injects (lib/voice/tts.ts). */
export function currentEngineFamily(): EngineFamily {
  const bridge = (globalThis as { TurboLLMNative?: { postMessage?: unknown } }).TurboLLMNative
  return engineFamily(globalThis.navigator?.userAgent ?? '', typeof bridge?.postMessage === 'function')
}

/** The engine the page runs on. iOS forces WebKit on every browser; the Android app is known by its native bridge, or
 *  by the WebView marker when the bridge is absent. */
export function engineFamily(userAgent: string, hasNativeBridge: boolean): EngineFamily {
  if (hasNativeBridge || isAndroidWebView(userAgent)) return 'android-webview'
  if (/iPhone|iPad|iPod/.test(userAgent)) return 'webkit'
  if (/Firefox\//.test(userAgent)) return 'gecko'
  if (/Chrome\/|Chromium\/|Edg\//.test(userAgent)) return 'chromium'
  if (/AppleWebKit\//.test(userAgent)) return 'webkit'
  return 'chromium'
}

/** Voice barge-in needs a family that is not half-duplex on this profile, and the Silero detector: the loudness
 *  fallback cannot tell the user from the reply's echo. */
export function bargeInAllowed(
  family: EngineFamily,
  profile: EchoProfile,
  health: { vad: 'silero' | 'energy' },
): boolean {
  return ECHO_POLICY[family][profile] !== 'C' && health.vad === 'silero'
}

/** What the speech worker needs to tell the user's speech from the reply's echo, on this family and profile. */
export function bargeInRule(family: EngineFamily, profile: EchoProfile): BargeInProfile {
  return { profile, outcome: ECHO_POLICY[family][profile], marginDb: ECHO_MARGIN_DB, duckMinMs: DUCK_MIN_MS[profile] }
}

/** Speaking cannot interrupt a reply on this family's speakers, and the user chose speakers: headphones would help. */
export function headphonesNeededToInterrupt(family: EngineFamily, profile: EchoProfile): boolean {
  return profile === 'speakers' && ECHO_POLICY[family].speakers === 'C'
}

function isAndroidWebView(userAgent: string): boolean {
  return /Android/.test(userAgent) && /; wv\)/.test(userAgent)
}
