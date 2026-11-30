/**
 * Turns Hermes `messages` rows (from ~/.hermes/state.db) into a day timeline:
 * user messages, assistant replies, folded runs of tool calls, background
 * notices, and one card per Claude Code run (`claude -p …`).
 *
 * Pure: no I/O, never throws on unknown shapes — anything it cannot parse
 * falls back to the raw text.
 */

/** One `messages` row, strings as stored. `toolCalls` is the raw JSON text. */
export type RawMessage = {
  id: number
  role: string
  content: string | null
  toolCallId: string | null
  toolCalls: string | null
  toolName: string | null
  /** Epoch seconds. */
  timestamp: number
}

export type ToolCallSummary = { name: string; command?: string }

export type ClaudeRunStatus = 'running' | 'done' | 'failed'

export type ClaudeRun = {
  kind: 'claude-run'
  id: number
  at: number
  callId: string
  /** Epoch seconds of the call. */
  startedAt: number
  repo: string | null
  background: boolean
  procId?: string
  status: ClaudeRunStatus
  exitCode?: number
  durationMs?: number
  costUsd?: number
  /** The prompt, or the whole command when the prompt is not in it. */
  task: string
  taskIsCommand: boolean
  answer?: string
  rawOutput?: string
  claudeSessionId?: string
}

export type TimelineItem =
  | { kind: 'user'; id: number; at: number; text: string }
  | { kind: 'reply'; id: number; at: number; text: string }
  | {
      kind: 'tools'
      id: number
      at: number
      count: number
      byName: Record<string, number>
      calls: Array<ToolCallSummary>
    }
  | {
      kind: 'notice'
      id: number
      at: number
      procId: string | null
      exitCode?: number
      text: string
    }
  | ClaudeRun

const CLAUDE_RE = /\bclaude\s+(-p|--print)\b/
const NOTICE_PREFIX = '[IMPORTANT: Background process'
const NOTICE_RE =
  /^\[IMPORTANT: Background process (proc_[0-9A-Za-z]+) (?:completed normally|exited|[^(]*?)\s*\(exit code (-?\d+)\)/
const UNFINISHED_PROCESS_STATUSES = new Set(['running', 'timeout', 'not_found'])

type ParsedCall = {
  id: string
  name: string
  args: Record<string, unknown>
}

type Resolution = {
  output: string | null
  exitCode?: number
  failedHint: boolean
  at: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function tryJson(text: string | null | undefined): unknown {
  if (typeof text !== 'string') return undefined
  try {
    return JSON.parse(text)
  } catch {
    // Hermes may append text after a tool result's JSON
    // (e.g. "[Subdirectory context discovered: …]", message 2103).
    const head = leadingJson(text)
    if (head === null) return undefined
    try {
      return JSON.parse(head)
    } catch {
      return undefined
    }
  }
}

/** The JSON object or array at the start of `text`, without what follows. */
function leadingJson(text: string): string | null {
  const start = text.search(/\S/)
  if (start < 0 || (text[start] !== '{' && text[start] !== '[')) return null
  let depth = 0
  let inString = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === '\\') i++
      else if (ch === '"') inString = false
    } else if (ch === '"') inString = true
    else if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    if (Number.isFinite(n)) return n
  }
  return undefined
}

function parseToolCalls(raw: string | null): Array<ParsedCall> {
  const list = tryJson(raw)
  if (!Array.isArray(list)) return []
  const calls: Array<ParsedCall> = []
  for (const entry of list) {
    const rec = asRecord(entry)
    if (!rec) continue
    const fn = asRecord(rec.function)
    const name = typeof fn?.name === 'string' ? fn.name : 'unknown'
    let args: Record<string, unknown> = {}
    const rawArgs = fn?.arguments
    if (typeof rawArgs === 'string') args = asRecord(tryJson(rawArgs)) ?? {}
    else args = asRecord(rawArgs) ?? {}
    const id =
      typeof rec.id === 'string'
        ? rec.id
        : typeof rec.call_id === 'string'
          ? rec.call_id
          : ''
    calls.push({ id, name, args })
  }
  return calls
}

function isNotice(msg: RawMessage): boolean {
  return (
    msg.role === 'user' &&
    typeof msg.content === 'string' &&
    msg.content.startsWith(NOTICE_PREFIX)
  )
}

function parseNotice(content: string): {
  procId: string | null
  exitCode?: number
  output: string | null
} {
  const m = NOTICE_RE.exec(content)
  const procMatch = /Background process (proc_[0-9A-Za-z]+)/.exec(content)
  let output: string | null = null
  const idx = content.indexOf('\nOutput:\n')
  if (idx >= 0) {
    output = content.slice(idx + '\nOutput:\n'.length).replace(/\s*\]\s*$/, '')
  }
  return {
    procId: m?.[1] ?? procMatch?.[1] ?? null,
    exitCode: m ? Number(m[2]) : undefined,
    output,
  }
}

