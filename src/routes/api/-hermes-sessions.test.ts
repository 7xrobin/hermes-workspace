import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listSessionDays, loadSessionDay, localDay } from './hermes-sessions'

/** Builds a minimal state.db; `dropToolName` leaves messages.tool_name out. */
const FIXTURE_SCRIPT = `import json, sqlite3, sys
db, rows, drop = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3] == "1"
conn = sqlite3.connect(db)
conn.execute("CREATE TABLE sessions (id TEXT, source TEXT, title TEXT, started_at REAL)")
cols = ["id INTEGER PRIMARY KEY", "session_id TEXT", "role TEXT", "content TEXT",
        "tool_call_id TEXT", "tool_calls TEXT", "timestamp REAL"]
if not drop:
    cols.append("tool_name TEXT")
conn.execute("CREATE TABLE messages (" + ", ".join(cols) + ")")
conn.execute("INSERT INTO sessions VALUES ('s1', 'telegram', 'Fix it', 0)")
for r in rows:
    keys = [k for k in r if not (drop and k == "tool_name")]
    conn.execute("INSERT INTO messages (" + ", ".join(keys) + ") VALUES ("
                 + ", ".join("?" for _ in keys) + ")", [r[k] for k in keys])
conn.commit()
conn.close()
`

function local(h: number, mi = 0): number {
  return new Date(2026, 10, 25, h, mi).getTime() / 1000
}

const CALL = JSON.stringify([
  {
    id: 'call_fg',
    type: 'function',
    function: {
      name: 'terminal',
      arguments: JSON.stringify({
        command: "cd /repo/kyron && claude -p 'TASK: fix the build'",
      }),
    },
  },
])
const OUTPUT = JSON.stringify({
  output: JSON.stringify({
    result: 'Fixed.',
    total_cost_usd: 0.12,
    duration_ms: 4000,
    session_id: 'cc-1',
  }),
  exit_code: 0,
  error: null,
})

const ROWS = [
  { id: 1, session_id: 's1', role: 'user', content: 'fix the build', timestamp: local(10) },
  { id: 2, session_id: 's1', role: 'assistant', content: '', tool_calls: CALL, timestamp: local(10, 1) },
  { id: 3, session_id: 's1', role: 'tool', tool_call_id: 'call_fg', tool_name: 'terminal', content: OUTPUT, timestamp: local(10, 2) },
  { id: 4, session_id: 's1', role: 'assistant', content: 'Done.', timestamp: local(10, 3) },
]

let dir = ''
let dbPath = ''

function buildDb(dropToolName = false) {
  execFileSync('python3', [
    '-c',
    FIXTURE_SCRIPT,
    dbPath,
    JSON.stringify(ROWS),
    dropToolName ? '1' : '0',
  ])
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-sessions-route-'))
  dbPath = path.join(dir, 'state.db')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('loadSessionDay', () => {
  it('rejects a bad session id before any query', () => {
    // a missing db would answer 404; 400 proves the check ran first
    expect(loadSessionDay('../etc', '2026-11-25', dbPath).status).toBe(400)
    expect(loadSessionDay("s1' OR 1=1", '2026-11-25', dbPath).status).toBe(400)
    expect(loadSessionDay('', '2026-11-25', dbPath).status).toBe(400)
  })

  it('rejects a bad day before any query', () => {
    expect(loadSessionDay('s1', '2026-11-5', dbPath).status).toBe(400)
    expect(loadSessionDay('s1', "2026-11-25' --", dbPath).status).toBe(400)
    expect(loadSessionDay('s1', '', dbPath).status).toBe(400)
  })

  it('answers 503 with the missing columns on schema drift', () => {
    buildDb(true)
    expect(loadSessionDay('s1', '2026-11-25', dbPath)).toEqual({
      status: 503,
      body: { error: 'schema', missing: ['messages.tool_name'] },
    })
    expect(listSessionDays(dbPath)).toEqual({
      status: 503,
      body: { error: 'schema', missing: ['messages.tool_name'] },
    })
  })

  it('builds the timeline for a day', () => {
    buildDb()
    const result = loadSessionDay(
      's1',
      '2026-11-25',
      dbPath,
      new Date(2026, 10, 25, 18),
    )
    expect(result.status).toBe(200)
    if (!('items' in result.body)) throw new Error(JSON.stringify(result))
    expect(result.body.session).toEqual({
      id: 's1',
      source: 'telegram',
      title: 'Fix it',
      day: '2026-11-25',
    })
    expect(result.body.isToday).toBe(true)
    expect(result.body.items.map((i) => i.kind)).toEqual([
      'user',
      'claude-run',
      'reply',
    ])
    expect(result.body.items[1]).toMatchObject({
      kind: 'claude-run',
      repo: 'kyron',
      status: 'done',
      answer: 'Fixed.',
      costUsd: 0.12,
      claudeSessionId: 'cc-1',
    })

    const yesterday = loadSessionDay(
      's1',
      '2026-11-25',
      dbPath,
      new Date(2026, 10, 26, 9),
    )
    expect('isToday' in yesterday.body && yesterday.body.isToday).toBe(false)
  })

  it('answers 404 for a day with no messages', () => {
    buildDb()
    expect(loadSessionDay('s1', '2026-11-20', dbPath).status).toBe(404)
    expect(loadSessionDay('nobody', '2026-11-25', dbPath).status).toBe(404)
  })
})

describe('listSessionDays', () => {
  it('lists the days', () => {
    buildDb()
    const result = listSessionDays(dbPath)
    expect(result.status).toBe(200)
    if (!('days' in result.body)) throw new Error(JSON.stringify(result))
    expect(result.body.days).toEqual([
      expect.objectContaining({
        sessionId: 's1',
        day: '2026-11-25',
        userMessages: 1,
        claudeRuns: 1,
      }),
    ])
  })

  it('answers 200 with no days when the db is missing', () => {
    const result = listSessionDays(dbPath)
    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ days: [] })
  })
})

describe('localDay', () => {
  it('formats the local date', () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })
})
