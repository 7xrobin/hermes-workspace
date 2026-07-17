/**
 * AI-OS Voice Orb (v1) — push-to-talk mic pinned to the top bar.
 *
 * Flow:
 *   hold  → Web Speech API SpeechRecognition, live interim transcript shown
 *   release → final transcript is sent to the ACTIVE chat session by dispatching
 *             CHAT_SUBMIT_SELECTION_EVENT (the chat screen's existing seam that
 *             calls send(text)). If we're not on a chat route we hop there first.
 *   reply  → we watch the chat store's streaming text; once it stabilises we
 *            speak it with speechSynthesis using the best available voice.
 *
 * Everything is additive: no Hermes/gateway changes, no chat-screen edits.
 * Gracefully degrades to a disabled orb when the browser lacks Web Speech.
 * Toggle via Settings → Appearance → "Voice orb" (settings.voiceOrbEnabled).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Mic01Icon,
  MicOff01Icon,
  VolumeHighIcon,
  VolumeMute01Icon,
} from '@hugeicons/core-free-icons'
import {
  CHAT_SUBMIT_SELECTION_EVENT,
  type ChatSubmitSelectionDetail,
} from '@/screens/chat/chat-events'
import { useChatStore } from '@/stores/chat-store'

type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'unsupported'

// Minimal Web Speech typing (not in the TS DOM lib in every setup).
type SpeechRecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  start: () => void
  stop: () => void
  abort: () => void
  onresult: ((e: any) => void) | null
  onerror: ((e: any) => void) | null
  onend: (() => void) | null
}

function getSpeechRecognition(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null
  return (
    (window as any).SpeechRecognition ||
    (window as any).webkitSpeechRecognition ||
    null
  )
}

/** Rank installed voices; prefer natural-sounding English ones. */
function pickBestVoice(
  voices: Array<SpeechSynthesisVoice>,
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null
  const en = voices.filter((v) => /^en(-|_|$)/i.test(v.lang))
  const pool = en.length > 0 ? en : voices
  const preferred = [
    /google.*us english/i,
    /samantha/i,
    /(ava|allison|zoe|siri).*/i,
    /google/i,
    /natural/i,
  ]
  for (const rx of preferred) {
    const hit = pool.find((v) => rx.test(v.name))
    if (hit) return hit
  }
  return pool.find((v) => v.default) ?? pool[0]
}

