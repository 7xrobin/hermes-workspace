import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  isNightlyEnabled,
  listNights,
  loadNight,
  setNightlyEnabled,
} from './nightly'

let tempRoot = ''
let nightlyRoot = ''

async function writeNight(
  date: string,
  run: unknown,
  files: Record<string, string> = {},
) {
  const dir = path.join(nightlyRoot, date)
  await fs.mkdir(dir, { recursive: true })
  if (run !== undefined) {
    await fs.writeFile(
      path.join(dir, 'run.json'),
      typeof run === 'string' ? run : JSON.stringify(run),
      'utf-8',
    )
  }
  for (const [name, text] of Object.entries(files)) {
    await fs.writeFile(path.join(dir, name), text, 'utf-8')
  }
  return dir
}

function makeRun(
  date: string,
  repos: Array<Record<string, unknown>>,
  status = 'ok',
) {
  return { schema: 1, date, status, dry: false, repos }
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'hermes-nightly-route-'))
  nightlyRoot = path.join(tempRoot, 'nightly')
  await fs.mkdir(nightlyRoot, { recursive: true })
})

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true })
})

describe('listNights', () => {
  it('lists nights newest first with per-repo facts', async () => {
    await writeNight(
      '2026-11-03',
      makeRun('2026-11-03', [
        {
          repo: 'kyron-core',
          outcome: 'ran',
          commits: 4,
          needsYou: 2,
          guard: { ok: true },
        },
      ]),
    )
    await writeNight(
      '2026-11-05',
      makeRun(
        '2026-11-05',
        [
          {
            repo: 'kyron-app',
            outcome: 'timeout',
            commits: 0,
            needsYou: null,
            guard: { ok: false },
          },
        ],
        'guard_failed',
      ),
    )
    await writeNight('2026-11-04', makeRun('2026-11-04', [], 'running'))
    await fs.mkdir(path.join(nightlyRoot, 'not-a-date'))

    const nights = await listNights(nightlyRoot)

    expect(nights.map((n) => n.date)).toEqual([
      '2026-11-05',
      '2026-11-04',
      '2026-11-03',
    ])
    expect(nights[0]).toMatchObject({
      status: 'guard_failed',
      repos: [
        {
          repo: 'kyron-app',
          outcome: 'timeout',
          commits: 0,
          needsYou: null,
          guardOk: false,
        },
      ],
    })
    expect(nights[1].status).toBe('running')
    expect(nights[2].repos[0]).toMatchObject({
      repo: 'kyron-core',
      guardOk: true,
      needsYou: 2,
    })
  })

  it('keeps a night with missing or invalid run.json as unreadable', async () => {
    await writeNight('2026-11-01', '{ not json')
    await writeNight('2026-11-02', undefined)

    const nights = await listNights(nightlyRoot)

    expect(nights).toEqual([
      { date: '2026-11-02', status: 'unreadable', dry: false, repos: [] },
      { date: '2026-11-01', status: 'unreadable', dry: false, repos: [] },
    ])
  })

  it('returns an empty list when the root does not exist', async () => {
    expect(await listNights(path.join(tempRoot, 'missing'))).toEqual([])
  })
})

describe('loadNight', () => {
  it('attaches each repo report and derives report/log paths', async () => {
    const dir = await writeNight(
      '2026-11-05',
      makeRun('2026-11-05', [
        { repo: 'kyron-app', outcome: 'ran', commits: 1, guard: { ok: true } },
        {
          repo: 'kyron-core',
          outcome: 'skipped',
          commits: 0,
          guard: { ok: true },
        },
      ]),
      { 'kyron-app.md': '# Report\n\n## Needs you\n- check this\n' },
    )

    const result = await loadNight(nightlyRoot, '2026-11-05')

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const realDir = await fs.realpath(dir)
    expect(result.night.status).toBe('ok')
    expect(result.night.repos[0]).toMatchObject({
      repo: 'kyron-app',
      outcome: 'ran',
      report: '# Report\n\n## Needs you\n- check this\n',
      reportPath: path.join(realDir, 'kyron-app.md'),
      logPath: path.join(realDir, 'kyron-app.log'),
    })
    expect(result.night.repos[1].report).toBeNull()
  })

  it('rejects a malformed or traversing date with 400', async () => {
    for (const date of [
      '../x',
      '2026-11-5',
      '2026-11-05/..',
      '',
      '../../etc',
    ]) {
      const result = await loadNight(nightlyRoot, date)
      expect(result).toMatchObject({ ok: false, status: 400 })
    }
  })

  it('returns 404 for a well-formed date with no night', async () => {
    expect(await loadNight(nightlyRoot, '2026-01-01')).toMatchObject({
      ok: false,
      status: 404,
    })
  })

  it('rejects a repo name that tries traversal', async () => {
    await writeNight(
      '2026-11-05',
      makeRun('2026-11-05', [{ repo: '../../secret', outcome: 'ran' }]),
    )
    await fs.writeFile(path.join(tempRoot, 'secret.md'), 'leaked', 'utf-8')

    const result = await loadNight(nightlyRoot, '2026-11-05')

    expect(result).toMatchObject({ ok: false, status: 400 })
  })

  it('does not follow a night folder symlinked outside the root', async () => {
    const outside = path.join(tempRoot, 'outside')
    await fs.mkdir(outside)
    await fs.writeFile(
      path.join(outside, 'run.json'),
      JSON.stringify(makeRun('2026-11-06', [])),
    )
    await fs.symlink(outside, path.join(nightlyRoot, '2026-11-06'))

    expect(await loadNight(nightlyRoot, '2026-11-06')).toMatchObject({
      ok: false,
      status: 404,
    })
    expect((await listNights(nightlyRoot)).map((n) => n.date)).toEqual([])
  })

  it('returns an unreadable night instead of failing on bad run.json', async () => {
    await writeNight('2026-11-05', '[]')

    const result = await loadNight(nightlyRoot, '2026-11-05')

    expect(result).toMatchObject({
      ok: true,
      night: { date: '2026-11-05', status: 'unreadable', run: null, repos: [] },
    })
  })
})

describe('nightly on/off flag', () => {
  it('is on without the flag, off with it, and switches both ways', async () => {
    const flag = path.join(tempRoot, 'run', 'kyron-nightly.off')
    expect(await isNightlyEnabled(flag)).toBe(true)
    await setNightlyEnabled(flag, false)
    expect(await isNightlyEnabled(flag)).toBe(false)
    await setNightlyEnabled(flag, true)
    expect(await isNightlyEnabled(flag)).toBe(true)
    await setNightlyEnabled(flag, true)
    expect(await isNightlyEnabled(flag)).toBe(true)
  })
})
