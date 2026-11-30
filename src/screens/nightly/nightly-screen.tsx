import { useNavigate, useSearch } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Alert02Icon,
  ArrowLeft01Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Moon02Icon,
  RefreshIcon,
} from '@hugeicons/core-free-icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Components } from 'react-markdown'
import { usePageTitle } from '@/hooks/use-page-title'

// ── Types mirror /api/nightly ────────────────────────────────────────────────
type RepoSummary = {
  repo: string
  outcome: string | null
  commits: number | null
  needsYou: number | null
  guardOk: boolean | null
}
type NightSummary = {
  date: string
  status: string
  dry: boolean
  repos: Array<RepoSummary>
}
type ListResponse = {
  root: string
  enabled: boolean
  nights: Array<NightSummary>
  checkedAt: number
}
type GuardRef = { ref: string; before: string; after: string }
type RepoDetail = {
  repo: string
  base?: string | null
  baseSource?: string | null
  branch?: string | null
  outcome?: string | null
  skipReason?: string | null
  startSha?: string | null
  endSha?: string | null
  commits?: number | null
  exitCode?: number | null
  durationSec?: number | null
  fetchOk?: boolean | null
  aheadOrigin?: number | null
  behindOrigin?: number | null
  reportPresent?: boolean | null
  needsYou?: number | null
  worktreeDirty?: number | null
  worktreeRemoved?: boolean | null
  guard?: { ok?: boolean; refs?: Array<GuardRef> } | null
  report: string | null
  reportPath: string
  logPath: string
}
type NightDetail = {
  date: string
  status: string
  dir: string
  run: {
    startedAt?: string
    finishedAt?: string | null
    dry?: boolean
    notify?: { ok?: boolean; attempts?: number; subject?: string } | null
  } | null
  repos: Array<RepoDetail>
}
type DetailResponse = { root: string; night: NightDetail }

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) {
    let msg = `nightly api ${res.status}`
    try {
      const body = (await res.json()) as { error?: string }
      if (body.error) msg += `: ${body.error}`
    } catch {
      // keep the status-only message
    }
    throw new Error(msg)
  }
  return res.json() as Promise<T>
}

// ── Small pieces ─────────────────────────────────────────────────────────────
const STATUS_STYLE: Record<string, string> = {
  ok: 'border-[var(--theme-border)] bg-[var(--theme-card2)] text-[var(--theme-success)]',
  partial: 'border-amber-300 bg-amber-100 text-amber-700',
  running: 'border-sky-300 bg-sky-100 text-sky-700',
  guard_failed: 'border-red-300 bg-red-100 text-red-700',
  crashed: 'border-red-300 bg-red-100 text-red-700',
  unreadable:
    'border-[var(--theme-border)] bg-[var(--theme-card2)] text-[var(--theme-muted)]',
}

