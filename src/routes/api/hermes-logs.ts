import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { isAuthenticated } from '../../server/auth-middleware'
import { readHermesLogs, type HermesLogKind } from '../../server/hermes-log-reader'

const VALID_KINDS: Array<HermesLogKind> = [
  'tool',
  'agent-call',
  'kanban',
  'claude-code',
  'model',
  'error',
  'warning',
  'plain',
]

export const Route = createFileRoute('/api/hermes-logs')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isAuthenticated(request)) {
          return json({ ok: false, error: 'Unauthorized' }, { status: 401 })
        }
        const url = new URL(request.url)
        const csv = (key: string) =>
          (url.searchParams.get(key) ?? '')
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)

        const limitRaw = Number(url.searchParams.get('limit') ?? '500')
        const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 2000) : 500

        try {
          const { lines, sources } = readHermesLogs({
            limit,
            sources: csv('sources'),
            kinds: csv('kinds').filter((k): k is HermesLogKind =>
              VALID_KINDS.includes(k as HermesLogKind),
            ),
            search: url.searchParams.get('search') ?? undefined,
          })
          return json({ ok: true, lines, sources, fetchedAt: Date.now() })
        } catch (error) {
          return json(
            {
              ok: false,
              error: error instanceof Error ? error.message : 'Failed to read Hermes logs',
            },
            { status: 500 },
          )
        }
      },
    },
  },
})
