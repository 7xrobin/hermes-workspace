import { useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowLeft01Icon,
  Calendar03Icon,
  Copy01Icon,
  RefreshIcon,
} from '@hugeicons/core-free-icons'
import type { SessionDay } from '@/server/hermes-sessions-reader'
import type {
  ClaudeRun,
  TimelineItem,
} from '@/server/hermes-sessions-timeline'
import type { SessionDetail } from '@/routes/api/hermes-sessions'
import { usePageTitle } from '@/hooks/use-page-title'

// ── Types come from /api/hermes-sessions ─────────────────────────────────────
type ListResponse = { days: Array<SessionDay>; checkedAt: number }

class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message)
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) {
    let code: string | null = null
    let msg = `sessions api ${res.status}`
    try {
      const body = (await res.json()) as { error?: string }
      if (body.error) {
        code = body.error
        msg += `: ${body.error}`
      }
    } catch {
      // keep the status-only message
    }
    throw new ApiError(msg, res.status, code)
  }
  return res.json() as Promise<T>
}

function isSchemaError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 503 && err.code === 'schema'
}

// ── Formatting ───────────────────────────────────────────────────────────────
const SOURCE_LABEL: Record<string, string> = {
  telegram: 'Telegram',
  cli: 'CLI',
  api_server: 'Workspace',
}

function sourceLabel(source: string | null): string {
  if (!source) return 'Unknown'
  return SOURCE_LABEL[source] ?? source
}

/** `2026-11-25` → `Tue 25 Nov` (local calendar day, no timezone shift). */
function dayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  if (!y || !m || !d) return day
  const date = new Date(y, m - 1, d)
  const weekday = date.toLocaleDateString('en-GB', { weekday: 'short' })
  const month = date.toLocaleDateString('en-GB', { month: 'short' })
  return `${weekday} ${d} ${month}`
}

function clock(epochSec: number): string {
  return new Date(epochSec * 1000).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  })
}

function durationMs(ms: number | undefined): string | null {
  if (typeof ms !== 'number') return null
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  return m < 60 ? `${m}m ${sec % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

const CARD =
  'rounded-xl border border-[var(--theme-border)] bg-[var(--theme-card)] p-4'

const SCHEMA_TEXT = 'Hermes changed its database — this page needs an update'

// ── Day list ─────────────────────────────────────────────────────────────────
function DayList({ onOpen }: { onOpen: (session: string, day: string) => void }) {
  const query = useQuery<ListResponse>({
    queryKey: ['ai-os', 'hermes-sessions'],
    queryFn: () => fetchJson<ListResponse>('/api/hermes-sessions'),
    staleTime: 30_000,
  })

  return (
    <>
      <Header
        subtitle="Hermes conversations, one row per session per day"
        onRefresh={() => query.refetch()}
        refreshing={query.isFetching}
      />
      {query.isLoading && <Placeholder text="Reading Hermes sessions…" />}
      {query.isError &&
        (isSchemaError(query.error) ? (
          <ErrorBox text={SCHEMA_TEXT} />
        ) : (
          <ErrorBox text={`Couldn’t load sessions: ${query.error.message}`} />
        ))}
      {query.data && query.data.days.length === 0 && (
        <Placeholder text="No Hermes sessions yet." />
      )}
      {query.data && query.data.days.length > 0 && (
        <div className="flex flex-col gap-2">
          {query.data.days.map((d) => (
            <button
              key={`${d.sessionId}:${d.day}`}
              type="button"
              onClick={() => onOpen(d.sessionId, d.day)}
              className={`${CARD} flex flex-wrap items-center gap-x-3 gap-y-1 text-left transition-colors hover:bg-[var(--theme-card2)]`}
            >
              <span className="text-sm font-semibold text-[var(--theme-text)]">
                {sourceLabel(d.source)} · {dayLabel(d.day)}
              </span>
              <span className="ml-auto text-[11px] text-[var(--theme-muted)]">
                {plural(d.userMessages, 'message')} ·{' '}
                {plural(d.claudeRuns, 'Claude Code run')}
              </span>
              <span className="w-full truncate text-xs text-[var(--theme-muted)]">
                {d.title ?? 'Untitled session'}
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  )
}

// ── Timeline pieces ──────────────────────────────────────────────────────────
function Expandable({
  text,
  lines,
  mono = false,
  label = 'Show all',
}: {
  text: string
  lines: number
  mono?: boolean
  label?: string
}) {
  const [open, setOpen] = useState(false)
  const all = text.split('\n')
  const clipped = all.length > lines
  const shown = open || !clipped ? text : all.slice(0, lines).join('\n')
  return (
    <div className="flex flex-col gap-1">
      <pre
        className={`whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--theme-text)] ${
          mono ? 'font-mono text-[11px]' : 'font-sans'
        }`}
      >
        {shown}
        {clipped && !open ? '\n…' : ''}
      </pre>
      {clipped && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="self-start text-[11px] font-medium text-[var(--theme-accent)] hover:underline"
        >
          {open ? 'Show less' : label}
        </button>
      )}
    </div>
  )
}

function UserBubble({ text, at }: { text: string; at: number }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-[var(--theme-accent-subtle)] px-3 py-2">
        <p className="whitespace-pre-wrap break-words text-sm text-[var(--theme-text)]">
          {text}
        </p>
        <p className="mt-1 text-right text-[10px] text-[var(--theme-muted)]">
          {clock(at)}
        </p>
      </div>
    </div>
  )
}

function Reply({ text, at }: { text: string; at: number }) {
  return (
    <div className="max-w-[90%]">
      <p className="whitespace-pre-wrap break-words text-sm text-[var(--theme-text)]">
        {text}
      </p>
      <p className="mt-1 text-[10px] text-[var(--theme-muted)]">{clock(at)}</p>
    </div>
  )
}

function ToolsLine({
  item,
}: {
  item: Extract<TimelineItem, { kind: 'tools' }>
}) {
  const [open, setOpen] = useState(false)
  const summary = Object.entries(item.byName)
    .map(([name, n]) => (n > 1 ? `${name} ×${n}` : name))
    .join(', ')
  return (
    <div className="text-[11px] text-[var(--theme-muted)]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="text-left hover:text-[var(--theme-text)]"
      >
        {open ? '▾' : '▸'} {clock(item.at)} · {plural(item.count, 'tool call')}:{' '}
        {summary}
      </button>
      {open && (
        <ul className="mt-1 flex flex-col gap-1 border-l border-[var(--theme-border)] pl-3">
          {item.calls.map((c, i) => (
            <li key={i} className="break-words font-mono">
              <span className="font-semibold">{c.name}</span>
              {c.command ? ` — ${c.command}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Notice({ item }: { item: Extract<TimelineItem, { kind: 'notice' }> }) {
  const firstLine = item.text.split('\n')[0] ?? item.text
  return (
    <p className="truncate text-[11px] text-[var(--theme-muted)]" title={item.text}>
      {clock(item.at)} · {firstLine}
    </p>
  )
}

