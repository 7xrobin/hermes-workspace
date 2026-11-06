/**
 * AI-OS Voice Agent — TTS voice setup.
 *
 * Hermes synthesizes speech from one global TTS config (~/.hermes/config.yaml);
 * the dashboard speak endpoint takes no per-request voice. So this edits that
 * global config via PATCH /api/hermes-config (the same lever Settings uses) and
 * offers a Test button that round-trips a sample line through /api/audio/speak.
 */
import { useEffect, useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Cancel01Icon,
  PlayIcon,
  Loading03Icon,
  CheckmarkCircle02Icon,
} from '@hugeicons/core-free-icons'
import { cn } from '@/lib/utils'

type TtsConfig = Record<string, unknown>

// Curated Microsoft Edge neural voices (the default provider — free, no key).
const EDGE_VOICES: Array<{ id: string; label: string }> = [
  { id: 'en-US-AriaNeural', label: 'Aria — US, warm' },
  { id: 'en-US-JennyNeural', label: 'Jenny — US, friendly' },
  { id: 'en-US-GuyNeural', label: 'Guy — US, male' },
  { id: 'en-US-ChristopherNeural', label: 'Christopher — US, deep' },
  { id: 'en-US-MichelleNeural', label: 'Michelle — US, calm' },
  { id: 'en-GB-SoniaNeural', label: 'Sonia — UK, female' },
  { id: 'en-GB-RyanNeural', label: 'Ryan — UK, male' },
  { id: 'en-AU-NatashaNeural', label: 'Natasha — AU, female' },
  { id: 'en-AU-WilliamNeural', label: 'William — AU, male' },
  { id: 'en-CA-ClaraNeural', label: 'Clara — CA, female' },
]

const OPENAI_VOICES = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer']

const SELECT_CLASS =
  'h-8 w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input)] px-2 text-sm text-[var(--theme-text)] outline-none focus:border-[var(--theme-accent)]'