/** Basename of the path in a leading `cd <path> &&`, else null. */
function repoFromCommand(command: string): string | null {
  const m = /^\s*cd\s+("([^"]+)"|'([^']+)'|(\S+))\s*&&/.exec(command)
  const path = m?.[2] ?? m?.[3] ?? m?.[4]
  if (!path) return null
  const parts = path.replace(/\/+$/, '').split('/')
  return parts[parts.length - 1] || null
}

/** The prompt after `-p`/`--print` when it is written inline, else null. */
function inlinePrompt(command: string): string | null {
  const m = /\bclaude\s+(?:-p|--print)\s+/.exec(command)
  if (!m) return null
  const rest = command.slice(m.index + m[0].length)
  const quote = rest[0]
  if (quote === "'") {
    // Shell single quotes; `'\''` continues the same word.
    let out = ''
    let i = 1
    while (i < rest.length) {
      const end = rest.indexOf("'", i)
      if (end < 0) return null
      out += rest.slice(i, end)
      if (rest.startsWith("'\\''", end)) {
        out += "'"
        i = end + 4
        continue
      }
      return out
    }
    return null
  }
  if (quote === '"') {
    let out = ''
    for (let i = 1; i < rest.length; i++) {
      const ch = rest[i]
      if (ch === '\\' && i + 1 < rest.length) {
        out += rest[i + 1]
        i++
        continue
      }
      if (ch === '"') return /^\$\{?\w+\}?$/.test(out) ? null : out
      out += ch
    }
    return null
  }
  const word = /^\S+/.exec(rest)?.[0]
  if (!word || word.startsWith('-') || word.startsWith('$')) return null
  return word
}

function sessionIdFromCommand(command: string): string | undefined {
  return /--(?:session-id|resume)[\s=]+["']?([0-9a-fA-F-]{8,})/.exec(
    command,
  )?.[1]
}

/** Claude Code's `--output-format json` result object, if the output holds one. */
function parseClaudeJson(output: string): Record<string, unknown> | null {
  const trimmed = output.trim()
  const whole = asRecord(tryJson(trimmed))
  if (whole && 'result' in whole) return whole
  // Shell noise (e.g. zsh warnings) may precede the JSON line.
  const lines = trimmed.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (!line.startsWith('{')) continue
    const rec = asRecord(tryJson(line))
    if (rec && 'result' in rec) return rec
  }
  return null
}

type Lookup = {
  /** tool rows by tool_call_id */
  toolResults: Map<string, RawMessage>
  /** process call ids → proc id */
  processCalls: Map<string, string>
  /** messages, sorted, day first then later */
  all: Array<RawMessage>
}

function buildLookup(day: Array<RawMessage>, later: Array<RawMessage>): Lookup {
  const toolResults = new Map<string, RawMessage>()
  const processCalls = new Map<string, string>()
  const all = [...day, ...later]
  for (const msg of all) {
    if (
      msg.role === 'tool' &&
      msg.toolCallId &&
      !toolResults.has(msg.toolCallId)
    ) {
      toolResults.set(msg.toolCallId, msg)
    }
    if (msg.role === 'assistant' && msg.toolCalls) {
      for (const call of parseToolCalls(msg.toolCalls)) {
        if (call.name !== 'process') continue
        const sid = call.args.session_id
        if (call.id && typeof sid === 'string') processCalls.set(call.id, sid)
      }
    }
  }
  return { toolResults, processCalls, all }
}

function isBackgroundStart(rec: Record<string, unknown> | null): boolean {
  return (
    !!rec &&
    typeof rec.session_id === 'string' &&
    rec.session_id.startsWith('proc_') &&
    (rec.output === 'Background process started' || 'notify_on_complete' in rec)
  )
}

function resolveBackground(
  procId: string,
  after: number,
  lookup: Lookup,
): Resolution | null {
  let processHit: Resolution | null = null
  let noticeHit: Resolution | null = null
  for (const msg of lookup.all) {
    if (msg.timestamp < after) continue
    if (msg.role === 'tool' && msg.toolCallId) {
      if (lookup.processCalls.get(msg.toolCallId) !== procId) continue
      const rec = asRecord(tryJson(msg.content))
      if (!rec) continue
      const status = typeof rec.status === 'string' ? rec.status : ''
      if (UNFINISHED_PROCESS_STATUSES.has(status)) continue
      const output =
        typeof rec.output === 'string'
          ? rec.output
          : typeof rec.output_preview === 'string'
            ? rec.output_preview
            : null
      // Latest wins.
      processHit = {
        output,
        exitCode: asNumber(rec.exit_code),
        failedHint: status === 'killed',
        at: msg.timestamp,
      }
    } else if (!noticeHit && isNotice(msg)) {
      const notice = parseNotice(msg.content ?? '')
      if (notice.procId !== procId) continue
      noticeHit = {
        output: notice.output,
        exitCode: notice.exitCode,
        failedHint: false,
        at: msg.timestamp,
      }
    }
  }
  if (processHit) {
    // A `process log` may carry no exit code; the notice does.
    if (
      processHit.exitCode === undefined &&
      noticeHit?.exitCode !== undefined
    ) {
      processHit.exitCode = noticeHit.exitCode
    }
    return processHit
  }
  return noticeHit
}