export function VoiceOrb() {
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const [state, setState] = useState<OrbState>('idle')
  const [interim, setInterim] = useState('')
  const [muted, setMuted] = useState(false)

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const finalTranscriptRef = useRef('')
  const holdingRef = useRef(false)
  const mutedRef = useRef(false)
  mutedRef.current = muted

  // ── reply-capture state ──────────────────────────────────────────────────
  const awaitingReplyRef = useRef(false)
  const replyBaselineRef = useRef<Map<string, number>>(new Map())
  const spokenTextRef = useRef('')
  const speakTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const awaitTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const supported = getSpeechRecognition() !== null

  useEffect(() => {
    if (!supported) setState('unsupported')
  }, [supported])

  // Warm up voices (some browsers populate them lazily).
  useEffect(() => {
    if (typeof window === 'undefined' || !window.speechSynthesis) return
    const load = () => window.speechSynthesis.getVoices()
    load()
    window.speechSynthesis.onvoiceschanged = load
    return () => {
      window.speechSynthesis.onvoiceschanged = null
    }
  }, [])

  const speak = useCallback((text: string) => {
    if (mutedRef.current) return
    if (typeof window === 'undefined' || !window.speechSynthesis) return
    const clean = text.replace(/```[\s\S]*?```/g, ' (code block) ').trim()
    if (!clean) return
    window.speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(clean.slice(0, 800))
    const voice = pickBestVoice(window.speechSynthesis.getVoices())
    if (voice) {
      u.voice = voice
      u.lang = voice.lang
    }
    u.rate = 1.02
    u.pitch = 1.0
    u.onend = () => setState((s) => (s === 'speaking' ? 'idle' : s))
    u.onerror = () => setState((s) => (s === 'speaking' ? 'idle' : s))
    setState('speaking')
    window.speechSynthesis.speak(u)
  }, [])

  // ── Watch the chat store for the reply, then speak it once it settles. ─────
  useEffect(() => {
    const unsub = useChatStore.subscribe((store) => {
      if (!awaitingReplyRef.current) return
      // Find the streaming entry that has grown the most beyond its baseline.
      let bestKey: string | null = null
      let bestText = ''
      store.streamingState.forEach((s, key) => {
        const base = replyBaselineRef.current.get(key) ?? 0
        if (s.text && s.text.length > base && s.text.length > bestText.length) {
          bestText = s.text
          bestKey = key
        }
      })
      if (!bestKey || !bestText) return
      if (bestText === spokenTextRef.current) return
      spokenTextRef.current = bestText
      if (state !== 'speaking') setState('thinking')
      // Debounce: speak ~1.2s after the text stops growing.
      if (speakTimerRef.current) clearTimeout(speakTimerRef.current)
      speakTimerRef.current = setTimeout(() => {
        awaitingReplyRef.current = false
        if (awaitTimeoutRef.current) clearTimeout(awaitTimeoutRef.current)
        speak(bestText)
      }, 1200)
    })
    return () => unsub()
  }, [speak, state])

  const beginAwaitingReply = useCallback(() => {
    // Snapshot current streaming lengths so we only react to NEW text.
    const store = useChatStore.getState()
    const baseline = new Map<string, number>()
    store.streamingState.forEach((s, key) => baseline.set(key, s.text.length))
    replyBaselineRef.current = baseline
    spokenTextRef.current = ''
    awaitingReplyRef.current = true
    setState('thinking')
    if (awaitTimeoutRef.current) clearTimeout(awaitTimeoutRef.current)
    // Give up quietly if no reply arrives.
    awaitTimeoutRef.current = setTimeout(() => {
      awaitingReplyRef.current = false
      setState((s) => (s === 'thinking' ? 'idle' : s))
    }, 60_000)
  }, [])

  const submitTranscript = useCallback(
    (text: string) => {
      const trimmed = text.trim()
      if (!trimmed) {
        setState('idle')
        return
      }
      const dispatch = () => {
        window.dispatchEvent(
          new CustomEvent<ChatSubmitSelectionDetail>(
            CHAT_SUBMIT_SELECTION_EVENT,
            { detail: { text: trimmed } },
          ),
        )
        beginAwaitingReply()
      }
      // The submit event is only heard by a mounted chat screen.
      if (!pathname.startsWith('/chat')) {
        void navigate({
          to: '/chat/$sessionKey',
          params: { sessionKey: 'main' },
        }).then(() => setTimeout(dispatch, 650))
      } else {
        dispatch()
      }
    },
    [beginAwaitingReply, pathname, navigate],
  )

  const stopListening = useCallback(() => {
    holdingRef.current = false
    const rec = recognitionRef.current
    if (rec) {
      try {
        rec.stop()
      } catch {
        /* already stopped */
      }
    }
  }, [])

  const startListening = useCallback(() => {
    if (!supported || state === 'listening') return
    // Interrupt any current speech when the user starts talking.
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel()
    }
    const Ctor = getSpeechRecognition()
    if (!Ctor) return
    const rec = new Ctor()
    rec.lang = 'en-US'
    rec.continuous = true
    rec.interimResults = true
    finalTranscriptRef.current = ''
    setInterim('')

    rec.onresult = (e: any) => {
      let finalText = ''
      let interimText = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]
        if (res.isFinal) finalText += res[0].transcript
        else interimText += res[0].transcript
      }
      if (finalText) finalTranscriptRef.current += finalText
      setInterim((finalTranscriptRef.current + ' ' + interimText).trim())
    }
    rec.onerror = () => {
      /* mic denied / no-speech — handled on end */
    }
    rec.onend = () => {
      recognitionRef.current = null
      const transcript = finalTranscriptRef.current.trim() || interim.trim()
      setInterim('')
      if (holdingRef.current) {
        // ended unexpectedly while still held — just idle
        holdingRef.current = false
      }
      submitTranscript(transcript)
    }

    recognitionRef.current = rec
    holdingRef.current = true
    try {
      rec.start()
      setState('listening')
    } catch {
      setState('idle')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported, state, submitTranscript])

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      recognitionRef.current?.abort?.()
      if (speakTimerRef.current) clearTimeout(speakTimerRef.current)
      if (awaitTimeoutRef.current) clearTimeout(awaitTimeoutRef.current)
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel()
      }
    }
  }, [])

  const listening = state === 'listening'
  const speaking = state === 'speaking'
  const thinking = state === 'thinking'

  const orbColor =
    state === 'unsupported'
      ? 'var(--theme-muted)'
      : listening
        ? 'var(--theme-danger)'
        : 'var(--theme-accent)'

  return (
    <div className="pointer-events-none fixed right-3 top-2 z-50 flex flex-col items-end gap-1.5">
      {/* Live transcript / status bubble */}
      {(listening || thinking || speaking) && (
        <div className="pointer-events-auto max-w-[min(60vw,340px)] rounded-xl border border-[var(--theme-accent-border)] bg-[var(--theme-glass)] px-3 py-2 text-xs text-[var(--theme-text)] shadow-[var(--theme-shadow-2)] backdrop-blur">
          <div className="mb-0.5 flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-[0.14em] text-[var(--theme-accent)]">
            {listening ? 'Listening' : thinking ? 'Sending…' : 'Speaking'}
          </div>
          <div className="line-clamp-3 leading-snug">
            {listening
              ? interim || 'Hold and speak…'
              : thinking
                ? interim || 'Waiting for reply…'
                : 'Reading the reply aloud'}
          </div>
        </div>
      )}

      <div className="pointer-events-auto flex items-center gap-1.5">
        {/* Mute TTS toggle — only meaningful once speech exists */}
        {(speaking || muted) && (
          <button
            type="button"
            onClick={() => {
              setMuted((m) => !m)
              if (typeof window !== 'undefined' && window.speechSynthesis) {
                window.speechSynthesis.cancel()
              }
              setState((s) => (s === 'speaking' ? 'idle' : s))
            }}
            aria-label={muted ? 'Unmute replies' : 'Mute replies'}
            className="flex size-7 items-center justify-center rounded-full border border-[var(--theme-border)] bg-[var(--theme-card)] text-[var(--theme-muted)] transition-colors hover:text-[var(--theme-text)]"
          >
            <HugeiconsIcon
              icon={muted ? VolumeMute01Icon : VolumeHighIcon}
              size={14}
            />
          </button>
        )}

        {/* The orb */}
        <button
          type="button"
          disabled={state === 'unsupported'}
          onPointerDown={(e) => {
            if (state === 'unsupported') return
            e.preventDefault()
            startListening()
          }}
          onPointerUp={(e) => {
            e.preventDefault()
            if (listening) stopListening()
          }}
          onPointerLeave={() => {
            if (listening) stopListening()
          }}
          aria-label={
            state === 'unsupported'
              ? 'Voice input not supported in this browser'
              : 'Hold to talk'
          }
          title={
            state === 'unsupported'
              ? 'Voice input needs a Chromium-based browser (Web Speech API)'
              : 'Hold to talk'
          }
          className="relative flex size-11 items-center justify-center rounded-full border transition-transform active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
          style={{
            borderColor: 'var(--theme-accent-border)',
            background: 'var(--theme-card)',
            boxShadow: listening
              ? '0 0 0 4px color-mix(in srgb, var(--theme-danger) 22%, transparent), 0 0 18px color-mix(in srgb, var(--theme-danger) 45%, transparent)'
              : speaking || thinking
                ? '0 0 0 3px var(--theme-accent-subtle), 0 0 16px color-mix(in srgb, var(--theme-accent) 40%, transparent)'
                : 'var(--theme-shadow-2)',
          }}
        >
          <span
            className={listening || speaking || thinking ? 'animate-pulse' : ''}
            style={{ color: orbColor }}
          >
            <HugeiconsIcon
              icon={state === 'unsupported' ? MicOff01Icon : Mic01Icon}
              size={20}
            />
          </span>
        </button>
      </div>
    </div>
  )
}
