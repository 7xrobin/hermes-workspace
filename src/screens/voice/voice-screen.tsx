/**
 * AI-OS Voice Agent — full-page, hands-free voice surface.
 *
 * Layout:
 *   ┌───────────────────────────────┬──────────────────┐
 *   │ header                        │ Conversation      │
 *   │        ( orbit visualizer )   │ (transcript+reply)│ ← closable, scrollable
 *   │        status hint            │                   │
 *   │  [hands-free][replies][voice][stop]               │
 *   │  ── Task Workspace ──         │                   │
 *   └───────────────────────────────┴──────────────────┘
 *
 * Pipeline (all Hermes-native, no third-party voice service):
 *   listen   → MediaRecorder captures the mic; a mic AnalyserNode drives the orbit
 *   release  → clip is re-encoded to 16kHz WAV and POSTed to /api/audio/transcribe
 *   send     → transcript goes straight to /api/send-stream (self-contained; does
 *              NOT depend on the chat screen being mounted)
 *   speak    → reply text → /api/audio/speak → MP3 played through a TTS AnalyserNode
 *
 * Controls: press-to-listen (orb or Space), hands-free (auto re-listen), mute
 * replies, per-voice setup (global Hermes TTS), and stop. The conversation log
 * and a live task workspace round out the surface.
 *
 * Agent visibility: the header shows the live run activity (current tool /
 * thinking) next to the state chip, and a collapsible terminal-style panel at
 * the bottom of the main column logs every run event — tool calls with args
 * and results, thinking, errors, completion — so a silent failure is never
 * invisible again.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Mic01Icon,
  MicOff01Icon,
  VolumeHighIcon,
  VolumeMute01Icon,
  StopIcon,
  Loading03Icon,
  RepeatIcon,
  Settings01Icon,
  Cancel01Icon,
  Message01Icon,
  ComputerTerminal01Icon,
} from '@hugeicons/core-free-icons'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { usePageTitle } from '@/hooks/use-page-title'
import { fetchHistory } from '@/screens/chat/chat-queries'
import { textFromMessage } from '@/screens/chat/utils'
import type { ChatMessage } from '@/screens/chat/types'
import {
  encodeRecordingToWav,
  EmptyRecordingError,
  type EncodedSpeech,
} from '@/components/voice-orb/audio-encode'
import {
  sendVoiceMessage,
  type VoiceAgentEvent,
} from '@/lib/voice-agent-client'
import { OrbitVisualizer, type VisualizerState } from './orbit-visualizer'
import { VoiceSetup } from './voice-setup'
import { SessionTasks } from './session-tasks'
import { AgentInChargeBadge } from '@/components/agent-in-charge-badge'
import { cn } from '@/lib/utils'

type VoiceState =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'error'
  | 'unsupported'

export type Turn = { id: string; role: 'user' | 'assistant'; text: string }

/** The session every voice send goes to. Past talks are read-only. */
const CURRENT_TALK = 'main'

/**
 * Map a `/api/history` message list to the voice screen's turns. Only user and
 * assistant messages with visible text are kept: tool results and tool-call-only
 * assistant steps have nothing to read.
 */
export function historyToTurns(
  messages: ReadonlyArray<ChatMessage> | null | undefined,
): Array<Turn> {
  if (!Array.isArray(messages)) return []
  const turns: Array<Turn> = []
  messages.forEach((msg, index) => {
    if (msg.role !== 'user' && msg.role !== 'assistant') return
    const text = textFromMessage(msg)
    if (!text) return
    const id =
      typeof msg.id === 'string' && msg.id ? msg.id : `history-${index}`
    turns.push({ id, role: msg.role, text })
  })
  return turns
}

type AgentLogEntry = {
  id: string
  at: number
  kind: 'info' | 'tool' | 'thinking' | 'error' | 'done'
  label: string
  detail?: string
}

const MAX_RECORDING_MS = 60_000
const MAX_AGENT_LOG_ENTRIES = 300
const AGENT_LOG_OPEN_KEY = 'voice-agent-log-open'

function truncate(text: string, max: number): string {
  const t = text.trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

function previewArgs(args: unknown): string {
  if (args === undefined || args === null) return ''
  if (typeof args === 'string') return truncate(args, 200)
  try {
    return truncate(JSON.stringify(args), 200)
  } catch {
    return ''
  }
}

function logTimestamp(at: number): string {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function mediaRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia
  )
}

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

const STATE_LABEL: Record<VoiceState, string> = {
  idle: 'Standing by',
  listening: 'Listening',
  transcribing: 'Transcribing',
  thinking: 'Thinking',
  speaking: 'Speaking',
  error: 'Error',
  unsupported: 'Unavailable',
}