function buildRun(
  msg: RawMessage,
  call: ParsedCall,
  command: string,
  lookup: Lookup,
): ClaudeRun {
  const prompt = inlinePrompt(command)
  const workdir =
    typeof call.args.workdir === 'string' ? call.args.workdir : null
  const run: ClaudeRun = {
    kind: 'claude-run',
    id: msg.id,
    at: msg.timestamp,
    callId: call.id,
    startedAt: msg.timestamp,
    repo:
      repoFromCommand(command) ??
      (workdir ? repoFromCommand(`cd ${workdir} &&`) : null),
    background: call.args.background === true,
    status: 'running',
    task: prompt ?? command,
    taskIsCommand: prompt === null,
  }

  let resolution: Resolution | null = null
  const direct = call.id ? lookup.toolResults.get(call.id) : undefined
  const directRec = direct ? asRecord(tryJson(direct.content)) : null

  if (isBackgroundStart(directRec)) {
    run.background = true
    run.procId = directRec!.session_id as string
    resolution = resolveBackground(run.procId, msg.timestamp, lookup)
  } else if (direct && !run.background) {
    resolution = {
      output:
        typeof directRec?.output === 'string'
          ? directRec.output
          : directRec
            ? null
            : (direct.content ?? null),
      exitCode: asNumber(directRec?.exit_code),
      failedHint:
        typeof directRec?.error === 'string' && directRec.error !== '',
      at: direct.timestamp,
    }
  }

  const fallbackSession = sessionIdFromCommand(command)
  if (fallbackSession) run.claudeSessionId = fallbackSession
  if (!resolution) return run

  run.exitCode = resolution.exitCode
  const output = resolution.output ?? ''
  const json = output ? parseClaudeJson(output) : null
  let isError = false
  if (json) {
    if (typeof json.result === 'string') run.answer = json.result
    else run.rawOutput = output
    const cost = asNumber(json.total_cost_usd)
    if (cost !== undefined) run.costUsd = cost
    const dur = asNumber(json.duration_ms)
    if (dur !== undefined) run.durationMs = dur
    if (typeof json.session_id === 'string' && json.session_id) {
      run.claudeSessionId = json.session_id
    }
    isError = json.is_error === true
  } else if (output) {
    run.rawOutput = output
  }
  if (run.durationMs === undefined) {
    run.durationMs = Math.max(
      0,
      Math.round((resolution.at - msg.timestamp) * 1000),
    )
  }
  const badExit = run.exitCode !== undefined && run.exitCode !== 0
  run.status = badExit || isError || resolution.failedHint ? 'failed' : 'done'
  return run
}

function byTime(a: RawMessage, b: RawMessage): number {
  return a.timestamp - b.timestamp || a.id - b.id
}

export function buildTimeline(
  dayMessages: Array<RawMessage>,
  laterMessages: Array<RawMessage> = [],
): Array<TimelineItem> {
  const day = [...dayMessages].sort(byTime)
  const later = [...laterMessages].sort(byTime)
  const lookup = buildLookup(day, later)
  const items: Array<TimelineItem> = []
  let group: Extract<TimelineItem, { kind: 'tools' }> | null = null

  const flush = () => {
    if (group) items.push(group)
    group = null
  }

  for (const msg of day) {
    if (msg.role === 'tool') continue
    const text = typeof msg.content === 'string' ? msg.content : ''

    if (isNotice(msg)) {
      flush()
      const notice = parseNotice(text)
      items.push({
        kind: 'notice',
        id: msg.id,
        at: msg.timestamp,
        procId: notice.procId,
        exitCode: notice.exitCode,
        text: text.split('\n')[0].replace(/^\[/, '').trim(),
      })
      continue
    }

    if (msg.role === 'user') {
      if (!text.trim()) continue
      flush()
      items.push({ kind: 'user', id: msg.id, at: msg.timestamp, text })
      continue
    }

    if (msg.role !== 'assistant') continue

    if (text.trim()) {
      flush()
      items.push({ kind: 'reply', id: msg.id, at: msg.timestamp, text })
    }

    for (const call of parseToolCalls(msg.toolCalls)) {
      const command =
        typeof call.args.command === 'string' ? call.args.command : undefined
      if (call.name === 'terminal' && command && CLAUDE_RE.test(command)) {
        flush()
        items.push(buildRun(msg, call, command, lookup))
        continue
      }
      if (!group) {
        group = {
          kind: 'tools',
          id: msg.id,
          at: msg.timestamp,
          count: 0,
          byName: {},
          calls: [],
        }
      }
      group.count++
      group.byName[call.name] = (group.byName[call.name] ?? 0) + 1
      group.calls.push(
        command !== undefined
          ? { name: call.name, command }
          : { name: call.name },
      )
    }
  }
  flush()

  // Notices that belong to a card on this day are absorbed into it.
  const cardProcs = new Set<string>()
  for (const item of items) {
    if (item.kind === 'claude-run' && item.procId) cardProcs.add(item.procId)
  }
  return items.filter(
    (item) =>
      !(item.kind === 'notice' && item.procId && cardProcs.has(item.procId)),
  )
}
