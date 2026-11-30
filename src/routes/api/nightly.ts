/**
 * AI-OS Nightly API (additive, command-center customization).
 *
 * Reads the Kyron nightly autopilot's output under ~/Dev/AI-OS/ops/logs/nightly
 * (one folder per night, `<date>/run.json` plus `<date>/<repo>.md` reports).
 *
 *   GET /api/nightly                  → list of nights, newest first
 *   GET /api/nightly?date=YYYY-MM-DD  → that night's run.json + each report
 *   POST /api/nightly { enabled }     → switch the job on/off (flag file)
 *
 * Safety rails (spec 0001 §"Nightly page"):
 *  - auth first (401), like every other AI-OS route.
 *  - `date` must match DATE_RE and repo names REPO_RE, else 400.
 *  - every resolved path must stay inside the nightly root (realpath-checked,
 *    so a symlinked night folder cannot point outside it).
 *  - a night whose run.json is missing or invalid JSON is listed as
 *    `status: "unreadable"`, never dropped.
 *  - logs are never served; only their path is returned.
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { isAuthenticated } from '../../server/auth-middleware'
import { requireJsonContentType } from '../../server/rate-limit'
import type { Dirent } from 'node:fs'

export const NIGHTLY_ROOT = path.join(
  os.homedir(),
  'Dev',
  'AI-OS',
  'ops',
  'logs',
  'nightly',
)

/** While this file exists, ops/nightly/kyron-nightly.sh exits without running. */
export const NIGHTLY_OFF_FLAG = path.join(
  os.homedir(),
  'Dev',
  'AI-OS',
  'ops',
  'run',
  'kyron-nightly.off',
)

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const REPO_RE = /^[a-z0-9-]+$/

export type NightRepoSummary = {
  repo: string
  outcome: string | null
  commits: number | null
  needsYou: number | null
  guardOk: boolean | null
}

export type NightSummary = {
  date: string
  status: string
  dry: boolean
  repos: Array<NightRepoSummary>
}

export type NightRepoDetail = Record<string, unknown> & {
  repo: string
  report: string | null
  reportPath: string
  logPath: string
}

export type NightDetail = {
  date: string
  status: string
  dir: string
  run: Record<string, unknown> | null
  repos: Array<NightRepoDetail>
}

export type LoadNightResult =
  | { ok: true; night: NightDetail }
  | { ok: false; status: 400 | 404; error: string }

type RunJson = Record<string, unknown> & { repos: Array<unknown> }

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

async function realRoot(root: string): Promise<string | null> {
  try {
    return await fs.realpath(root)
  } catch {
    return null
  }
}