const uid = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : String(Math.random()).slice(2)

/**
 * Prepare streamed reply text for speech. Completed fenced code blocks collapse
 * to a short spoken placeholder; an unterminated fence is skipped while the
 * reply is still streaming and collapsed on the final pass so nothing is lost.
 */
function cleanForSpeech(text: string, final: boolean): string {
  let t = text.replace(/```[\s\S]*?```/g, ' (code block) ')
  const openFence = t.indexOf('```')
  if (openFence !== -1) {
    t = final ? t.slice(0, openFence) + ' (code block) ' : t.slice(0, openFence)
  }
  return t
}

export function VoiceScreen() {
  usePageTitle('Hermes Agent')

  const supported = mediaRecordingSupported()
  const [state, setState] = useState<VoiceState>(
    supported ? 'idle' : 'unsupported',
  )
  const [status, setStatus] = useState('')
  const [turns, setTurns] = useState<Array<Turn>>([])
  const [muted, setMuted] = useState(false)
  const [handsFree, setHandsFree] = useState(false)
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null)
  const [panelOpen, setPanelOpen] = useState(true)
  const [setupOpen, setSetupOpen] = useState(false)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [agentLog, setAgentLog] = useState<Array<AgentLogEntry>>([])
  const [agentActivity, setAgentActivity] = useState('')
  const [agentLogOpen, setAgentLogOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true
    return window.localStorage.getItem(AGENT_LOG_OPEN_KEY) !== '0'
  })

  // ── past talk (?session=) — read-only, sending stays on CURRENT_TALK ───────
  const navigate = useNavigate()
  const { session: requestedSession } = useSearch({ from: '/voice' })
  const pastSession =
    requestedSession &&
    requestedSession !== CURRENT_TALK &&
    requestedSession !== sessionId
      ? requestedSession
      : null
  const pastHistory = useQuery({
    queryKey: ['voice', 'past-talk', pastSession],
    queryFn: () =>
      fetchHistory({
        sessionKey: pastSession ?? '',
        friendlyId: pastSession ?? '',
      }),
    enabled: pastSession !== null,
    select: (data) => historyToTurns(data.messages),
    staleTime: 30_000,
  })
  const pastTurns = pastSession ? (pastHistory.data ?? []) : []
  const shownTurns = pastSession ? pastTurns : turns
  const pastSessionRef = useRef(pastSession)
  pastSessionRef.current = pastSession
  const backToCurrentTalk = useCallback(() => {
    void navigate({ to: '/voice', search: {} })
  }, [navigate])

  // ── refs (avoid stale closures / re-render churn) ──────────────────────────
  const stateRef = useRef<VoiceState>(state)
  stateRef.current = state
  const mutedRef = useRef(muted)
  mutedRef.current = muted
  const handsFreeRef = useRef(handsFree)
  handsFreeRef.current = handsFree

  const audioCtxRef = useRef<AudioContext | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Array<Blob>>([])
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null)

  const audioElRef = useRef<HTMLAudioElement | null>(null)
  const ttsSourceRef = useRef<MediaElementAudioSourceNode | null>(null)
  const sendAbortRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0) // bumps on every new turn / abort — invalidates stale async
  const cancelledRef = useRef(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const agentLogScrollRef = useRef<HTMLDivElement | null>(null)

  // ── streaming TTS queue ─────────────────────────────────────────────────────
  // Sentences are spoken as they stream in, so Hermes starts talking at the
  // first period instead of waiting for the whole reply.
  const ttsQueueRef = useRef<Array<string>>([]) // pending sentences to synthesize
  const ttsBusyRef = useRef(false) // a segment is currently synthesizing/playing
  const spokenLenRef = useRef(0) // chars of the cleaned reply already queued
  const streamDoneRef = useRef(false) // the reply finished streaming this turn

  const flash = useCallback((msg: string, ms = 3000) => {
    setStatus(msg)
    if (ms > 0) setTimeout(() => setStatus((s) => (s === msg ? '' : s)), ms)
  }, [])

  // Conversation history helpers.
  const addTurn = useCallback((role: Turn['role'], text: string): string => {
    const id = uid()
    setTurns((prev) => [...prev, { id, role, text }])
    return id
  }, [])
  const updateTurn = useCallback((id: string, text: string) => {
    setTurns((prev) => prev.map((t) => (t.id === id ? { ...t, text } : t)))
  }, [])

  // Auto-scroll the conversation to the newest turn.
  useEffect(() => {
    const el = scrollRef.current
    if (el && panelOpen) el.scrollTop = el.scrollHeight
  }, [shownTurns, panelOpen])

  // Opening a past talk always shows the conversation panel.
  useEffect(() => {
    if (pastSession) setPanelOpen(true)
  }, [pastSession])

  // ── agent log (run visibility) ─────────────────────────────────────────────
  const appendAgentLog = useCallback(
    (kind: AgentLogEntry['kind'], label: string, detail?: string) => {
      setAgentLog((prev) => {
        const next = [
          ...prev,
          { id: uid(), at: Date.now(), kind, label, detail },
        ]
        return next.length > MAX_AGENT_LOG_ENTRIES
          ? next.slice(next.length - MAX_AGENT_LOG_ENTRIES)
          : next
      })
    },
    [],
  )

  const toggleAgentLog = useCallback(() => {
    setAgentLogOpen((open) => {
      const next = !open
      try {
        window.localStorage.setItem(AGENT_LOG_OPEN_KEY, next ? '1' : '0')
      } catch {
        /* private mode */
      }
      return next
    })
  }, [])

  // Auto-scroll the agent log to the newest entry.
  useEffect(() => {
    const el = agentLogScrollRef.current
    if (el && agentLogOpen) el.scrollTop = el.scrollHeight
  }, [agentLog, agentLogOpen])

  const handleAgentEvent = useCallback(
    (event: VoiceAgentEvent, seq: number) => {
      if (seq !== seqRef.current) return
      switch (event.kind) {
        case 'started': {
          appendAgentLog(
            'info',
            `run started${event.runId ? ` (${event.runId.slice(0, 8)})` : ''}`,
          )
          setAgentActivity('Processing…')
          break
        }
        case 'thinking': {
          setAgentActivity('Thinking…')
          appendAgentLog('thinking', 'thinking', truncate(event.text, 240))
          break
        }
        case 'tool': {
          const pretty = event.name.replace(/_/g, ' ')
          if (event.phase === 'complete') {
            setAgentActivity(`Finished: ${pretty}`)
            appendAgentLog(
              'tool',
              `${event.name} ✓`,
              event.result ? truncate(event.result, 300) : undefined,
            )
          } else if (event.phase === 'error') {
            setAgentActivity(`Tool failed: ${pretty}`)
            appendAgentLog(
              'error',
              `${event.name} ✗`,
              event.result ? truncate(event.result, 300) : undefined,
            )
          } else {
            setAgentActivity(`Running: ${pretty}`)
            appendAgentLog('tool', `${event.name}…`, previewArgs(event.args))
          }
          break
        }
        case 'activity': {
          setAgentActivity(event.text)
          break
        }
        case 'done': {
          setAgentActivity('')
          appendAgentLog('done', 'run complete')
          break
        }
        case 'error': {
          setAgentActivity('')
          appendAgentLog('error', 'run failed', truncate(event.message, 300))
          break
        }
      }
    },
    [appendAgentLog],
  )

  const ensureAudioCtx = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext
    if (!Ctor) return null
    if (!audioCtxRef.current) audioCtxRef.current = new Ctor()
    if (audioCtxRef.current.state === 'suspended') {
      void audioCtxRef.current.resume()
    }
    return audioCtxRef.current
  }, [])

  // ── playback teardown ──────────────────────────────────────────────────────
  const stopPlayback = useCallback(() => {
    const el = audioElRef.current
    if (el) {
      el.pause()
      el.src = ''
      audioElRef.current = null
    }
    try {
      ttsSourceRef.current?.disconnect()
    } catch {
      /* already disconnected */
    }
    ttsSourceRef.current = null
  }, [])

  const releaseStream = useCallback(() => {
    try {
      micSourceRef.current?.disconnect()
    } catch {
      /* noop */
    }
    micSourceRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }, [])

  // ── TTS (streaming, sentence-by-sentence) ───────────────────────────────────
  // A turn ends once its reply has fully streamed AND the speech queue drains:
  // return to idle and, in hands-free mode, start listening again.
  const finalizeTurn = useCallback(
    (seq: number) => {
      if (seq !== seqRef.current) return
      setState('idle')
      setStatus('')
      setAgentActivity('')
      if (handsFreeRef.current) {
        setTimeout(() => {
          if (seq === seqRef.current) void startListening()
        }, 350)
      }
    },
    // startListening is stable (see note in previous file); intentional.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  // Play queued sentences one at a time. Each segment is synthesized, played,
  // and on completion the next segment is pumped — so audio never overlaps.
  const pumpTts = useCallback(
    async (seq: number) => {
      if (ttsBusyRef.current) return
      if (seq !== seqRef.current) return
      const next = ttsQueueRef.current.shift()
      if (next === undefined) {
        if (streamDoneRef.current) finalizeTurn(seq)
        return
      }
      ttsBusyRef.current = true
      setState('speaking')
      try {
        const res = await fetch('/api/audio/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: next }),
        })
        const body = (await res.json()) as {
          ok?: boolean
          audioDataUrl?: string
          error?: string
        }
        if (seq !== seqRef.current) {
          ttsBusyRef.current = false
          return
        }
        if (!res.ok || !body.ok || !body.audioDataUrl) {
          throw new Error(body.error || `speak failed (${res.status})`)
        }

        const el = new Audio(body.audioDataUrl)
        audioElRef.current = el

        const ctx = ensureAudioCtx()
        if (ctx) {
          try {
            const src = ctx.createMediaElementSource(el)
            const an = ctx.createAnalyser()
            an.fftSize = 128
            an.smoothingTimeConstant = 0.7
            src.connect(an)
            an.connect(ctx.destination)
            ttsSourceRef.current = src
            setAnalyser(an)
          } catch {
            /* play unrouted if MediaElementSource fails */
          }
        }

        const advance = () => {
          if (audioElRef.current === el) {
            stopPlayback()
            setAnalyser(null)
          }
          ttsBusyRef.current = false
          if (seq !== seqRef.current) return
          void pumpTts(seq)
        }
        el.onended = advance
        el.onerror = advance
        setStatus('Speaking…')
        await el.play()
      } catch (error) {
        ttsBusyRef.current = false
        if (seq !== seqRef.current) return
        // Skip the failed segment and keep the reply flowing.
        if (ttsQueueRef.current.length > 0) {
          void pumpTts(seq)
        } else if (streamDoneRef.current) {
          finalizeTurn(seq)
        } else {
          flash(error instanceof Error ? error.message : 'Speech failed', 3000)
        }
      }
    },
    [ensureAudioCtx, stopPlayback, finalizeTurn, flash],
  )

  const enqueueSpeech = useCallback(
    (text: string, seq: number) => {
      const clean = text.trim()
      if (!clean || mutedRef.current) return
      ttsQueueRef.current.push(clean)
      void pumpTts(seq)
    },
    [pumpTts],
  )

  // Pull any *complete* sentences out of the streamed reply and queue them.
  // `final` flushes whatever text remains at the end of the turn.
  const feedSpeech = useCallback(
    (fullText: string, seq: number, final: boolean) => {
      if (mutedRef.current) return
      const cleaned = cleanForSpeech(fullText, final)
      if (spokenLenRef.current > cleaned.length) {
        spokenLenRef.current = cleaned.length
      }
      const pending = cleaned.slice(spokenLenRef.current)
      if (!pending) return
      let flush: string
      if (final) {
        flush = pending
      } else {
        // Flush up to the last sentence terminator that's followed by whitespace
        // (i.e. a boundary we can be sure the reply has moved past).
        const boundary = /[.!?…]+["'”’)\]]*\s/g
        let lastEnd = 0
        let m: RegExpExecArray | null
        while ((m = boundary.exec(pending))) lastEnd = m.index + m[0].length
        if (lastEnd === 0) return
        flush = pending.slice(0, lastEnd)
      }
      spokenLenRef.current += flush.length
      enqueueSpeech(flush, seq)
    },
    [enqueueSpeech],
  )

  // ── send transcript → agent → speak ─────────────────────────────────────────
  const runTurn = useCallback(
    async (text: string, seq: number) => {
      setState('thinking')
      setStatus('Sending to Hermes…')
      const assistantId = addTurn('assistant', '…')
      appendAgentLog('info', `you → ${truncate(text, 160)}`)
      // Reset per-turn streaming-TTS state.
      ttsQueueRef.current = []
      ttsBusyRef.current = false
      spokenLenRef.current = 0
      streamDoneRef.current = false
      const abort = new AbortController()
      sendAbortRef.current = abort
      try {
        const result = await sendVoiceMessage(text, {
          sessionKey: CURRENT_TALK,
          signal: abort.signal,
          onPartial: (partial) => {
            if (seq !== seqRef.current) return
            updateTurn(assistantId, partial)
            // Speak sentences as soon as they land.
            feedSpeech(partial, seq, false)
          },
          onEvent: (event) => handleAgentEvent(event, seq),
        })
        if (seq !== seqRef.current) return
        if (result.sessionKey) setSessionId(result.sessionKey)
        updateTurn(assistantId, result.text || '(no reply)')
        streamDoneRef.current = true
        if (mutedRef.current) {
          finalizeTurn(seq)
        } else {
          feedSpeech(result.text, seq, true) // flush the final sentence
          void pumpTts(seq)
        }
      } catch (error) {
        if (seq !== seqRef.current) return
        setAgentActivity('')
        if (abort.signal.aborted) {
          updateTurn(assistantId, '(stopped)')
          appendAgentLog('info', 'run stopped')
          return
        }
        const message =
          error instanceof Error ? error.message : 'Agent request failed'
        updateTurn(assistantId, `(failed: ${message})`)
        appendAgentLog('error', 'request failed', truncate(message, 300))
        setState('error')
        flash(message, 4000)
        setTimeout(() => {
          if (seq === seqRef.current) setState('idle')
        }, 1500)
      }
    },
    [
      addTurn,
      updateTurn,
      feedSpeech,
      pumpTts,
      finalizeTurn,
      flash,
      appendAgentLog,
      handleAgentEvent,
    ],
  )

  // ── STT ──────────────────────────────────────────────────────────────────
  const transcribe = useCallback(
    async (blob: Blob, seq: number) => {
      setState('transcribing')
      setStatus('Transcribing…')
      try {
        let encoded: EncodedSpeech
        try {
          encoded = await encodeRecordingToWav(blob)
        } catch (error) {
          if (error instanceof EmptyRecordingError) {
            setState('idle')
            flash('Didn’t catch that — hold a little longer.', 2500)
            return
          }
          throw error
        }
        const res = await fetch('/api/audio/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataUrl: encoded.dataUrl, mimeType: 'audio/wav' }),
        })
        const body = (await res.json()) as {
          ok?: boolean
          transcript?: string
          error?: string
        }
        if (seq !== seqRef.current) return
        if (!res.ok || !body.ok) {
          throw new Error(body.error || `transcribe failed (${res.status})`)
        }
        const said = (body.transcript ?? '').trim()
        if (!said) {
          setState('idle')
          flash('Didn’t catch that — try again.', 2500)
          return
        }
        // A send always lands in the current talk, so leave a past talk first.
        if (pastSessionRef.current) backToCurrentTalk()
        addTurn('user', said)
        if (!panelOpen) setPanelOpen(true)
        void runTurn(said, seq)
      } catch (error) {
        if (seq !== seqRef.current) return
        setState('error')
        flash(error instanceof Error ? error.message : 'Transcription failed', 4000)
        setTimeout(() => {
          if (seq === seqRef.current) setState('idle')
        }, 1500)
      }
    },
    [runTurn, addTurn, panelOpen, flash, backToCurrentTalk],
  )

  const stopListening = useCallback(() => {
    if (maxTimerRef.current) {
      clearTimeout(maxTimerRef.current)
      maxTimerRef.current = null
    }
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop()
      } catch {
        /* already stopped */
      }
    }
  }, [])

  const startListening = useCallback(async () => {
    if (!supported || stateRef.current === 'listening') return
    seqRef.current += 1
    const seq = seqRef.current
    sendAbortRef.current?.abort()
    stopPlayback()
    setAnalyser(null)
    cancelledRef.current = false
    setStatus('')

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      setState('idle')
      flash('Microphone permission denied', 3000)
      return
    }
    if (cancelledRef.current || seq !== seqRef.current) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    streamRef.current = stream

    const ctx = ensureAudioCtx()
    if (ctx) {
      try {
        const src = ctx.createMediaStreamSource(stream)
        const an = ctx.createAnalyser()
        an.fftSize = 128
        an.smoothingTimeConstant = 0.6
        src.connect(an)
        micSourceRef.current = src
        setAnalyser(an)
      } catch {
        /* analyser optional */
      }
    }

    const mimeType = pickMimeType()
    let rec: MediaRecorder
    try {
      rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    } catch {
      releaseStream()
      setState('idle')
      flash('Recording unsupported in this browser', 3000)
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
      setAnalyser(null)
      if (seq === seqRef.current) void transcribe(blob, seq)
    }

    recorderRef.current = rec
    try {
      rec.start(250)
      setState('listening')
      setStatus('Listening… click again (or press Space) to send.')
      maxTimerRef.current = setTimeout(() => stopListening(), MAX_RECORDING_MS)
    } catch {
      releaseStream()
      setState('idle')
    }
  }, [
    supported,
    ensureAudioCtx,
    stopPlayback,
    releaseStream,
    transcribe,
    stopListening,
    flash,
  ])

  const stopEverything = useCallback(() => {
    seqRef.current += 1
    cancelledRef.current = true
    sendAbortRef.current?.abort()
    sendAbortRef.current = null
    if (maxTimerRef.current) {
      clearTimeout(maxTimerRef.current)
      maxTimerRef.current = null
    }
    try {
      recorderRef.current?.stop()
    } catch {
      /* not recording */
    }
    recorderRef.current = null
    releaseStream()
    stopPlayback()
    ttsQueueRef.current = []
    ttsBusyRef.current = false
    streamDoneRef.current = false
    setAnalyser(null)
    setState('idle')
    setStatus('')
    setAgentActivity('')
  }, [releaseStream, stopPlayback])

  const handleOrbClick = useCallback(() => {
    if (state === 'unsupported') return
    if (state === 'listening') stopListening()
    else void startListening()
  }, [state, startListening, stopListening])

  // Space toggles listening (unless typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' && e.key !== ' ') return
      const el = e.target as HTMLElement | null
      const tag = el?.tagName
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        el?.isContentEditable
      )
        return
      e.preventDefault()
      handleOrbClick()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handleOrbClick])

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      seqRef.current += 1
      if (maxTimerRef.current) clearTimeout(maxTimerRef.current)
      try {
        recorderRef.current?.stop()
      } catch {
        /* noop */
      }
      sendAbortRef.current?.abort()
      streamRef.current?.getTracks().forEach((t) => t.stop())
      const el = audioElRef.current
      if (el) {
        el.pause()
        el.src = ''
      }
      void audioCtxRef.current?.close()
    }
  }, [])

  const busy =
    state === 'listening' ||
    state === 'transcribing' ||
    state === 'thinking' ||
    state === 'speaking'
  const visualState: VisualizerState =
    state === 'unsupported' ? 'idle' : (state as VisualizerState)

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--theme-bg)] text-[var(--theme-text)]">
      {/* ── Main column ────────────────────────────────────────────────── */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Header */}
        <header className="flex items-center justify-between border-b border-[var(--theme-border)] px-5 py-3">
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-lg border border-[var(--theme-accent-border)] bg-[var(--theme-accent-subtle)] text-[var(--theme-accent)]">
              <HugeiconsIcon icon={Mic01Icon} size={18} />
            </span>
            <div>
              <h1 className="text-sm font-semibold tracking-tight">
                Hermes Agent
              </h1>
              <p className="text-[11px] text-[var(--theme-muted)]">
                Talk to Hermes hands-free
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <AgentInChargeBadge className="hidden md:inline-flex" />
            {agentActivity && (
              <span
                className="hidden max-w-[260px] truncate text-[11px] text-[var(--theme-muted)] sm:inline"
                title={agentActivity}
              >
                {agentActivity}
              </span>
            )}
            <span
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--theme-accent-border)] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em]"
              style={{
                color:
                  state === 'error'
                    ? 'var(--theme-danger)'
                    : 'var(--theme-accent)',
                background: 'var(--theme-accent-subtle)',
              }}
            >
              <span
                className={cn('size-1.5 rounded-full', busy && 'animate-pulse')}
                style={{
                  background:
                    state === 'error'
                      ? 'var(--theme-danger)'
                      : 'var(--theme-accent)',
                }}
              />
              {STATE_LABEL[state]}
            </span>
            <button
              type="button"
              onClick={toggleAgentLog}
              title={agentLogOpen ? 'Hide agent log' : 'Show agent log'}
              aria-pressed={agentLogOpen}
              className={cn(
                'relative flex size-8 items-center justify-center rounded-lg border transition-colors',
                agentLogOpen
                  ? 'border-[var(--theme-accent-border)] bg-[var(--theme-accent-subtle)] text-[var(--theme-accent)]'
                  : 'border-[var(--theme-border)] text-[var(--theme-muted)] hover:text-[var(--theme-text)]',
              )}
            >
              <HugeiconsIcon icon={ComputerTerminal01Icon} size={16} />
              {!agentLogOpen && agentLog.length > 0 && (
                <span className="absolute -right-1 -top-1 size-2 rounded-full bg-[var(--theme-accent)]" />
              )}
            </button>
            {!panelOpen && (
              <button
                type="button"
                onClick={() => setPanelOpen(true)}
                title="Show conversation"
                className="flex size-8 items-center justify-center rounded-lg border border-[var(--theme-border)] text-[var(--theme-muted)] transition-colors hover:text-[var(--theme-text)]"
              >
                <HugeiconsIcon icon={Message01Icon} size={16} />
              </button>
            )}
          </div>
        </header>

        {/* Stage: orb + controls + tasks */}
        <div className="flex min-h-0 flex-1 flex-col items-center gap-4 overflow-y-auto px-6 py-5">
          {/* Orb */}
          <button
            type="button"
            onClick={handleOrbClick}
            disabled={state === 'unsupported'}
            aria-label={
              state === 'listening' ? 'Stop listening' : 'Start listening'
            }
            className="relative mt-2 aspect-square w-full max-w-[300px] shrink-0 cursor-pointer rounded-full outline-none transition-transform focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <OrbitVisualizer state={visualState} analyser={analyser} />
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <HugeiconsIcon
                icon={
                  state === 'unsupported'
                    ? MicOff01Icon
                    : state === 'transcribing' || state === 'thinking'
                      ? Loading03Icon
                      : Mic01Icon
                }
                size={30}
                className={cn(
                  (state === 'transcribing' || state === 'thinking') &&
                    'animate-spin',
                )}
                style={{ color: 'var(--theme-text)' }}
              />
            </span>
          </button>

          {/* Status hint */}
          <div className="min-h-[1.25rem] shrink-0 text-center text-sm text-[var(--theme-muted)]">
            {status ||
              (state === 'idle'
                ? handsFree
                  ? 'Hands-free is on — click the orb to begin.'
                  : 'Click the orb (or press Space) and speak.'
                : state === 'unsupported'
                  ? 'This browser can’t record audio (MediaRecorder unavailable).'
                  : '')}
          </div>

          {/* Controls (below the orb) */}
          <div className="relative flex shrink-0 flex-wrap items-center justify-center gap-2.5">
            <ControlToggle
              active={handsFree}
              onClick={() => setHandsFree((v) => !v)}
              icon={RepeatIcon}
              label="Hands-free"
              title="Automatically listen again after each reply"
              disabled={state === 'unsupported'}
            />
            <ControlToggle
              active={!muted}
              onClick={() =>
                setMuted((m) => {
                  const next = !m
                  if (next) {
                    // Muting mid-reply: stop now and drop any queued sentences.
                    stopPlayback()
                    ttsQueueRef.current = []
                    ttsBusyRef.current = false
                  }
                  return next
                })
              }
              icon={muted ? VolumeMute01Icon : VolumeHighIcon}
              label={muted ? 'Replies muted' : 'Replies on'}
              title="Toggle spoken replies (text-to-speech)"
            />
            <div className="relative">
              <ControlToggle
                active={setupOpen}
                onClick={() => setSetupOpen((v) => !v)}
                icon={Settings01Icon}
                label="Voice"
                title="Set up the TTS voice"
              />
              {setupOpen && (
                <div className="absolute bottom-full left-1/2 z-30 mb-2 -translate-x-1/2">
                  <VoiceSetup onClose={() => setSetupOpen(false)} />
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={stopEverything}
              disabled={!busy}
              title="Stop everything"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--theme-border)] bg-[var(--theme-card)] px-3.5 py-2 text-xs font-medium text-[var(--theme-text)] transition-colors hover:border-[var(--theme-danger)] hover:text-[var(--theme-danger)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <HugeiconsIcon icon={StopIcon} size={15} />
              Stop
            </button>
          </div>

          {/* Task workspace (below the controls) */}
          <div className="mt-2 w-full max-w-[560px] flex-1 border-t border-[var(--theme-border)] pt-4">
            <SessionTasks sessionId={sessionId} />
          </div>
        </div>

        {/* ── Agent log (collapsible terminal panel) ─────────────────────── */}
        {agentLogOpen && (
          <div className="flex h-48 shrink-0 flex-col border-t border-[var(--theme-border)] bg-[var(--theme-panel)]">
            <div className="flex items-center justify-between border-b border-[var(--theme-border)] px-4 py-1.5">
              <h2 className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--theme-muted)]">
                <HugeiconsIcon icon={ComputerTerminal01Icon} size={13} />
                Agent log
              </h2>
              <div className="flex items-center gap-1">
                {agentLog.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setAgentLog([])}
                    className="rounded-md px-2 py-0.5 text-[10px] font-medium text-[var(--theme-muted)] transition-colors hover:text-[var(--theme-text)]"
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  onClick={toggleAgentLog}
                  aria-label="Hide agent log"
                  className="flex size-6 items-center justify-center rounded-md text-[var(--theme-muted)] transition-colors hover:text-[var(--theme-text)]"
                >
                  <HugeiconsIcon icon={Cancel01Icon} size={13} />
                </button>
              </div>
            </div>
            <div
              ref={agentLogScrollRef}
              className="flex-1 overflow-y-auto px-4 py-2 font-mono text-[11px] leading-relaxed"
            >
              {agentLog.length === 0 ? (
                <p className="pt-4 text-center font-sans text-xs text-[var(--theme-muted)]">
                  Run activity — tool calls, thinking, errors — will stream
                  here.
                </p>
              ) : (
                agentLog.map((entry) => (
                  <div key={entry.id} className="flex gap-2">
                    <span className="shrink-0 text-[var(--theme-muted)]">
                      {logTimestamp(entry.at)}
                    </span>
                    <span
                      className="min-w-0 whitespace-pre-wrap break-words"
                      style={{
                        color:
                          entry.kind === 'error'
                            ? 'var(--theme-danger)'
                            : entry.kind === 'tool'
                              ? 'var(--theme-accent)'
                              : entry.kind === 'done'
                                ? 'var(--theme-success, var(--theme-accent))'
                                : entry.kind === 'thinking'
                                  ? 'var(--theme-muted)'
                                  : 'var(--theme-text)',
                      }}
                    >
                      {entry.label}
                      {entry.detail ? (
                        <span className="text-[var(--theme-muted)]">
                          {'  '}
                          {entry.detail}
                        </span>
                      ) : null}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* ── Conversation panel (right, closable, scrollable) ─────────────── */}
      {panelOpen && (
        <aside className="flex w-[340px] shrink-0 flex-col border-l border-[var(--theme-border)] bg-[var(--theme-panel)]">
          <div className="flex items-center justify-between border-b border-[var(--theme-border)] px-4 py-3">
            <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--theme-muted)]">
              {pastSession ? 'Past talk' : 'Conversation'}
            </h2>
            <div className="flex items-center gap-1">
              {!pastSession && turns.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTurns([])}
                  className="rounded-md px-2 py-0.5 text-[10px] font-medium text-[var(--theme-muted)] transition-colors hover:text-[var(--theme-text)]"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setPanelOpen(false)}
                aria-label="Close conversation"
                className="flex size-6 items-center justify-center rounded-md text-[var(--theme-muted)] transition-colors hover:text-[var(--theme-text)]"
              >
                <HugeiconsIcon icon={Cancel01Icon} size={14} />
              </button>
            </div>
          </div>

          {pastSession && (
            <div className="flex items-center justify-between gap-2 border-b border-[var(--theme-border)] px-4 py-2 text-[11px] text-[var(--theme-muted)]">
              <span>Read-only. Talking goes to the current talk.</span>
              <Link
                to="/voice"
                search={{}}
                className="shrink-0 font-medium text-[var(--theme-accent)] hover:underline"
              >
                Back to current talk
              </Link>
            </div>
          )}

          <div
            ref={scrollRef}
            className="flex-1 space-y-2.5 overflow-y-auto px-4 py-4"
          >
            {pastSession && pastHistory.isPending ? (
              <p className="pt-6 text-center text-xs text-[var(--theme-muted)]">
                Loading this talk…
              </p>
            ) : pastSession && pastHistory.isError ? (
              <p className="pt-6 text-center text-xs text-[var(--theme-danger)]">
                Could not load this talk.
              </p>
            ) : shownTurns.length === 0 ? (
              <p className="pt-6 text-center text-xs text-[var(--theme-muted)]">
                {pastSession
                  ? 'This talk has no messages to show.'
                  : 'Your transcript and Hermes’ replies will appear here.'}
              </p>
            ) : (
              shownTurns.map((turn) => (
                <div
                  key={turn.id}
                  className={cn(
                    'rounded-xl border px-3 py-2',
                    turn.role === 'user'
                      ? 'border-[var(--theme-border)] bg-[var(--theme-card)]'
                      : 'border-[var(--theme-accent-border)] bg-[var(--theme-accent-subtle)]',
                  )}
                >
                  <div
                    className={cn(
                      'mb-0.5 text-[10px] font-semibold uppercase tracking-[0.14em]',
                      turn.role === 'user'
                        ? 'text-[var(--theme-muted)]'
                        : 'text-[var(--theme-accent)]',
                    )}
                  >
                    {turn.role === 'user' ? 'You' : 'Hermes'}
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-snug">
                    {turn.text}
                  </p>
                </div>
              ))
            )}
          </div>
        </aside>
      )}
    </div>
  )
}

function ControlToggle({
  active,
  onClick,
  icon,
  label,
  title,
  disabled,
}: {
  active: boolean
  onClick: () => void
  icon: unknown
  label: string
  title: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-pressed={active}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        active
          ? 'border-[var(--theme-accent-border)] bg-[var(--theme-accent-subtle)] text-[var(--theme-accent)]'
          : 'border-[var(--theme-border)] bg-[var(--theme-card)] text-[var(--theme-muted)] hover:text-[var(--theme-text)]',
      )}
    >
      <HugeiconsIcon icon={icon as never} size={15} />
      {label}
    </button>
  )
}
