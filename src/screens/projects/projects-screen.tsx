import { useCallback } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  FolderLibraryIcon,
  Folder01Icon,
  GitBranchIcon,
  Rocket01Icon,
  RefreshIcon,
  BrainIcon,
  Message01Icon,
  CheckmarkCircle02Icon,
  Alert02Icon,
} from '@hugeicons/core-free-icons'
import { usePageTitle } from '@/hooks/use-page-title'

// ── Types mirror /api/projects ───────────────────────────────────────────────
type GitInfo = {
  isRepo: boolean
  branch: string | null
  lastCommit: { hash: string; subject: string; relative: string } | null
  dirtyCount: number
}
type VaultLink = { topic: string; location: string; notes: string }
type ProjectCard = {
  name: string
  path: string
  group: 'root' | 'kyron'
  isKyronUmbrella: boolean
  git: GitInfo
  readme: string | null
  vaultLinks?: Array<VaultLink>
}
type ProjectsResponse = {
  projectsRoot: string
  brainIndexFound: boolean
  root: Array<ProjectCard>
  kyron: Array<ProjectCard>
  checkedAt: number
}

// Strip surrounding markdown backticks from INDEX.md table cells.
function clean(s: string): string {
  return s.replace(/`/g, '').trim()
}

function DirtyBadge({ count }: { count: number }) {
  if (count === 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--theme-border)] bg-[var(--theme-card2)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--theme-success)]">
        <HugeiconsIcon icon={CheckmarkCircle02Icon} size={12} />
        clean
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-amber-700">
      <HugeiconsIcon icon={Alert02Icon} size={12} />
      {count} uncommitted
    </span>
  )
}

function Card({ card }: { card: ProjectCard }) {
  const navigate = useNavigate()

  const discussInChat = useCallback(() => {
    const lines = [
      `Let's work on the "${card.name}" project (path: ${card.path}).`,
      card.git.branch ? `Current branch: ${card.git.branch}.` : '',
      card.readme ? `\nProject summary: ${card.readme}` : '',
      `\nHelp me pick up where I left off here.`,
    ].filter(Boolean)
    const seed = lines.join('\n')
    try {
      // The composer restores its initial value from claude-draft-<sessionKey>.
      // 'new' is the key for a fresh chat, so this pre-seeds the composer.
      sessionStorage.setItem('claude-draft-new', seed)
    } catch {
      /* private mode / quota — chat still opens, just empty */
    }
    void navigate({ to: '/chat/$sessionKey', params: { sessionKey: 'new' } })
  }, [card, navigate])

  return (
    <div className="group flex flex-col gap-3 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-card)] p-4 shadow-[var(--theme-shadow-1)] transition-colors hover:border-[var(--theme-accent-border)]">
      {/* Header */}
      <div className="flex items-start gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--theme-accent-subtle)] text-[var(--theme-accent)]">
          <HugeiconsIcon
            icon={card.isKyronUmbrella ? Rocket01Icon : Folder01Icon}
            size={18}
          />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-sm font-semibold text-[var(--theme-text)]">
              {card.name}
            </h3>
            {card.isKyronUmbrella && (
              <span className="shrink-0 rounded-full border border-[var(--theme-accent-border)] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-[var(--theme-accent)]">
                startup
              </span>
            )}
          </div>
          <p className="truncate text-[11px] text-[var(--theme-muted)]">
            {card.path}
          </p>
        </div>
      </div>

      {/* Git row */}
      {card.git.isRepo ? (
        <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--theme-border-subtle)] bg-[var(--theme-card2)] px-3 py-2">
          <div className="flex items-center gap-2 text-xs text-[var(--theme-text)]">
            <HugeiconsIcon
              icon={GitBranchIcon}
              size={14}
              className="text-[var(--theme-accent)]"
            />
            <span className="font-medium">{card.git.branch ?? 'detached'}</span>
            <span className="ml-auto">
              <DirtyBadge count={card.git.dirtyCount} />
            </span>
          </div>
          {card.git.lastCommit && (
            <div className="flex items-baseline gap-2 text-[11px] text-[var(--theme-muted)]">
              <code className="rounded bg-[var(--code-bg)] px-1 py-0.5 text-[10px] text-[var(--code-foreground)]">
                {card.git.lastCommit.hash}
              </code>
              <span className="truncate">{card.git.lastCommit.subject}</span>
              <span className="ml-auto shrink-0 whitespace-nowrap">
                {card.git.lastCommit.relative}
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-[var(--theme-border-subtle)] px-3 py-2 text-[11px] text-[var(--theme-muted)]">
          Not a git repository{card.group === 'root' ? ' — folder groups sub-projects' : ''}
        </div>
      )}

      {/* README paragraph */}
      {card.readme && (
        <p className="line-clamp-3 text-xs leading-relaxed text-[var(--theme-muted)]">
          {card.readme}
        </p>
      )}

      {/* Kyron vault links */}
      {card.vaultLinks && card.vaultLinks.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--theme-accent-border)] bg-[var(--theme-accent-subtle)] px-3 py-2">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--theme-accent)]">
            <HugeiconsIcon icon={BrainIcon} size={12} />
            Related vault sections
          </div>
          <ul className="flex flex-col gap-1">
            {card.vaultLinks.map((v, i) => (
              <li key={i} className="text-[11px] leading-snug text-[var(--theme-text)]">
                <span className="text-[var(--theme-muted)]">{clean(v.topic)}: </span>
                <code className="text-[var(--theme-accent)]">{clean(v.location)}</code>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Actions */}
      <div className="mt-auto flex items-center pt-1">
        <button
          type="button"
          onClick={discussInChat}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--theme-accent-border)] bg-[var(--theme-accent-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--theme-accent)] transition-all hover:scale-[1.02] hover:bg-[var(--theme-accent)]/15 active:scale-[0.99]"
        >
          <HugeiconsIcon icon={Message01Icon} size={14} />
          Discuss in chat
        </button>
      </div>
    </div>
  )
}