/** Parse run.json; null when missing, unreadable or not the expected shape. */
async function readRunJson(nightDir: string): Promise<RunJson | null> {
  try {
    const raw = await fs.readFile(path.join(nightDir, 'run.json'), 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Array.isArray((parsed as { repos?: unknown }).repos)
    ) {
      return parsed as RunJson
    }
    return null
  } catch {
    return null
  }
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {}
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function summarizeRepo(entry: unknown): NightRepoSummary {
  const r = asRecord(entry)
  const guard = asRecord(r.guard)
  return {
    repo: typeof r.repo === 'string' ? r.repo : '?',
    outcome: typeof r.outcome === 'string' ? r.outcome : null,
    commits: numOrNull(r.commits),
    needsYou: numOrNull(r.needsYou),
    guardOk: typeof guard.ok === 'boolean' ? guard.ok : null,
  }
}

/** Every `<date>/` folder under root, newest first. Missing root → []. */
export async function listNights(root: string): Promise<Array<NightSummary>> {
  const base = await realRoot(root)
  if (!base) return []
  let entries: Array<Dirent>
  try {
    entries = await fs.readdir(base, { withFileTypes: true })
  } catch {
    return []
  }
  const dates = entries
    .filter(
      (e) => (e.isDirectory() || e.isSymbolicLink()) && DATE_RE.test(e.name),
    )
    .map((e) => e.name)
    .sort()
    .reverse()

  const nights: Array<NightSummary> = []
  for (const date of dates) {
    const dir = await resolveNightDir(base, date)
    if (!dir) continue
    const run = await readRunJson(dir)
    if (!run) {
      nights.push({ date, status: 'unreadable', dry: false, repos: [] })
      continue
    }
    nights.push({
      date,
      status: typeof run.status === 'string' ? run.status : 'unreadable',
      dry: run.dry === true,
      repos: run.repos.map(summarizeRepo),
    })
  }
  return nights
}

/** realpath of `<base>/<date>`, or null if it is missing or escapes base. */
async function resolveNightDir(
  base: string,
  date: string,
): Promise<string | null> {
  try {
    const dir = await fs.realpath(path.join(base, date))
    if (!isInside(base, dir)) return null
    const stat = await fs.stat(dir)
    return stat.isDirectory() ? dir : null
  } catch {
    return null
  }
}

async function readTextInside(
  base: string,
  file: string,
): Promise<string | null> {
  try {
    const real = await fs.realpath(file)
    if (!isInside(base, real)) return null
    return await fs.readFile(real, 'utf-8')
  } catch {
    return null
  }
}

/** One night: run.json plus each repo's report text. */
export async function loadNight(
  root: string,
  date: string,
): Promise<LoadNightResult> {
  if (!DATE_RE.test(date)) {
    return { ok: false, status: 400, error: 'invalid date' }
  }
  const base = await realRoot(root)
  if (!base) return { ok: false, status: 404, error: 'night not found' }
  const candidate = path.resolve(base, date)
  if (!isInside(base, candidate)) {
    return { ok: false, status: 400, error: 'path outside nightly root' }
  }
  const dir = await resolveNightDir(base, date)
  if (!dir) return { ok: false, status: 404, error: 'night not found' }

  const run = await readRunJson(dir)
  if (!run) {
    return {
      ok: true,
      night: { date, status: 'unreadable', dir, run: null, repos: [] },
    }
  }

  const repos: Array<NightRepoDetail> = []
  for (const entry of run.repos) {
    const r = asRecord(entry)
    const name = r.repo
    if (typeof name !== 'string' || !REPO_RE.test(name)) {
      return { ok: false, status: 400, error: 'invalid repo name in run.json' }
    }
    const reportPath = path.resolve(dir, `${name}.md`)
    const logPath = path.resolve(dir, `${name}.log`)
    if (!isInside(dir, reportPath) || !isInside(dir, logPath)) {
      return { ok: false, status: 400, error: 'path outside nightly root' }
    }
    repos.push({
      ...r,
      repo: name,
      report: await readTextInside(base, reportPath),
      reportPath,
      logPath,
    })
  }

  return {
    ok: true,
    night: {
      date,
      status: typeof run.status === 'string' ? run.status : 'unreadable',
      dir,
      run,
      repos,
    },
  }
}

export async function isNightlyEnabled(flag: string): Promise<boolean> {
  try {
    await fs.lstat(flag)
    return false
  } catch {
    return true
  }
}

/** Switch the nightly job on (remove the flag) or off (create it). */
export async function setNightlyEnabled(
  flag: string,
  enabled: boolean,
): Promise<void> {
  if (enabled) {
    await fs.rm(flag, { force: true })
    return
  }
  await fs.mkdir(path.dirname(flag), { recursive: true })
  await fs.writeFile(flag, `switched off ${new Date().toISOString()}\n`, 'utf-8')
}

export const Route = createFileRoute('/api/nightly')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isAuthenticated(request)) {
          return json({ error: 'Unauthorized' }, { status: 401 })
        }

        const date = new URL(request.url).searchParams.get('date')
        if (date === null) {
          return json({
            root: NIGHTLY_ROOT,
            enabled: await isNightlyEnabled(NIGHTLY_OFF_FLAG),
            nights: await listNights(NIGHTLY_ROOT),
            checkedAt: Date.now(),
          })
        }

        const result = await loadNight(NIGHTLY_ROOT, date)
        if (!result.ok) {
          return json({ error: result.error }, { status: result.status })
        }
        return json({ root: NIGHTLY_ROOT, night: result.night })
      },
      // POST { enabled: boolean } → switch the 02:00 job on or off.
      POST: async ({ request }) => {
        if (!isAuthenticated(request)) {
          return json({ error: 'Unauthorized' }, { status: 401 })
        }
        const csrfCheck = requireJsonContentType(request)
        if (csrfCheck) return csrfCheck

        const body = (await request.json().catch(() => null)) as {
          enabled?: unknown
        } | null
        if (typeof body?.enabled !== 'boolean') {
          return json({ error: 'enabled must be a boolean' }, { status: 400 })
        }
        await setNightlyEnabled(NIGHTLY_OFF_FLAG, body.enabled)
        return json({ enabled: await isNightlyEnabled(NIGHTLY_OFF_FLAG) })
      },
    },
  },
})