export function VoiceSetup({ onClose }: { onClose: () => void }) {
  const [tts, setTts] = useState<TtsConfig>({})
  const [loaded, setLoaded] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>(
    'idle',
  )
  const [testing, setTesting] = useState(false)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  useEffect(() => {
    fetch('/api/hermes-config')
      .then((r) => r.json())
      .then((d: { config?: { tts?: TtsConfig } }) => {
        setTts(d.config?.tts || {})
      })
      .catch(() => {})
      .finally(() => setLoaded(true))
  }, [])

  const provider = String(tts.provider || 'edge')
  const edgeVoice = String(
    (tts.edge as Record<string, unknown>)?.voice || 'en-US-AriaNeural',
  )
  const openaiVoice = String(
    (tts.openai as Record<string, unknown>)?.voice || 'nova',
  )
  const elevenVoiceId = String(
    (tts.elevenlabs as Record<string, unknown>)?.voice_id || '',
  )

  const patch = async (key: string, value: unknown) => {
    setSaveState('saving')
    // Optimistic local update so dependent selects stay in sync.
    setTts((prev) => ({ ...prev, [key]: value }))
    try {
      const res = await fetch('/api/hermes-config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: { tts: { [key]: value } } }),
      })
      if (!res.ok) throw new Error(String(res.status))
      setSaveState('saved')
      setTimeout(() => setSaveState('idle'), 1800)
    } catch {
      setSaveState('error')
    }
  }

  const test = async () => {
    setTesting(true)
    try {
      if (audioRef.current) {
        audioRef.current.pause()
        audioRef.current = null
      }
      const res = await fetch('/api/audio/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'Systems online. This is how I sound.',
        }),
      })
      const body = (await res.json()) as { ok?: boolean; audioDataUrl?: string }
      if (body.ok && body.audioDataUrl) {
        const el = new Audio(body.audioDataUrl)
        audioRef.current = el
        el.onended = () => setTesting(false)
        el.onerror = () => setTesting(false)
        await el.play()
      } else {
        setTesting(false)
      }
    } catch {
      setTesting(false)
    }
  }

  return (
    <div className="w-[280px] rounded-xl border border-[var(--theme-accent-border)] bg-[var(--theme-panel)] p-3 shadow-[var(--theme-shadow-2)]">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--theme-accent)]">
          Voice Setup
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close voice setup"
          className="flex size-6 items-center justify-center rounded-md text-[var(--theme-muted)] hover:text-[var(--theme-text)]"
        >
          <HugeiconsIcon icon={Cancel01Icon} size={14} />
        </button>
      </div>

      {!loaded ? (
        <p className="py-2 text-center text-xs text-[var(--theme-muted)]">
          Loading…
        </p>
      ) : (
        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-[var(--theme-muted)]">
              Provider
            </span>
            <select
              value={provider}
              onChange={(e) => void patch('provider', e.target.value)}
              className={SELECT_CLASS}
            >
              <option value="edge">Edge TTS (free)</option>
              <option value="openai">OpenAI TTS</option>
              <option value="elevenlabs">ElevenLabs</option>
            </select>
          </label>

          {provider === 'edge' && (
            <label className="block">
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-[var(--theme-muted)]">
                Voice
              </span>
              <select
                value={edgeVoice}
                onChange={(e) =>
                  void patch('edge', {
                    ...((tts.edge as Record<string, unknown>) || {}),
                    voice: e.target.value,
                  })
                }
                className={SELECT_CLASS}
              >
                {EDGE_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          {provider === 'openai' && (
            <label className="block">
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-[var(--theme-muted)]">
                Voice
              </span>
              <select
                value={openaiVoice}
                onChange={(e) =>
                  void patch('openai', {
                    ...((tts.openai as Record<string, unknown>) || {}),
                    voice: e.target.value,
                  })
                }
                className={SELECT_CLASS}
              >
                {OPENAI_VOICES.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          )}

          {provider === 'elevenlabs' && (
            <label className="block">
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-[var(--theme-muted)]">
                Voice ID
              </span>
              <input
                type="text"
                value={elevenVoiceId}
                placeholder="e.g. 21m00Tcm4TlvDq8ikWAM"
                onChange={(e) =>
                  setTts((prev) => ({
                    ...prev,
                    elevenlabs: {
                      ...((prev.elevenlabs as Record<string, unknown>) || {}),
                      voice_id: e.target.value,
                    },
                  }))
                }
                onBlur={(e) =>
                  void patch('elevenlabs', {
                    ...((tts.elevenlabs as Record<string, unknown>) || {}),
                    voice_id: e.target.value,
                  })
                }
                className={cn(SELECT_CLASS, 'font-mono text-xs')}
              />
              <span className="mt-1 block text-[10px] text-[var(--theme-muted)]">
                Requires ELEVENLABS_API_KEY in ~/.hermes/.env
              </span>
            </label>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => void test()}
              disabled={testing}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--theme-accent-border)] bg-[var(--theme-accent-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--theme-accent)] transition-colors hover:brightness-110 disabled:opacity-60"
            >
              <HugeiconsIcon
                icon={testing ? Loading03Icon : PlayIcon}
                size={13}
                className={cn(testing && 'animate-spin')}
              />
              {testing ? 'Playing…' : 'Test voice'}
            </button>
            <span className="text-[10px] text-[var(--theme-muted)]">
              {saveState === 'saving' && 'Saving…'}
              {saveState === 'saved' && (
                <span className="inline-flex items-center gap-1 text-[var(--theme-success,#22c55e)]">
                  <HugeiconsIcon icon={CheckmarkCircle02Icon} size={11} /> Saved
                </span>
              )}
              {saveState === 'error' && (
                <span className="text-[var(--theme-danger)]">Save failed</span>
              )}
            </span>
          </div>
          <p className="text-[10px] leading-snug text-[var(--theme-muted)]">
            Applies to all Hermes speech (global TTS config).
          </p>
        </div>
      )}
    </div>
  )
}
