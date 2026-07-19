/**
 * AI-OS — Hermes native audio (STT/TTS) server helpers.
 *
 * Hermes' dashboard (:9119) exposes the same provider chain the CLI voice mode
 * uses — local faster-whisper first, then groq/openai/mistral/xai/elevenlabs as
 * configured in ~/.hermes/config.yaml. We proxy it rather than calling it from
 * the browser because the dashboard is token-gated and that token is an
 * ephemeral server-side secret (see gateway-capabilities#dashboardFetch).
 *
 *   POST /api/audio/transcribe  { data_url, mime_type? } -> { transcript }
 *   POST /api/audio/speak       { text }                 -> { audio data URL }
 */
import { dashboardFetch } from './gateway-capabilities'

/** Cap on the base64 payload we relay, in characters (~8MB of audio). */
export const MAX_AUDIO_DATA_URL_CHARS = 11_000_000
/** Cap on text handed to TTS — long replies get truncated, not rejected. */
export const MAX_TTS_TEXT_CHARS = 1200

export type TranscribeResult = { transcript: string }
export type SpeakResult = { audioDataUrl: string }

async function dashboardAudio(
  path: string,
  payload: unknown,
): Promise<Record<string, unknown>> {
  const res = await dashboardFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Hermes dashboard ${path}: ${res.status} ${text.slice(0, 300)}`)
  }
  return (await res.json()) as Record<string, unknown>
}

/**
 * The dashboard's audio responses aren't schema'd in its OpenAPI doc (both
 * return a bare `{}` schema), so we read the plausible keys defensively rather
 * than pinning to one that may change across Hermes versions.
 */
function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return ''
}

export async function transcribeAudio(
  dataUrl: string,
  mimeType?: string,
): Promise<TranscribeResult> {
  const body = await dashboardAudio('/api/audio/transcribe', {
    data_url: dataUrl,
    ...(mimeType ? { mime_type: mimeType } : {}),
  })
  if (body.success === false) {
    throw new Error(pickString(body, ['error', 'detail']) || 'Transcription failed')
  }
  return { transcript: pickString(body, ['transcript', 'text']) }
}

export async function speakText(text: string): Promise<SpeakResult> {
  const clipped = text.slice(0, MAX_TTS_TEXT_CHARS)
  const body = await dashboardAudio('/api/audio/speak', { text: clipped })
  if (body.success === false) {
    throw new Error(pickString(body, ['error', 'detail']) || 'Speech synthesis failed')
  }
  const audioDataUrl = pickString(body, [
    'audio_data_url',
    'data_url',
    'audio',
    'audio_url',
  ])
  if (!audioDataUrl) throw new Error('Hermes returned no audio')
  return { audioDataUrl }
}
