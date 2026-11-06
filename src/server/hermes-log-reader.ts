import { existsSync, statSync, openSync, readSync, closeSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Reads the tail of the Hermes log files and merges them into one ordered
 * stream, tagging the lines that reveal what the agent is actually doing —
 * tool calls, subagent/delegation dispatch, kanban writes, Claude Code
 * hand-offs and model fallbacks.
 *
 * Only the tail is read (never the whole file): agent.log routinely runs to
 * multiple MB and these files are appended to constantly.
 */

const HERMES_HOME = process.env.HERMES_HOME || join(homedir(), '.hermes')
const AI_OS_LOGS = join(homedir(), 'Dev', 'AI-OS', 'ops', 'logs')

export type HermesLogSource = {
  id: string
  label: string
  path: string
}

export const HERMES_LOG_SOURCES: Array<HermesLogSource> = [
  { id: 'agent', label: 'agent', path: join(HERMES_HOME, 'logs', 'agent.log') },
  { id: 'errors', label: 'errors', path: join(HERMES_HOME, 'logs', 'errors.log') },
  { id: 'gateway', label: 'gateway', path: join(AI_OS_LOGS, 'gateway.log') },
  { id: 'workspace', label: 'workspace', path: join(AI_OS_LOGS, 'workspace.log') },
]

export type HermesLogKind =
  | 'tool'
  | 'agent-call'
  | 'kanban'
  | 'claude-code'
  | 'model'
  | 'error'
  | 'warning'
  | 'plain'

export type HermesLogLine = {
  source: string
  ts: string | null
  kind: HermesLogKind
  level: string | null
  /** Tool or subagent name when we could identify one — drives the UI chips. */
  subject: string | null
  text: string
}

// 2026-07-22 15:21:45,591 WARNING [main] agent.conversation_loop: ...
const TS_RE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:,\d+)?\s+([A-Z]+)?/
const TOOL_DONE_RE = /tool\s+([a-zA-Z0-9_.-]+)\s+completed/i
const TOOL_ERR_RE = /Tool\s+([a-zA-Z0-9_.-]+)\s+returned error/i
const DELEGATION_RE = /(subagent|delegat\w*|spawn\w*|dispatch\w*|worker)/i
const KANBAN_RE = /kanban[_.]?([a-z]+)?/i
const CLAUDE_CODE_RE = /claude\s+-p|claude-code|claude_code/i
const MODEL_RE = /(switching to fallback|Fallback activated|model=|provider=)/i

/**
 * Stack-trace continuations ("    at async Object.list (/path/to/kanban-x.ts)")
 * are not agent activity, but their file paths match every keyword we look for.
 * Strip them before classifying or they drown out the real events.
 */
function isStackTraceLine(text: string): boolean {
  return /^\s+at\s/.test(text) || /^\s+File "/.test(text)
}

/** Only treat a keyword hit as real when it isn't just part of a file path. */
function outsidePath(text: string, re: RegExp): boolean {
  return re.test(text.replace(/[\w./-]*\/[\w./-]+/g, ' '))
}

function classify(text: string): { kind: HermesLogKind; subject: string | null } {
  const toolDone = text.match(TOOL_DONE_RE) || text.match(TOOL_ERR_RE)
  if (toolDone) {
    const name = toolDone[1]
    if (CLAUDE_CODE_RE.test(text)) return { kind: 'claude-code', subject: name }
    if (/^kanban/i.test(name)) return { kind: 'kanban', subject: name }
    return { kind: 'tool', subject: name }
  }
  if (outsidePath(text, CLAUDE_CODE_RE)) return { kind: 'claude-code', subject: 'claude' }
  if (outsidePath(text, DELEGATION_RE)) {
    const m = text.match(/([a-z0-9_-]+)\s*(?:worker|subagent)/i)
    return { kind: 'agent-call', subject: m ? m[1] : null }
  }
  if (outsidePath(text, KANBAN_RE)) {
    const m = text.match(/(kanban_[a-z]+)/i)
    return { kind: 'kanban', subject: m ? m[1] : 'kanban' }
  }
  if (MODEL_RE.test(text)) {
    const m = text.match(/model=([^\s]+)/)
    return { kind: 'model', subject: m ? m[1] : null }
  }
  return { kind: 'plain', subject: null }
}

