/**
 * AI-OS Voice Agent — direct send-to-Hermes client.
 *
 * The Voice page is a standalone surface (not the chat screen), so it can't
 * lean on the chat screen's CHAT_SUBMIT_SELECTION_EVENT seam the way the old
 * voice orb did. Instead it POSTs the transcript straight to /api/send-stream
 * (the same SSE endpoint the chat screen uses) and accumulates the assistant
 * reply itself.
 *
 * Speech only needs the `chunk` text (via onPartial), but the run's other
 * lifecycle events — tool calls, thinking, heartbeat activity, errors — are
 * forwarded through onEvent so the Voice page can render a live agent log.
 *
 * SSE event contract (see src/routes/api/send-stream.ts):
 *   started  → { runId, sessionKey }
 *   chunk    → { text, fullReplace? }   fullReplace: text is the full body so far
 *   thinking → { text }
 *   tool     → { phase, name, toolCallId?, args?, result?, preview? }
 *   heartbeat→ { timestamp, activity? }
 *   done     → { state: 'complete' }
 *   error    → { message }
 */

/** Structured run-lifecycle event surfaced alongside the spoken reply. */
export type VoiceAgentEvent =
  | { kind: 'started'; runId?: string; sessionKey?: string }
  | { kind: 'thinking'; text: string }
  | {
      kind: 'tool'
      phase: string
      name: string
      toolCallId?: string
      args?: unknown
      result?: string
    }
  | { kind: 'activity'; text: string }
  | { kind: 'done' }
  | { kind: 'error'; message: string }

export interface SendVoiceMessageOptions {
  sessionKey?: string
  signal?: AbortSignal
  /** Fired as the reply grows, with the full text so far. */
  onPartial?: (text: string) => void
  /** Fired for run-lifecycle events (tools, thinking, errors, completion). */
  onEvent?: (event: VoiceAgentEvent) => void
}

export interface VoiceMessageResult {
  text: string
  sessionKey: string
}

/** Parse a single SSE frame ("event: x\ndata: {...}") into [event, data]. */
function parseSseFrame(frame: string): { event: string; data: unknown } | null {
  let event = 'message'
  const dataLines: Array<string> = []
  for (const rawLine of frame.split('\n')) {
    const line = rawLine.trimEnd()
    if (!line || line.startsWith(':')) continue // comment / keepalive
    if (line.startsWith('event:')) {
      event = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim())
    }
  }
  if (dataLines.length === 0) return null
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) }
  } catch {
    return null
  }
}

/**
 * Send a message to the agent and resolve with the final assistant reply.
 * Throws on transport / agent error (or when aborted).
 */
export async function sendVoiceMessage(
  message: string,
  options: SendVoiceMessageOptions = {},
): Promise<VoiceMessageResult> {
  const { sessionKey = 'main', signal, onPartial, onEvent } = options

  const res = await fetch('/api/send-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, sessionKey }),
    signal,
  })

  if (!res.ok || !res.body) {
    let detail = `send failed (${res.status})`
    try {
      const body = (await res.json()) as { error?: string }
      if (body?.error) detail = body.error
    } catch {
      /* non-JSON error body */
    }
    throw new Error(detail)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let fullText = ''
  let resolvedSessionKey = sessionKey
  let errorMessage: string | null = null
  let done = false

  const handleFrame = (frame: string) => {
    const parsed = parseSseFrame(frame)
    if (!parsed) return
    const data = (parsed.data ?? {}) as Record<string, unknown>

    switch (parsed.event) {
      case 'started': {
        if (typeof data.sessionKey === 'string' && data.sessionKey.trim()) {
          resolvedSessionKey = data.sessionKey.trim()
        }
        onEvent?.({
          kind: 'started',
          runId: typeof data.runId === 'string' ? data.runId : undefined,
          sessionKey: resolvedSessionKey,
        })
        break
      }
      case 'chunk': {
        const text = typeof data.text === 'string' ? data.text : ''
        if (!text) break
        // fullReplace: server sent the whole body so far. Otherwise it's a delta.
        fullText = data.fullReplace === true ? text : fullText + text
        onPartial?.(fullText)
        break
      }
      case 'thinking': {
        const text = typeof data.text === 'string' ? data.text : ''
        if (text) onEvent?.({ kind: 'thinking', text })
        break
      }
      case 'tool': {
        onEvent?.({
          kind: 'tool',
          phase: typeof data.phase === 'string' ? data.phase : 'start',
          name: typeof data.name === 'string' ? data.name : 'tool',
          toolCallId:
            typeof data.toolCallId === 'string' ? data.toolCallId : undefined,
          args: data.args,
          result:
            typeof data.result === 'string'
              ? data.result
              : typeof data.preview === 'string'
                ? data.preview
                : undefined,
        })
        break
      }
      case 'heartbeat': {
        if (typeof data.activity === 'string' && data.activity.trim()) {
          onEvent?.({ kind: 'activity', text: data.activity.trim() })
        }
        break
      }
      case 'done': {
        onEvent?.({ kind: 'done' })
        done = true
        break
      }
      case 'error': {
        errorMessage =
          typeof data.message === 'string' ? data.message : 'Agent error'
        onEvent?.({ kind: 'error', message: errorMessage })
        done = true
        break
      }
      default:
        // hb_signal / message — irrelevant to speech and the agent log.
        break
    }
  }

  try {
    while (!done) {
      const { value, done: streamDone } = await reader.read()
      if (streamDone) break
      buffer += decoder.decode(value, { stream: true })
      // SSE frames are separated by a blank line.
      let sepIndex: number
      while ((sepIndex = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, sepIndex)
        buffer = buffer.slice(sepIndex + 2)
        handleFrame(frame)
        if (done) break
      }
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      /* already closed */
    }
  }

  if (errorMessage) throw new Error(errorMessage)
  return { text: fullText.trim(), sessionKey: resolvedSessionKey }
}
