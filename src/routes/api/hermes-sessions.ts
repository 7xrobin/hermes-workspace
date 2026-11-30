/**
 * AI-OS Sessions API (spec 0004): Hermes conversations, one entry per
 * (session, local day), read-only from ~/.hermes/state.db.
 *
 *   GET /api/hermes-sessions                               → {days, checkedAt}
 *   GET /api/hermes-sessions?session=<id>&day=YYYY-MM-DD   → {session, items, isToday}
 *
 * Safety rails:
 *  - auth first (401), like every other AI-OS route.
 *  - `session` must match SESSION_RE and `day` DAY_RE, else 400, before any query.
 *  - schema drift → 503 `{error: 'schema', missing}`; a missing db lists no days.
 */
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { isAuthenticated } from '../../server/auth-middleware'
import {
  DEFAULT_STATE_DB,
  listDays,
  readDay,
} from '../../server/hermes-sessions-reader'
import { buildTimeline } from '../../server/hermes-sessions-timeline'
import type { SessionDay } from '../../server/hermes-sessions-reader'
import type { TimelineItem } from '../../server/hermes-sessions-timeline'

export const SESSION_RE = /^[A-Za-z0-9_-]+$/
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

export type SessionDetail = {
  session: { id: string; source: string | null; title: string | null; day: string }
  items: Array<TimelineItem>
  isToday: boolean
}

export type ApiResult<T> =
  | { status: 200; body: T }
  | { status: number; body: { error: string; missing?: Array<string> } }

/** YYYY-MM-DD of `now` in local time (the same day rule as the reader). */
export function localDay(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function listSessionDays(
  dbPath: string = DEFAULT_STATE_DB,
): ApiResult<{ days: Array<SessionDay>; checkedAt: number }> {
  const result = listDays(dbPath)
  if (result.ok) {
    return { status: 200, body: { days: result.days, checkedAt: Date.now() } }
  }
  if (result.kind === 'missing') {
    return { status: 200, body: { days: [], checkedAt: Date.now() } }
  }
  if (result.kind === 'schema') {
    return { status: 503, body: { error: 'schema', missing: result.missing } }
  }
  return { status: 500, body: { error: result.error } }
}

export function loadSessionDay(
  sessionId: string,
  day: string,
  dbPath: string = DEFAULT_STATE_DB,
  now: Date = new Date(),
): ApiResult<SessionDetail> {
  if (!SESSION_RE.test(sessionId)) {
    return { status: 400, body: { error: 'invalid session' } }
  }
  if (!DAY_RE.test(day)) {
    return { status: 400, body: { error: 'invalid day' } }
  }
  const result = readDay(sessionId, day, dbPath)
  if (!result.ok) {
    if (result.kind === 'schema') {
      return { status: 503, body: { error: 'schema', missing: result.missing } }
    }
    if (result.kind === 'missing') {
      return { status: 404, body: { error: 'session not found' } }
    }
    return { status: 500, body: { error: result.error } }
  }
  if (!result.session || result.dayMessages.length === 0) {
    return { status: 404, body: { error: 'session not found' } }
  }
  return {
    status: 200,
    body: {
      session: { ...result.session, day },
      items: buildTimeline(result.dayMessages, result.laterMessages),
      isToday: day === localDay(now),
    },
  }
}

export const Route = createFileRoute('/api/hermes-sessions')({
  server: {
    handlers: {
      GET: ({ request }) => {
        if (!isAuthenticated(request)) {
          return json({ error: 'Unauthorized' }, { status: 401 })
        }
        const params = new URL(request.url).searchParams
        const session = params.get('session')
        const day = params.get('day')
        const result =
          session === null && day === null
            ? listSessionDays()
            : loadSessionDay(session ?? '', day ?? '')
        return json(result.body, { status: result.status })
      },
    },
  },
})