function Section({
  title,
  icon,
  cards,
}: {
  title: string
  icon: typeof Folder01Icon
  cards: Array<ProjectCard>
}) {
  if (cards.length === 0) return null
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-[var(--theme-muted)]">
        <HugeiconsIcon icon={icon} size={16} />
        <h2 className="text-xs font-semibold uppercase tracking-[0.14em]">
          {title}
        </h2>
        <span className="text-[11px]">({cards.length})</span>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((c) => (
          <Card key={c.path} card={c} />
        ))}
      </div>
    </section>
  )
}

export function ProjectsScreen() {
  usePageTitle('Projects')

  const query = useQuery<ProjectsResponse>({
    queryKey: ['ai-os', 'projects'],
    queryFn: async () => {
      const res = await fetch('/api/projects')
      if (!res.ok) throw new Error(`projects api ${res.status}`)
      return res.json()
    },
    staleTime: 30_000,
  })

  return (
    <div className="h-full overflow-y-auto bg-[var(--theme-bg)] px-6 py-6">
      <div className="mx-auto flex max-w-6xl flex-col gap-6">
        {/* Header */}
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-[var(--theme-accent-subtle)] text-[var(--theme-accent)]">
            <HugeiconsIcon icon={FolderLibraryIcon} size={22} />
          </span>
          <div className="flex-1">
            <h1 className="text-lg font-semibold text-[var(--theme-text)]">
              Projects
            </h1>
            <p className="text-xs text-[var(--theme-muted)]">
              {query.data?.projectsRoot ?? '~/Dev/Projects'} · live git status &
              READMEs
            </p>
          </div>
          <button
            type="button"
            onClick={() => query.refetch()}
            disabled={query.isFetching}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card)] px-3 py-1.5 text-xs font-medium text-[var(--theme-text)] transition-colors hover:bg-[var(--theme-card2)] disabled:opacity-50"
          >
            <HugeiconsIcon
              icon={RefreshIcon}
              size={14}
              className={query.isFetching ? 'animate-spin' : ''}
            />
            Refresh
          </button>
        </div>

        {/* States */}
        {query.isLoading && (
          <div className="rounded-xl border border-dashed border-[var(--theme-border)] px-4 py-10 text-center text-sm text-[var(--theme-muted)]">
            Scanning ~/Dev/Projects…
          </div>
        )}
        {query.isError && (
          <div className="rounded-xl border border-red-300 bg-red-100 px-4 py-4 text-sm text-red-700">
            Couldn’t load projects: {String((query.error as Error)?.message)}
          </div>
        )}

        {query.data && (
          <>
            <Section
              title="Dev / Projects"
              icon={Folder01Icon}
              cards={query.data.root}
            />
            <Section
              title="Kyron"
              icon={Rocket01Icon}
              cards={query.data.kyron}
            />
            {!query.data.brainIndexFound && (
              <p className="text-[11px] text-[var(--theme-muted)]">
                Brain/INDEX.md not found — Kyron vault links are hidden.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  )
}
