/**
 * AI-OS Voice Agent — live session task workspace.
 *
 * Polls the tasks board and shows what's working / done, each task's status
 * column and the agent (assignee) on it. Scoped to the active voice session
 * when a resolved session id is available, with a This-session / All toggle.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  CheckListIcon,
  RefreshIcon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import {
  fetchTasks,
  COLUMN_LABELS,
  COLUMN_COLORS,
  PRIORITY_COLORS,
  type ClaudeTask,
  type TaskColumn,
} from '@/lib/tasks-api'
import { cn } from '@/lib/utils'

// Working-first ordering; 'done' sinks to the bottom, backlog/deleted hidden.
const DISPLAY_ORDER: Array<TaskColumn> = [
  'in_progress',
  'review',
  'blocked',
  'todo',
  'done',
]
const ORDER_INDEX = new Map(DISPLAY_ORDER.map((c, i) => [c, i]))

const POLL_MS = 6000

interface SessionTasksProps {
  sessionId: string | null
}

export function SessionTasks({ sessionId }: SessionTasksProps) {
  const [tasks, setTasks] = useState<Array<ClaudeTask>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [scope, setScope] = useState<'session' | 'all'>('all')
  // Auto-focus the session once we first learn its id.
  const scopedOnceRef = useRef(false)

  useEffect(() => {
    if (sessionId && !scopedOnceRef.current) {
      scopedOnceRef.current = true
      setScope('session')
    }
  }, [sessionId])

  const load = useCallback(async () => {
    try {
      const data = await fetchTasks({ include_done: true })
      setTasks(data)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load tasks')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const id = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(id)
  }, [load])

  const visible = useMemo(() => {
    const shown = tasks.filter(
      (t) => t.column !== 'deleted' && t.column !== 'backlog',
    )
    const scoped =
      scope === 'session' && sessionId
        ? shown.filter((t) => t.session_id === sessionId)
        : shown
    return [...scoped].sort((a, b) => {
      const ai = ORDER_INDEX.get(a.column) ?? 99
      const bi = ORDER_INDEX.get(b.column) ?? 99
      if (ai !== bi) return ai - bi
      return b.updated_at.localeCompare(a.updated_at)
    })
  }, [tasks, scope, sessionId])

  const runningCount = visible.filter((t) => t.column === 'in_progress').length
  const agents = new Set(
    visible
      .filter((t) => t.column === 'in_progress' && t.assignee)
      .map((t) => t.assignee as string),
  )

  return (
    <section className="flex min-h-0 flex-col">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex size-6 items-center justify-center rounded-md border border-[var(--theme-border)] text-[var(--theme-muted)]">
            <HugeiconsIcon icon={CheckListIcon} size={13} />
          </span>
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--theme-muted)]">
            Task Workspace
          </h2>
          <span className="text-[11px] text-[var(--theme-muted)]">
            {runningCount} running
            {agents.size > 0 && (
              <span className="ml-1 inline-flex items-center gap-0.5">
                · <HugeiconsIcon icon={UserGroupIcon} size={11} /> {agents.size}
              </span>
            )}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {sessionId && (
            <div className="flex overflow-hidden rounded-full border border-[var(--theme-border)] text-[10px]">
              {(['session', 'all'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setScope(s)}
                  className={cn(
                    'px-2 py-0.5 font-medium transition-colors',
                    scope === s
                      ? 'bg-[var(--theme-accent-subtle)] text-[var(--theme-accent)]'
                      : 'text-[var(--theme-muted)] hover:text-[var(--theme-text)]',
                  )}
                >
                  {s === 'session' ? 'Session' : 'All'}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => void load()}
            title="Refresh tasks"
            className="flex size-6 items-center justify-center rounded-md text-[var(--theme-muted)] transition-colors hover:text-[var(--theme-text)]"
          >
            <HugeiconsIcon icon={RefreshIcon} size={13} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
        {loading && tasks.length === 0 ? (
          <p className="py-3 text-center text-xs text-[var(--theme-muted)]">
            Loading tasks…
          </p>
        ) : error ? (
          <p className="py-3 text-center text-xs text-[var(--theme-danger)]">
            {error}
          </p>
        ) : visible.length === 0 ? (
          <p className="py-3 text-center text-xs text-[var(--theme-muted)]">
            {scope === 'session'
              ? 'No tasks for this session yet.'
              : 'No active or completed tasks.'}
          </p>
        ) : (
          visible.map((task) => (
            <TaskRow key={task.id} task={task} />
          ))
        )}
      </div>
    </section>
  )
}

function TaskRow({ task }: { task: ClaudeTask }) {
  const color = COLUMN_COLORS[task.column]
  const done = task.column === 'done'
  return (
    <div
      className={cn(
        'flex items-center gap-2 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card)] px-3 py-2',
        done && 'opacity-60',
      )}
    >
      <span
        className="size-2 shrink-0 rounded-full"
        style={{ background: color }}
        title={COLUMN_LABELS[task.column]}
      />
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-sm',
          done && 'line-through',
        )}
      >
        {task.title}
      </span>
      <span
        className="shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide"
        style={{ background: `${color}22`, color }}
      >
        {COLUMN_LABELS[task.column]}
      </span>
      {task.assignee && (
        <span
          className="shrink-0 max-w-[90px] truncate rounded-full border border-[var(--theme-border)] px-1.5 py-0.5 text-[10px] text-[var(--theme-muted)]"
          title={`Agent: ${task.assignee}`}
        >
          @{task.assignee}
        </span>
      )}
      <span
        className="size-1.5 shrink-0 rounded-full"
        style={{ background: PRIORITY_COLORS[task.priority] }}
        title={`${task.priority} priority`}
      />
    </div>
  )
}
