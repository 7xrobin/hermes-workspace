/**
 * AI-OS Voice Orb (v2 — Hermes native pipeline) — push-to-talk mic in the top bar.
 *
 * Flow:
 *   hold    → MediaRecorder captures the mic (no browser speech engine involved)
 *   release → the clip is POSTed to /api/audio/transcribe, which relays it to
 *             Hermes' native STT (local faster-whisper by default). The returned
 *             transcript is sent to the ACTIVE chat session by dispatching
 *             CHAT_SUBMIT_SELECTION_EVENT (the chat screen's existing seam).
 *   reply   → we watch the chat store's streaming text; once it stabilises we
 *             POST it to /api/audio/speak and play the returned audio.
 *
 * v1 used the Web Speech API (Chromium-only, cloud-backed). v2 uses Hermes'
 * own provider chain, so: works in any browser with MediaRecorder, runs locally
 * by default, and honours whatever stt./tts. providers ~/.hermes/config.yaml
 * declares. Both API routes are server-side proxies — the dashboard's token
 * never reaches the browser.
 *
 * Everything is additive: no Hermes/gateway changes, no chat-screen edits.
 * Toggle via the gear (sidebar footer) → "Theme" → "Voice orb". Note the nav
 * item is LABELLED "Theme" but its id is 'appearance' — the toggle lives in
 * AppearanceContent(). Defaults to on. Not on the /settings route.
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
import {
  encodeRecordingToWav,
  EmptyRecordingError,
  type EncodedSpeech,
} from './audio-encode'

type OrbState =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'unsupported'

/** Hard stop so a stuck key can't record forever (and blow the payload cap). */
const MAX_RECORDING_MS = 60_000

function mediaRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia
  )
}

/** Pick a container Hermes' STT can decode, preferring what the browser does best. */
function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ]
  return candidates.find((type) => MediaRecorder.isTypeSupported(type))
}

