/**
 * AI-OS — client-side audio normalisation for the voice orb.
 *
 * Why this exists: MediaRecorder's webm/opus output is not reliably decodable
 * by Hermes' local STT. A short or interrupted press yields a blob that is a
 * webm *header* with no (or partial) clusters — well-formed enough to upload,
 * not well-formed enough to decode, producing opaque backend 400s like
 * "Local transcription failed: [Errno 541478725] End of file".
 *
 * So we decode in the browser instead, where a bad capture is detectable, and
 * re-encode to 16 kHz mono PCM WAV — the format Whisper wants anyway. Benefits:
 *   - unambiguous container for the backend (no codec negotiation)
 *   - truncated/empty captures fail HERE, so we can say "hold it longer"
 *     instead of surfacing a decoder errno
 *   - 16 kHz mono is smaller than 48 kHz stereo despite being uncompressed
 */

/** Whisper's native rate — resampling here avoids the backend doing it. */
const TARGET_SAMPLE_RATE = 16_000
/** Shorter than this is a mis-tap, not speech. */
export const MIN_SPEECH_SECONDS = 0.35

export class EmptyRecordingError extends Error {
  constructor(message = 'Nothing was recorded') {
    super(message)
    this.name = 'EmptyRecordingError'
  }
}

type AudioContextCtor = typeof AudioContext

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null
  return (
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioContextCtor })
      .webkitAudioContext ??
    null
  )
}

/** Mix to mono and resample to 16 kHz via an OfflineAudioContext. */
async function toMono16k(buffer: AudioBuffer): Promise<Float32Array> {
  const frames = Math.ceil(
    (buffer.duration * TARGET_SAMPLE_RATE) || 0,
  )
  if (frames <= 0) throw new EmptyRecordingError()

  const offline = new OfflineAudioContext(1, frames, TARGET_SAMPLE_RATE)
  const source = offline.createBufferSource()
  source.buffer = buffer
  source.connect(offline.destination)
  source.start()
  const rendered = await offline.startRendering()
  return rendered.getChannelData(0)
}

/** Standard 44-byte RIFF header + signed 16-bit little-endian samples. */
function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const bytes = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(bytes)

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i))
    }
  }

  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // format: PCM
  view.setUint16(22, 1, true) // channels: mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate (mono, 2 bytes/sample)
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeAscii(36, 'data')
  view.setUint32(40, samples.length * 2, true)

  let offset = 44
  for (let i = 0; i < samples.length; i++) {
    // Clamp before scaling so inter-sample peaks can't wrap around.
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
    offset += 2
  }

  return new Blob([view], { type: 'audio/wav' })
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(blob)
  })
}

export type EncodedSpeech = { dataUrl: string; durationSeconds: number }

/**
 * Decode a MediaRecorder blob and re-encode it as 16 kHz mono WAV.
 * Throws EmptyRecordingError when the capture is undecodable or too short —
 * callers should treat that as "ask the user to try again", not an error state.
 */
export async function encodeRecordingToWav(
  blob: Blob,
): Promise<EncodedSpeech> {
  if (blob.size === 0) throw new EmptyRecordingError()

  const Ctor = getAudioContextCtor()
  if (!Ctor) throw new Error('Web Audio is unavailable in this browser')

  const arrayBuffer = await blob.arrayBuffer()
  const ctx = new Ctor()
  let decoded: AudioBuffer
  try {
    decoded = await ctx.decodeAudioData(arrayBuffer)
  } catch {
    // Truncated/header-only capture — the exact case that produced the
    // backend decoder errors before this function existed.
    throw new EmptyRecordingError('Recording was too short to decode')
  } finally {
    void ctx.close()
  }

  if (decoded.duration < MIN_SPEECH_SECONDS) {
    throw new EmptyRecordingError('Recording was too short')
  }

  const mono = await toMono16k(decoded)
  const wav = encodeWav(mono, TARGET_SAMPLE_RATE)
  return {
    dataUrl: await blobToDataUrl(wav),
    durationSeconds: decoded.duration,
  }
}
