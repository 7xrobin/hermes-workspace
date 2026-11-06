import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { cn } from '@/lib/utils'

type LogKind = 'tool' | 'agent-call' | 'kanban' | 'claude-code' | 'model' | 'error' | 'warning' | 'plain'

type LogLine = {
  source: string
  ts: string | null
  kind: LogKind
  level: string | null
  subject: string | null
  text: string
}

type LogResponse = {
  ok: boolean
  lines?: Array<LogLine>
  sources?: Array<{ id: string; label: string; exists: boolean; size: number }>
  error?: string
}

const KIND_STYLE: Record<LogKind, string> = {
  'claude-code': 'text-violet-300',
  kanban: 'text-emerald-300',
  'agent-call': 'text-sky-300',
  tool: 'text-amber-300',
  model: 'text-fuchsia-300',
  error: 'text-red-300',
  warning: 'text-yellow-200/80',
  plain: 'text-primary-400',
}

/** Chips that isolate what the agent is doing, in the order you'd read a run. */
const FILTERS: Array<{ id: string; label: string; kinds: Array<LogKind> }> = [
  { id: 'activity', label: 'Agent activity', kinds: ['kanban', 'claude-code', 'agent-call', 'tool'] },
  { id: 'claude-code', label: 'Claude Code', kinds: ['claude-code'] },
  { id: 'kanban', label: 'Kanban', kinds: ['kanban'] },
  { id: 'delegation', label: 'Delegation', kinds: ['agent-call'] },
  { id: 'tools', label: 'Tools', kinds: ['tool'] },
  { id: 'models', label: 'Models', kinds: ['model'] },
  { id: 'problems', label: 'Problems', kinds: ['error', 'warning'] },
  { id: 'all', label: 'Everything', kinds: [] },
]

export function HermesLogView({ className }: { className?: string }) {
  const [filterId, setFilterId] = useState('activity')
  const [search, setSearch] = useState('')
  const [follow, setFollow] = useState(true)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const filter = FILTERS.find((f) => f.id === filterId) ?? FILTERS[0]

  const { data, isError, error } = useQuery<LogResponse>({
    queryKey: ['hermes-logs', filter.id, search],
    queryFn: async () => {
      const params = new URLSearchParams({ limit: '600' })
      if (filter.kinds.length) params.set('kinds', filter.kinds.join(','))
      if (search.trim()) params.set('search', search.trim())
      const res = await fetch(`/api/hermes-logs?${params}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as LogResponse
    },
    refetchInterval: follow ? 2000 : false,
  })

  const lines = useMemo(() => data?.lines ?? [], [data])

  useEffect(
    function stickToBottom() {
      if (!follow) return
      const el = scrollRef.current
      if (el) el.scrollTop = el.scrollHeight
    },
    [lines, follow],
  )

  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-primary-950/60 text-primary-200', className)}>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-primary-800 px-3 py-2">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilterId(f.id)}
            className={cn(
              'rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider transition',
              f.id === filterId
                ? 'bg-accent-500 text-black'
                : 'border border-primary-700 text-primary-400 hover:text-primary-200',
            )}
          >
            {f.label}
          </button>
        ))}
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="filter…"
          className="ml-auto w-32 rounded border border-primary-700 bg-transparent px-2 py-1 text-[11px] text-primary-200 placeholder:text-primary-600 focus:outline-none focus:ring-1 focus:ring-accent-500"
        />
        <button
          type="button"
          onClick={() => setFollow((v) => !v)}
          className={cn(
            'rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider transition',
            follow ? 'bg-emerald-500/20 text-emerald-300' : 'border border-primary-700 text-primary-500',
          )}
          title={follow ? 'Live tail on — click to pause' : 'Paused — click to resume live tail'}
        >
          {follow ? '● Live' : 'Paused'}
        </button>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[11px] leading-relaxed">
        {isError ? (
          <p className="text-red-300">
            Could not read logs: {error instanceof Error ? error.message : 'unknown error'}
          </p>
        ) : lines.length === 0 ? (
          <p className="text-primary-500">No matching log lines.</p>
        ) : (
          lines.map((line, i) => (
            <div key={`${line.ts}-${i}`} className="flex gap-2 whitespace-pre-wrap break-all">
              <span className="shrink-0 text-primary-600">{line.ts ? line.ts.slice(11) : '--:--:--'}</span>
              <span className="shrink-0 text-primary-700">{line.source}</span>
              {line.subject ? (
                <span className={cn('shrink-0 font-semibold', KIND_STYLE[line.kind])}>{line.subject}</span>
              ) : null}
              <span className={cn('min-w-0', KIND_STYLE[line.kind])}>{line.text}</span>
            </div>
          ))
        )}
      </div>

      <div className="flex items-center gap-3 border-t border-primary-800 px-3 py-1.5 text-[10px] text-primary-600">
        {(data?.sources ?? []).map((s) => (
          <span key={s.id} className={s.exists ? '' : 'text-red-400/70 line-through'}>
            {s.label}
          </span>
        ))}
        <span className="ml-auto">{lines.length} lines</span>
      </div>
    </div>
  )
}