/** Read at most `maxBytes` from the end of a file without loading the whole thing. */
function readTail(path: string, maxBytes: number): string {
  if (!existsSync(path)) return ''
  const size = statSync(path).size
  const start = Math.max(0, size - maxBytes)
  const length = size - start
  if (length <= 0) return ''
  const fd = openSync(path, 'r')
  try {
    const buf = Buffer.allocUnsafe(length)
    readSync(fd, buf, 0, length, start)
    // Drop a leading partial line when we started mid-file.
    const text = buf.toString('utf-8')
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text
  } finally {
    closeSync(fd)
  }
}

export type ReadHermesLogsOptions = {
  /** Max lines returned after merging + filtering. */
  limit?: number
  /** Restrict to these source ids. Empty/undefined = all sources. */
  sources?: Array<string>
  /** Restrict to these kinds. Empty/undefined = all kinds. */
  kinds?: Array<HermesLogKind>
  /** Case-insensitive substring filter. */
  search?: string
  /** Bytes to tail per file. */
  tailBytes?: number
}

export function readHermesLogs(options: ReadHermesLogsOptions = {}): {
  lines: Array<HermesLogLine>
  sources: Array<HermesLogSource & { exists: boolean; size: number }>
} {
  const { limit = 500, sources, kinds, search, tailBytes = 256 * 1024 } = options

  const wanted = HERMES_LOG_SOURCES.filter(
    (s) => !sources || sources.length === 0 || sources.includes(s.id),
  )

  const collected: Array<HermesLogLine> = []
  for (const source of wanted) {
    const raw = readTail(source.path, tailBytes)
    if (!raw) continue
    for (const line of raw.split('\n')) {
      const text = line.replace(/\s+$/, '')
      if (!text.trim()) continue
      if (isStackTraceLine(text)) continue
      const m = text.match(TS_RE)
      const { kind, subject } = classify(text)
      collected.push({
        source: source.id,
        ts: m ? m[1] : null,
        level: m && m[2] ? m[2] : null,
        kind: kind === 'plain' && /ERROR|Traceback/.test(text)
          ? 'error'
          : kind === 'plain' && /WARNING/.test(text)
            ? 'warning'
            : kind,
        subject,
        text,
      })
    }
  }

  let lines = collected
  if (kinds && kinds.length > 0) lines = lines.filter((l) => kinds.includes(l.kind))
  if (search && search.trim()) {
    const needle = search.trim().toLowerCase()
    lines = lines.filter((l) => l.text.toLowerCase().includes(needle))
  }

  // Timestamped lines sort chronologically and are the ones worth showing.
  // Untimestamped output (ASCII banners, wrapped tracebacks) has no ordering
  // key, so it gets a small reserved slice at the end instead of being mixed
  // in — otherwise a single burst of banner text fills the whole window and
  // hides the actual agent activity.
  const dated = lines
    .filter((l) => l.ts)
    .sort((a, b) => (a.ts! < b.ts! ? -1 : a.ts! > b.ts! ? 1 : 0))
  const undated = lines.filter((l) => !l.ts)
  const undatedBudget = Math.min(undated.length, Math.floor(limit * 0.1))
  const datedBudget = limit - undatedBudget

  return {
    lines: [...dated.slice(-datedBudget), ...undated.slice(-undatedBudget)],
    sources: HERMES_LOG_SOURCES.map((s) => ({
      ...s,
      exists: existsSync(s.path),
      size: existsSync(s.path) ? statSync(s.path).size : 0,
    })),
  }
}