export function VoiceOrb() {
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const [state, setState] = useState<OrbState>('idle')
  const [status, setStatus] = useState('')
  const [muted, setMuted] = useState(false)

  // ── capture state ────────────────────────────────────────────────────────
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Array<Blob>>([])
  const maxDurationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelledRef = useRef(false)

  // ── playback state ───────────────────────────────────────────────────────
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const speakSeqRef = useRef(0)
  const mutedRef = useRef(false)
  mutedRef.current = muted

  // ── reply-capture state ──────────────────────────────────────────────────
  const awaitingReplyRef = useRef(false)
  const replyBaselineRef = useRef<Map<string, number>>(new Map())
  const spokenTextRef = useRef('')
  const speakTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const awaitTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const supported = mediaRecordingSupported()

  useEffect(() => {
    if (!supported) setState('unsupported')
  }, [supported])

  /** Stop any in-flight playback — used for barge-in and muting. */
  const stopPlayback = useCallback(() => {
    speakSeqRef.current += 1 // invalidate any pending speak() response
    const audio = audioRef.current
    if (audio) {
      audio.pause()
      audio.src = ''
      audioRef.current = null
    }
  }, [])

  const speak = useCallback(
    async (text: string) => {
      if (mutedRef.current) return
      const clean = text.replace(/```[\s\S]*?```/g, ' (code block) ').trim()
      if (!clean) return

      stopPlayback()
      const seq = speakSeqRef.current
      setState('speaking')
      setStatus('Synthesizing…')

      try {
        const res = await fetch('/api/audio/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: clean }),
        })
        const body = (await res.json()) as {
          ok?: boolean
          audioDataUrl?: string
          error?: string
        }
        // A newer utterance (or a barge-in) superseded this one while it synthesized.
        if (seq !== speakSeqRef.current) return
        if (!res.ok || !body.ok || !body.audioDataUrl) {
          throw new Error(body.error || `speak failed (${res.status})`)
        }

        const audio = new Audio(body.audioDataUrl)
        audioRef.current = audio
        const done = () => {
          if (audioRef.current === audio) audioRef.current = null
          setState((s) => (s === 'speaking' ? 'idle' : s))
          setStatus('')
        }
        audio.onended = done
        audio.onerror = done
        setStatus('Reading the reply aloud')
        await audio.play()
      } catch (error) {
        if (seq !== speakSeqRef.current) return
        setState((s) => (s === 'speaking' ? 'idle' : s))
        setStatus(error instanceof Error ? error.message : 'Speech failed')
        setTimeout(() => setStatus(''), 2500)
      }
    },
    [stopPlayback],
  )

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
      // Debounce: speak ~1.2s after the text stops growing.
      if (speakTimerRef.current) clearTimeout(speakTimerRef.current)
      speakTimerRef.current = setTimeout(() => {
        awaitingReplyRef.current = false
        if (awaitTimeoutRef.current) clearTimeout(awaitTimeoutRef.current)
        void speak(bestText)
      }, 1200)
    })
    return () => unsub()
  }, [speak])

  const beginAwaitingReply = useCallback(() => {
    // Snapshot current streaming lengths so we only react to NEW text.
    const store = useChatStore.getState()
    const baseline = new Map<string, number>()
    store.streamingState.forEach((s, key) => baseline.set(key, s.text.length))
    replyBaselineRef.current = baseline
    spokenTextRef.current = ''
    awaitingReplyRef.current = true
    setState('thinking')
    setStatus('Waiting for reply…')
    if (awaitTimeoutRef.current) clearTimeout(awaitTimeoutRef.current)
    // Give up quietly if no reply arrives.
    awaitTimeoutRef.current = setTimeout(() => {
      awaitingReplyRef.current = false
      setState((s) => (s === 'thinking' ? 'idle' : s))
      setStatus('')
    }, 60_000)
  }, [])

  const submitTranscript = useCallback(
    (text: string) => {
      const trimmed = text.trim()
      if (!trimmed) {
        setState('idle')
        setStatus('')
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

  /** Release the mic — the browser's recording indicator stays on otherwise. */
  const releaseStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }, [])

  const transcribe = useCallback(
    async (blob: Blob) => {
      setState('transcribing')
      setStatus('Transcribing…')
      try {
        // Normalise to 16kHz mono WAV in the browser. MediaRecorder's webm is
        // not reliably decodable server-side — see audio-encode.ts.
        let encoded: EncodedSpeech
        try {
          encoded = await encodeRecordingToWav(blob)
        } catch (error) {
          if (error instanceof EmptyRecordingError) {
            setState('idle')
            setStatus('Didn’t catch that — hold the orb a bit longer.')
            setTimeout(() => setStatus(''), 3000)
            return
          }
          throw error
        }

        const res = await fetch('/api/audio/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            dataUrl: encoded.dataUrl,
            mimeType: 'audio/wav',
          }),
        })
        const body = (await res.json()) as {
          ok?: boolean
          transcript?: string
          error?: string
        }
        if (!res.ok || !body.ok) {
          throw new Error(body.error || `transcribe failed (${res.status})`)
        }
        const transcript = (body.transcript ?? '').trim()
        if (!transcript) {
          setState('idle')
          setStatus('Didn’t catch that — try again.')
          setTimeout(() => setStatus(''), 3000)
          return
        }
        submitTranscript(transcript)
      } catch (error) {
        setState('idle')
        setStatus(error instanceof Error ? error.message : 'Transcription failed')
        setTimeout(() => setStatus(''), 4000)
      }
    },
    [submitTranscript],
  )

  const stopListening = useCallback(() => {
    if (maxDurationTimerRef.current) {
      clearTimeout(maxDurationTimerRef.current)
      maxDurationTimerRef.current = null
    }
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop() // onstop drives transcription
      } catch {
        /* already stopped */
      }
    }
  }, [])

  const startListening = useCallback(async () => {
    if (!supported || state === 'listening') return
    stopPlayback() // barge-in: the user talking beats the assistant talking
    cancelledRef.current = false
    setStatus('')

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      setState('idle')
      setStatus('Microphone permission denied')
      setTimeout(() => setStatus(''), 3000)
      return
    }
    // The pointer may have been released while the permission prompt was open.
    if (cancelledRef.current) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    streamRef.current = stream

    const mimeType = pickMimeType()
    let rec: MediaRecorder
    try {
      rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    } catch {
      releaseStream()
      setState('idle')
      setStatus('Recording unsupported in this browser')
      setTimeout(() => setStatus(''), 3000)
      return
    }

    chunksRef.current = []
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data)
    }
    rec.onstop = () => {
      const type = rec.mimeType || mimeType || 'audio/webm'
      const blob = new Blob(chunksRef.current, { type })
      chunksRef.current = []
      recorderRef.current = null
      releaseStream()
      void transcribe(blob)
    }

    recorderRef.current = rec
    try {
      // Emit a chunk every 250ms rather than one blob at stop(), so a fast
      // press still yields at least one complete cluster.
      rec.start(250)
      setState('listening')
      setStatus('Listening…')
      maxDurationTimerRef.current = setTimeout(() => {
        stopListening()
      }, MAX_RECORDING_MS)
    } catch {
      releaseStream()
      setState('idle')
    }
  }, [supported, state, stopPlayback, releaseStream, transcribe, stopListening])

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      cancelledRef.current = true
      if (maxDurationTimerRef.current) clearTimeout(maxDurationTimerRef.current)
      if (speakTimerRef.current) clearTimeout(speakTimerRef.current)
      if (awaitTimeoutRef.current) clearTimeout(awaitTimeoutRef.current)
      try {
        recorderRef.current?.stop()
      } catch {
        /* not recording */
      }
      streamRef.current?.getTracks().forEach((t) => t.stop())
      const audio = audioRef.current
      if (audio) {
        audio.pause()
        audio.src = ''
      }
    }
  }, [])

  const listening = state === 'listening'
  const speaking = state === 'speaking'
  const transcribing = state === 'transcribing'
  const thinking = state === 'thinking'
  const busy = listening || transcribing || thinking || speaking

  const orbColor =
    state === 'unsupported'
      ? 'var(--theme-muted)'
      : listening
        ? 'var(--theme-danger)'
        : 'var(--theme-accent)'

  const phase = listening
    ? 'Listening'
    : transcribing
      ? 'Transcribing'
      : thinking
        ? 'Sending'
        : 'Speaking'

  return (
    <div className="pointer-events-none fixed right-3 top-2 z-50 flex flex-col items-end gap-1.5">
      {/* Status bubble */}
      {(busy || status) && (
        <div className="pointer-events-auto max-w-[min(60vw,340px)] rounded-xl border border-[var(--theme-accent-border)] bg-[var(--theme-glass)] px-3 py-2 text-xs text-[var(--theme-text)] shadow-[var(--theme-shadow-2)] backdrop-blur">
          <div className="mb-0.5 flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-[0.14em] text-[var(--theme-accent)]">
            {busy ? phase : 'Voice'}
          </div>
          <div className="line-clamp-3 leading-snug">
            {status || (listening ? 'Hold and speak…' : '')}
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
              stopPlayback()
              setState((s) => (s === 'speaking' ? 'idle' : s))
              setStatus('')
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
            void startListening()
          }}
          onPointerUp={(e) => {
            e.preventDefault()
            cancelledRef.current = true
            if (listening) stopListening()
          }}
          onPointerLeave={() => {
            cancelledRef.current = true
            if (listening) stopListening()
          }}
          aria-label={
            state === 'unsupported'
              ? 'Voice input not supported in this browser'
              : 'Hold to talk'
          }
          title={
            state === 'unsupported'
              ? 'Voice input needs a browser with MediaRecorder support'
              : 'Hold to talk'
          }
          className="relative flex size-11 items-center justify-center rounded-full border transition-transform active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
          style={{
            borderColor: 'var(--theme-accent-border)',
            background: 'var(--theme-card)',
            boxShadow: listening
              ? '0 0 0 4px color-mix(in srgb, var(--theme-danger) 22%, transparent), 0 0 18px color-mix(in srgb, var(--theme-danger) 45%, transparent)'
              : busy
                ? '0 0 0 3px var(--theme-accent-subtle), 0 0 16px color-mix(in srgb, var(--theme-accent) 40%, transparent)'
                : 'var(--theme-shadow-2)',
          }}
        >
          <span
            className={busy ? 'animate-pulse' : ''}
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