function StatusBadge({ status }: { status: string }) {
  const label = status === 'running' ? 'in progress' : status.replace('_', ' ')
  const icon =
    status === 'ok'
      ? CheckmarkCircle02Icon
      : status === 'running'
        ? Clock01Icon
        : Alert02Icon
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] ${
        STATUS_STYLE[status] ?? STATUS_STYLE.unreadable
      }`}
    >
      <HugeiconsIcon
        icon={icon}
        size={12}
        className={status === 'running' ? 'animate-pulse' : ''}
      />
      {label}
    </span>
  )
}

function DryBadge() {
  return (
    <span className="rounded-full border border-[var(--theme-border)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--theme-muted)]">
      dry run
    </span>
  )
}

function fmt(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'boolean') return v ? 'yes' : 'no'
  return String(v)
}

function shortSha(v: string | null | undefined): string {
  return v ? v.slice(0, 8) : '—'
}

function duration(sec: number | null | undefined): string {
  if (typeof sec !== 'number') return '—'
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  return m < 60 ? `${m}m ${sec % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`
}

const MD_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mb-2 mt-4 text-base font-semibold">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-2 mt-4 text-sm font-semibold">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-1 mt-3 text-sm font-medium">{children}</h3>
  ),
  p: ({ children }) => <p className="my-2">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal pl-5">{children}</ol>,
  a: ({ children, href }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-[var(--theme-accent)] underline"
    >
      {children}
    </a>
  ),
  code: ({ children }) => (
    <code className="rounded bg-[var(--theme-card2)] px-1 py-0.5 font-mono text-[11px]">
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="my-2 overflow-x-auto rounded-lg bg-[var(--theme-card2)] p-3 text-[11px]">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-[11px]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-[var(--theme-border)] px-2 py-1 text-left">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border border-[var(--theme-border)] px-2 py-1">
      {children}
    </td>
  ),
}

const CARD =
  'rounded-xl border border-[var(--theme-border)] bg-[var(--theme-card)] p-4'

// ── On/off switch ────────────────────────────────────────────────────────────
function NightlySwitch({ enabled }: { enabled: boolean | undefined }) {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: async (next: boolean) => {
      const res = await fetch('/api/nightly', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      })
      if (!res.ok) throw new Error(`nightly api ${res.status}`)
      return (await res.json()) as { enabled: boolean }
    },
    onSuccess: ({ enabled: next }) => {
      queryClient.setQueryData<ListResponse>(['ai-os', 'nightly'], (old) =>
        old ? { ...old, enabled: next } : old,
      )
    },
  })
  const on = enabled === true

  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={enabled === undefined || mutation.isPending}
      onClick={() => mutation.mutate(!on)}
      title={
        mutation.isError
          ? `Couldn’t switch: ${mutation.error.message}`
          : on
            ? 'The 02:00 run is on. Click to switch it off.'
            : 'The 02:00 run is off. Click to switch it on.'
      }
      className="inline-flex items-center gap-2 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card)] px-3 py-1.5 text-xs font-medium text-[var(--theme-text)] transition-colors hover:bg-[var(--theme-card2)] disabled:opacity-50"
    >
      <span
        className={`relative inline-block h-4 w-7 rounded-full transition-colors ${
          on ? 'bg-[var(--theme-success)]' : 'bg-[var(--theme-border)]'
        }`}
      >
        <span
          className={`absolute top-0.5 size-3 rounded-full bg-white transition-all ${
            on ? 'left-3.5' : 'left-0.5'
          }`}
        />
      </span>
      {mutation.isError ? 'Error' : on ? 'Nightly on' : 'Nightly off'}
    </button>
  )
}

// ── Night list ───────────────────────────────────────────────────────────────
function NightList({ onOpen }: { onOpen: (date: string) => void }) {
  const query = useQuery<ListResponse>({
    queryKey: ['ai-os', 'nightly'],
    queryFn: () => fetchJson<ListResponse>('/api/nightly'),
    staleTime: 30_000,
  })

  return (
    <>
      <Header
        subtitle={`${query.data?.root ?? '~/Dev/AI-OS/ops/logs/nightly'} · Kyron nightly autopilot`}
        onRefresh={() => query.refetch()}
        refreshing={query.isFetching}
        actions={<NightlySwitch enabled={query.data?.enabled} />}
      />
      {query.data && !query.data.enabled && (
        <div className="rounded-xl border border-amber-300 bg-amber-100 px-4 py-3 text-sm text-amber-700">
          Nightly is switched off. The 02:00 job starts and exits at once
          until you switch it back on.
        </div>
      )}
      {query.isLoading && <Placeholder text="Reading nightly runs…" />}
      {query.isError && (
        <ErrorBox text={`Couldn’t load nights: ${query.error.message}`} />
      )}
      {query.data && query.data.nights.length === 0 && (
        <Placeholder text="No nights yet." />
      )}
      {query.data && query.data.nights.length > 0 && (
        <div className="flex flex-col gap-2">
          {query.data.nights.map((n) => {
            const commits = n.repos.reduce((s, r) => s + (r.commits ?? 0), 0)
            const needs = n.repos.reduce((s, r) => s + (r.needsYou ?? 0), 0)
            const guardFailed = n.repos.some((r) => r.guardOk === false)
            return (
              <button
                key={n.date}
                type="button"
                onClick={() => onOpen(n.date)}
                className={`${CARD} flex flex-wrap items-center gap-3 text-left transition-colors hover:bg-[var(--theme-card2)]`}
              >
                <span className="font-mono text-sm font-semibold text-[var(--theme-text)]">
                  {n.date}
                </span>
                <StatusBadge status={n.status} />
                {n.dry && <DryBadge />}
                {guardFailed && (
                  <span className="text-[11px] font-semibold text-red-600">
                    guard failed
                  </span>
                )}
                <span className="ml-auto text-[11px] text-[var(--theme-muted)]">
                  {n.repos.length} repo{n.repos.length === 1 ? '' : 's'} ·{' '}
                  {commits} commit{commits === 1 ? '' : 's'} · {needs} need
                  {needs === 1 ? 's' : ''} you
                </span>
                {n.repos.length > 0 && (
                  <span className="w-full text-[11px] text-[var(--theme-muted)]">
                    {n.repos
                      .map((r) => `${r.repo}: ${r.outcome ?? '?'}`)
                      .join(' · ')}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}
    </>
  )
}

// ── One night ────────────────────────────────────────────────────────────────
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-[10px] uppercase tracking-[0.1em] text-[var(--theme-muted)]">
        {label}
      </span>
      <span className="font-mono text-xs text-[var(--theme-text)]">
        {value}
      </span>
    </div>
  )
}

function RepoCard({ repo }: { repo: RepoDetail }) {
  const guardFailed = repo.guard?.ok === false
  return (
    <section className={`${CARD} flex flex-col gap-3`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-[var(--theme-text)]">
          {repo.repo}
        </h2>
        <span className="rounded-full border border-[var(--theme-border)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--theme-muted)]">
          {repo.outcome ?? '?'}
          {repo.skipReason ? ` · ${repo.skipReason}` : ''}
        </span>
        {guardFailed && (
          <span className="rounded-full border border-red-300 bg-red-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-red-700">
            guard failed
          </span>
        )}
      </div>

      {guardFailed && repo.guard?.refs && (
        <ul className="rounded-lg border border-red-300 bg-red-50 p-2 font-mono text-[11px] text-red-700">
          {repo.guard.refs
            .filter((r) => r.before !== r.after)
            .map((r) => (
              <li key={r.ref}>
                {r.ref}: {shortSha(r.before)} → {shortSha(r.after)}
              </li>
            ))}
        </ul>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Fact
          label="base"
          value={`${fmt(repo.base)}${repo.baseSource ? ` (${repo.baseSource})` : ''}`}
        />
        <Fact label="branch" value={fmt(repo.branch)} />
        <Fact label="commits" value={fmt(repo.commits)} />
        <Fact label="needs you" value={fmt(repo.needsYou)} />
        <Fact
          label="sha"
          value={`${shortSha(repo.startSha)} → ${shortSha(repo.endSha)}`}
        />
        <Fact label="duration" value={duration(repo.durationSec)} />
        <Fact label="exit code" value={fmt(repo.exitCode)} />
        <Fact
          label="vs origin"
          value={`+${fmt(repo.aheadOrigin)} / -${fmt(repo.behindOrigin)}${
            repo.fetchOk === false ? ' (fetch failed)' : ''
          }`}
        />
        <Fact label="worktree dirty" value={fmt(repo.worktreeDirty)} />
        <Fact label="worktree removed" value={fmt(repo.worktreeRemoved)} />
      </div>

      <p className="font-mono text-[11px] text-[var(--theme-muted)]">
        log: {repo.logPath}
      </p>

      {repo.report ? (
        <div className="border-t border-[var(--theme-border)] pt-2 text-xs leading-relaxed text-[var(--theme-text)]">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={MD_COMPONENTS}>
            {repo.report}
          </ReactMarkdown>
        </div>
      ) : (
        <p className="text-[11px] text-[var(--theme-muted)]">
          No report for this repo.
        </p>
      )}
    </section>
  )
}

function NightView({ date, onBack }: { date: string; onBack: () => void }) {
  const query = useQuery<DetailResponse>({
    queryKey: ['ai-os', 'nightly', date],
    queryFn: () =>
      fetchJson<DetailResponse>(
        `/api/nightly?date=${encodeURIComponent(date)}`,
      ),
    staleTime: 15_000,
    refetchInterval: (q) =>
      q.state.data?.night.status === 'running' ? 15_000 : false,
  })
  const night = query.data?.night
  const guardFailed =
    night?.status === 'guard_failed' ||
    (night?.repos.some((r) => r.guard?.ok === false) ?? false)

  return (
    <>
      <Header
        title={`Nightly · ${date}`}
        subtitle={night?.dir ?? date}
        onRefresh={() => query.refetch()}
        refreshing={query.isFetching}
        onBack={onBack}
      />
      {query.isLoading && <Placeholder text="Reading run.json…" />}
      {query.isError && (
        <ErrorBox text={`Couldn’t load ${date}: ${query.error.message}`} />
      )}
      {night && (
        <>
          {guardFailed && (
            <ErrorBox text="Guard failed: a protected ref moved during this night. Check the refs below before anything else." />
          )}
          {night.status === 'running' && (
            <div className="rounded-xl border border-sky-300 bg-sky-100 px-4 py-3 text-sm text-sky-700">
              This night is still in progress. The page refreshes every 15s.
            </div>
          )}
          {night.status === 'unreadable' && (
            <ErrorBox text="run.json is missing or not valid JSON for this night." />
          )}
          {night.run && (
            <div className={`${CARD} flex flex-wrap items-center gap-4`}>
              <StatusBadge status={night.status} />
              {night.run.dry && <DryBadge />}
              <Fact label="started" value={fmt(night.run.startedAt)} />
              <Fact label="finished" value={fmt(night.run.finishedAt)} />
              <Fact
                label="notify"
                value={
                  night.run.notify
                    ? `${fmt(night.run.notify.ok)} (${fmt(night.run.notify.attempts)} attempt${night.run.notify.attempts === 1 ? '' : 's'})`
                    : '—'
                }
              />
              {night.run.notify?.subject && (
                <Fact label="subject" value={night.run.notify.subject} />
              )}
            </div>
          )}
          {night.repos.map((r) => (
            <RepoCard key={r.repo} repo={r} />
          ))}
        </>
      )}
    </>
  )
}

// ── Shared chrome ────────────────────────────────────────────────────────────
function Header({
  title = 'Nightly',
  subtitle,
  onRefresh,
  refreshing,
  onBack,
  actions,
}: {
  title?: string
  subtitle: string
  onRefresh: () => void
  refreshing: boolean
  onBack?: () => void
  actions?: React.ReactNode
}) {
  return (
    <div className="flex items-center gap-3">
      {onBack ? (
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to all nights"
          className="flex size-10 items-center justify-center rounded-xl bg-[var(--theme-accent-subtle)] text-[var(--theme-accent)] hover:opacity-80"
        >
          <HugeiconsIcon icon={ArrowLeft01Icon} size={22} />
        </button>
      ) : (
        <span className="flex size-10 items-center justify-center rounded-xl bg-[var(--theme-accent-subtle)] text-[var(--theme-accent)]">
          <HugeiconsIcon icon={Moon02Icon} size={22} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <h1 className="text-lg font-semibold text-[var(--theme-text)]">
          {title}
        </h1>
        <p className="truncate text-xs text-[var(--theme-muted)]">{subtitle}</p>
      </div>
      {actions}
      <button
        type="button"
        onClick={onRefresh}
        disabled={refreshing}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card)] px-3 py-1.5 text-xs font-medium text-[var(--theme-text)] transition-colors hover:bg-[var(--theme-card2)] disabled:opacity-50"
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

export function NightlyScreen() {
  usePageTitle('Nightly')
  const navigate = useNavigate()
  const { date } = useSearch({ from: '/nightly' })

  return (
    <div className="h-full overflow-y-auto bg-[var(--theme-bg)] px-6 py-6">
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        {date ? (
          <NightView
            date={date}
            onBack={() => void navigate({ to: '/nightly', search: {} })}
          />
        ) : (
          <NightList
            onOpen={(d) =>
              void navigate({ to: '/nightly', search: { date: d } })
            }
          />
        )}
      </div>
    </div>
  )
}