const RUN_STATUS_STYLE: Record<ClaudeRun['status'], string> = {
  running: 'border-sky-300 bg-sky-100 text-sky-700',
  done: 'border-[var(--theme-border)] bg-[var(--theme-card2)] text-[var(--theme-success)]',
  failed: 'border-red-300 bg-red-100 text-red-700',
}

function RunBadge({ run }: { run: ClaudeRun }) {
  const label =
    run.status === 'running'
      ? 'running'
      : `${run.status}${typeof run.exitCode === 'number' ? ` · exit ${run.exitCode}` : ''}`
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] ${RUN_STATUS_STYLE[run.status]} ${
        run.status === 'running' ? 'animate-pulse' : ''
      }`}
    >
      {label}
    </span>
  )
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      aria-label="Copy session id"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1500)
        })
      }}
      className="inline-flex items-center gap-1 rounded-md border border-[var(--theme-border)] px-1.5 py-0.5 text-[10px] text-[var(--theme-muted)] hover:bg-[var(--theme-card2)]"
    >
      <HugeiconsIcon icon={Copy01Icon} size={12} />
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

function ClaudeRunCard({ run }: { run: ClaudeRun }) {
  const [showRaw, setShowRaw] = useState(false)
  const dur = durationMs(run.durationMs)
  return (
    <section className={`${CARD} flex flex-col gap-3`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-[var(--theme-text)]">
          Claude Code
        </h3>
        <RunBadge run={run} />
        <span className="text-[11px] text-[var(--theme-muted)]">
          {clock(run.startedAt)}
          {dur ? ` · ${dur}` : ''}
          {typeof run.costUsd === 'number' ? ` · $${run.costUsd.toFixed(2)}` : ''}
          {run.background ? ' · background' : ''}
        </span>
      </div>
      {run.repo && (
        <p className="break-all font-mono text-[11px] text-[var(--theme-muted)]">
          {run.repo}
        </p>
      )}

      <div className="flex flex-col gap-1">
        <span className="text-[10px] uppercase tracking-[0.1em] text-[var(--theme-muted)]">
          {run.taskIsCommand ? 'Task (command)' : 'Task'}
        </span>
        <Expandable text={run.task} lines={4} mono={run.taskIsCommand} />
      </div>

      <div className="flex flex-col gap-1 border-t border-[var(--theme-border)] pt-2">
        <span className="text-[10px] uppercase tracking-[0.1em] text-[var(--theme-muted)]">
          Answer
        </span>
        {run.answer ? (
          <Expandable text={run.answer} lines={12} />
        ) : (
          <p className="text-xs text-[var(--theme-muted)]">
            {run.status === 'running' ? 'Still running…' : 'No answer captured.'}
          </p>
        )}
        {run.rawOutput && run.rawOutput !== run.answer && (
          <>
            <button
              type="button"
              onClick={() => setShowRaw((v) => !v)}
              className="self-start text-[11px] font-medium text-[var(--theme-accent)] hover:underline"
            >
              {showRaw ? 'Hide raw output' : 'Show raw output'}
            </button>
            {showRaw && (
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--theme-card2)] p-3 font-mono text-[11px] text-[var(--theme-text)]">
                {run.rawOutput}
              </pre>
            )}
          </>
        )}
      </div>

      {run.claudeSessionId && (
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--theme-border)] pt-2 text-[11px] text-[var(--theme-muted)]">
          <span className="break-all font-mono">{run.claudeSessionId}</span>
          <CopyButton text={run.claudeSessionId} />
          <span className="w-full font-mono">
            claude --resume {run.claudeSessionId}
          </span>
        </div>
      )}
    </section>
  )
}

function TimelineEntry({ item }: { item: TimelineItem }) {
  switch (item.kind) {
    case 'user':
      return <UserBubble text={item.text} at={item.at} />
    case 'reply':
      return <Reply text={item.text} at={item.at} />
    case 'tools':
      return <ToolsLine item={item} />
    case 'notice':
      return <Notice item={item} />
    case 'claude-run':
      return <ClaudeRunCard run={item} />
    default:
      return null
  }
}

// ── One session-day ──────────────────────────────────────────────────────────
function DayView({
  session,
  day,
  onBack,
}: {
  session: string
  day: string
  onBack: () => void
}) {
  const query = useQuery<SessionDetail>({
    queryKey: ['ai-os', 'hermes-sessions', session, day],
    queryFn: () =>
      fetchJson<SessionDetail>(
        `/api/hermes-sessions?session=${encodeURIComponent(session)}&day=${encodeURIComponent(day)}`,
      ),
    staleTime: 15_000,
    // Only today's conversation can still grow; past days never poll.
    refetchInterval: (q) => (q.state.data?.isToday ? 30_000 : false),
  })
  const detail = query.data

  return (
    <>
      <Header
        title={`${sourceLabel(detail?.session.source ?? null)} · ${dayLabel(day)}`}
        subtitle={detail?.session.title ?? session}
        onRefresh={() => query.refetch()}
        refreshing={query.isFetching}
        onBack={onBack}
      />
      {query.isLoading && <Placeholder text="Reading the conversation…" />}
      {query.isError &&
        (isSchemaError(query.error) ? (
          <ErrorBox text={SCHEMA_TEXT} />
        ) : query.error instanceof ApiError && query.error.status === 404 ? (
          <Placeholder text="No messages for this session on this day." />
        ) : (
          <ErrorBox text={`Couldn’t load ${day}: ${query.error.message}`} />
        ))}
      {detail && (
        <>
          {detail.isToday && (
            <p className="text-[11px] text-[var(--theme-muted)]">
              Today — refreshes every 30s.
            </p>
          )}
          <div className="flex flex-col gap-3">
            {detail.items.map((item) => (
              <TimelineEntry key={`${item.kind}:${item.id}`} item={item} />
            ))}
          </div>
        </>
      )}
    </>
  )
}

// ── Shared chrome ────────────────────────────────────────────────────────────
function Header({
  title = 'Sessions',
  subtitle,
  onRefresh,
  refreshing,
  onBack,
}: {
  title?: string
  subtitle: string
  onRefresh: () => void
  refreshing: boolean
  onBack?: () => void
}) {
  return (
    <div className="flex items-center gap-3">
      {onBack ? (
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to all sessions"
          className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--theme-accent-subtle)] text-[var(--theme-accent)] hover:opacity-80"
        >
          <HugeiconsIcon icon={ArrowLeft01Icon} size={22} />
        </button>
      ) : (
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--theme-accent-subtle)] text-[var(--theme-accent)]">
          <HugeiconsIcon icon={Calendar03Icon} size={22} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-lg font-semibold text-[var(--theme-text)]">
          {title}
        </h1>
        <p className="truncate text-xs text-[var(--theme-muted)]">{subtitle}</p>
      </div>
      <button
        type="button"
        onClick={onRefresh}
        disabled={refreshing}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card)] px-3 py-1.5 text-xs font-medium text-[var(--theme-text)] transition-colors hover:bg-[var(--theme-card2)] disabled:opacity-50"
      >
        <HugeiconsIcon
          icon={RefreshIcon}
          size={14}
          className={refreshing ? 'animate-spin' : ''}
        />
        Refresh
      </button>
    </div>
  )
}

function Placeholder({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--theme-border)] px-4 py-10 text-center text-sm text-[var(--theme-muted)]">
      {text}
    </div>
  )
}

function ErrorBox({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-red-300 bg-red-100 px-4 py-4 text-sm font-medium text-red-700">
      {text}
    </div>
  )
}

export function SessionsScreen() {
  usePageTitle('Sessions')
  const navigate = useNavigate()
  const { session, day } = useSearch({ from: '/sessions' })

  return (
    <div className="h-full overflow-y-auto bg-[var(--theme-bg)] px-4 py-6 sm:px-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        {session && day ? (
          <DayView
            session={session}
            day={day}
            onBack={() => void navigate({ to: '/sessions', search: {} })}
          />
        ) : (
          <DayList
            onOpen={(s, d) =>
              void navigate({ to: '/sessions', search: { session: s, day: d } })
            }
          />
        )}
      </div>
    </div>
  )
}
