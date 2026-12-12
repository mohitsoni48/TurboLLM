// Speech-to-text on the daemon (src/api/voice-routes.ts, src/voice): the clip a recording becomes goes up, its text
// comes back; plus the setup calls Settings → Voice makes.
//
// `request()` in api.ts is module-private, so this follows the sibling API modules (jev-api.ts, link-api.ts) and
// keeps its own copy against the shared ApiError/authHeaders.
import type { SttPurpose, TranscribeResult, VoiceStatus } from '@contract/voice'
import { ApiError, authHeaders } from '../api'

export type { SttModel, SttPurpose, SttStatus, TranscribeResult, VoiceStatus } from '@contract/voice'

export type WhisperBuild = 'cpu' | 'gpu'

export function getVoiceStatus(): Promise<VoiceStatus> {
  return request<VoiceStatus>('/api/v1/voice')
}

/** Ask the daemon to start whisper now, so its model is loaded by the time the recording ends. Never fails the
 *  caller: a start that cannot happen is reported by the transcription that follows. `purpose` picks the model the
 *  start loads (dictation when absent). */
export function warmVoice(opts?: { purpose?: SttPurpose; conversationId?: string }): void {
  void request('/api/v1/voice/warm', { method: 'POST', ...jsonBody(opts) }).catch(() => {})
}

/** The text of a recorded clip. `language` overrides the saved one for this clip; `purpose` picks the model
 *  (dictation when absent). */
export function transcribeClip(
  clip: Blob,
  opts: { language?: string; signal?: AbortSignal; purpose?: SttPurpose } = {},
): Promise<TranscribeResult> {
  const form = new FormData()
  form.append('file', clip, 'voice-message.wav')
  if (opts.language) form.append('language', opts.language)
  if (opts.purpose) form.append('purpose', opts.purpose)
  return request<TranscribeResult>('/api/v1/voice/transcribe', { method: 'POST', body: form, signal: opts.signal })
}

/** Install a whisper build: the CPU one when `build` is absent. */
export function installWhisperServer(build?: WhisperBuild): Promise<VoiceStatus> {
  return request<VoiceStatus>('/api/v1/voice/server/install', { method: 'POST', ...jsonBody(build && { build }) })
}

export function cancelWhisperServerInstall(): Promise<VoiceStatus> {
  return request<VoiceStatus>('/api/v1/voice/server/install/cancel', { method: 'POST' })
}

/** Remove a whisper build: the CPU one when `build` is absent. */
export function removeWhisperServer(build?: WhisperBuild): Promise<VoiceStatus> {
  const query = build === 'gpu' ? '?build=gpu' : ''
  return request<VoiceStatus>(`/api/v1/voice/server${query}`, { method: 'DELETE' })
}

export function downloadWhisperModel(id: string): Promise<VoiceStatus> {
  return request<VoiceStatus>(`/api/v1/voice/models/${encodeURIComponent(id)}/download`, { method: 'POST' })
}

export function cancelWhisperModelDownload(id: string): Promise<VoiceStatus> {
  return request<VoiceStatus>(`/api/v1/voice/models/${encodeURIComponent(id)}/cancel`, { method: 'POST' })
}

export function deleteWhisperModel(id: string): Promise<VoiceStatus> {
  return request<VoiceStatus>(`/api/v1/voice/models/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // No Content-Type: for a FormData body the browser writes it, boundary included.
  const res = await fetch(path, { ...init, headers: { Accept: 'application/json', ...init?.headers, ...authHeaders() } })
  const text = await res.text()
  const data = text ? safeJson(text) : undefined
  if (!res.ok) {
    const env = data as { error?: { code?: string; message?: string } } | undefined
    throw new ApiError(env?.error?.code ?? 'http_error', env?.error?.message ?? `Request failed with status ${res.status}.`, res.status)
  }
  return data as T
}

/** A JSON body and its Content-Type, or nothing at all when there is nothing to send. */
function jsonBody(payload: object | undefined): Pick<RequestInit, 'body' | 'headers'> {
  if (!payload) return {}
  return { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
