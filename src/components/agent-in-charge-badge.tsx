import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiBrain03Icon, ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { cn } from '@/lib/utils'

type RosterWorker = {
  id: string
  enabled?: boolean
  name?: string
  role?: string
  model?: string
  executor?: { kind?: string; cli?: string; mode?: string }
}

type RosterResponse = {
  ok: boolean
  path?: string
  roster?: { workers?: Array<RosterWorker> }
}

/**
 * Shows which swarm worker is actually handling this surface, linked to its
 * definition in swarm.yaml (rendered on the Swarm screen).
 *
 * The roster is the single source of truth: exactly one worker should be
 * enabled. If that ever stops being true, say so loudly rather than silently
 * picking the first one — an ambiguous "agent in charge" is worse than none.
 */
export function AgentInChargeBadge({ className }: { className?: string }) {
  const { data, isLoading } = useQuery<RosterResponse>({
    queryKey: ['swarm-roster', 'agent-in-charge'],
    queryFn: async () => {
      const res = await fetch('/api/swarm-roster')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as RosterResponse
    },
    staleTime: 60_000,
  })

  const active = (data?.roster?.workers ?? []).filter((w) => w.enabled !== false)

  if (isLoading || !data?.ok) return null

  if (active.length === 0) {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full border border-[var(--theme-danger-border,#f0a5a5)] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--theme-danger,#dc2626)]',
          className,
        )}
        title="No enabled worker in swarm.yaml — nothing is defined as handling this surface."
      >
        No agent assigned
      </span>
    )
  }

  const worker = active[0]
  const ambiguous = active.length > 1
  const executor = worker.executor?.kind && worker.executor.kind !== 'none' ? worker.executor.kind : null

  return (
    <Link
      to="/swarm"
      search={{ worker: worker.id } as never}
      className={cn(
        'group inline-flex items-center gap-1.5 rounded-full border border-[var(--theme-accent-border)] bg-[var(--theme-accent-subtle)] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--theme-accent)] transition hover:brightness-110',
        className,
      )}
      title={
        ambiguous
          ? `${active.length} workers are enabled in swarm.yaml — exactly one should be. Showing ${worker.id}.`
          : `${worker.name || worker.id}${worker.role ? ` — ${worker.role}` : ''}${
              worker.model ? ` · ${worker.model}` : ''
            }${executor ? ` · executes via ${executor}` : ''}. Click to open its definition.`
      }
    >
      <HugeiconsIcon icon={AiBrain03Icon} size={12} />
      <span>{worker.name || worker.id}</span>
      {executor ? (
        <span className="font-normal normal-case tracking-normal opacity-70">→ {executor}</span>
      ) : null}
      {ambiguous ? <span className="text-[var(--theme-danger,#dc2626)]">!{active.length}</span> : null}
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        size={12}
        className="opacity-0 transition group-hover:opacity-70"
      />
    </Link>
  )
}
