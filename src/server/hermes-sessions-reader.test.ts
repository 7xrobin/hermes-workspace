import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkSchema, listDays, readDay } from './hermes-sessions-reader'

type Row = Record<string, unknown>

/** Builds a state.db at dbPath with the given tables and rows. */
const FIXTURE_SCRIPT = `import json, sqlite3, sys
spec = json.loads(sys.argv[2])
conn = sqlite3.connect(sys.argv[1])
for table, t in spec.items():
    conn.execute("CREATE TABLE " + table + " (" + ", ".join(t["columns"]) + ")")
    for row in t["rows"]:
        keys = list(row.keys())
        conn.execute(
            "INSERT INTO " + table + " (" + ", ".join(keys) + ") VALUES ("
            + ", ".join("?" for _ in keys) + ")",
            [row[k] for k in keys],
        )
conn.commit()
conn.close()
`

const SESSION_COLS = ['id TEXT', 'source TEXT', 'title TEXT', 'started_at REAL']
const MESSAGE_COLS = [
  'id INTEGER PRIMARY KEY',
  'session_id TEXT',
  'role TEXT',
  'content TEXT',
  'tool_call_id TEXT',
  'tool_calls TEXT',
  'tool_name TEXT',
  'timestamp REAL',
  'active INTEGER DEFAULT 1',
]

function buildDb(
  dbPath: string,
  spec: Record<string, { columns: Array<string>; rows: Array<Row> }>,
) {
  execFileSync('python3', ['-c', FIXTURE_SCRIPT, dbPath, JSON.stringify(spec)])
}

/** Epoch seconds of a local wall-clock time. */
function local(y: number, mo: number, d: number, h: number, mi = 0): number {
  return new Date(y, mo - 1, d, h, mi).getTime() / 1000
}

const CLAUDE_CALL = JSON.stringify([
  {
    id: 'call_bg',
    type: 'function',
    function: {
      name: 'terminal',
      arguments: JSON.stringify({
        command: "cd /repo/kyron && claude -p 'TASK: fix it'",
        background: true,
      }),
    },
  },
])
const PROCESS_CALL = JSON.stringify([
  {
    id: 'call_proc',
    type: 'function',
    function: {
      name: 'process',
      arguments: JSON.stringify({ action: 'wait', session_id: 'proc_abc' }),
    },
  },
])
const NOTICE =
  '[IMPORTANT: Background process proc_abc completed normally (exit code 0)\nCommand: claude -p\nOutput:\n{}]'

let dir = ''
let dbPath = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-sessions-reader-'))
  dbPath = path.join(dir, 'state.db')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function standardDb() {
  const d1 = (h: number, mi = 0) => local(2026, 11, 24, h, mi)
  const d2 = (h: number, mi = 0) => local(2026, 11, 25, h, mi)
  buildDb(dbPath, {
    sessions: {
      columns: SESSION_COLS,
      rows: [
        { id: 's_titled', source: 'telegram', title: 'Fix kyron', started_at: d1(9) },
        { id: 's_untitled', source: 'cli', title: '', started_at: d2(8) },
      ],
    },
    messages: {
      columns: MESSAGE_COLS,
      rows: [
        // s_titled, day 1
        { id: 1, session_id: 's_titled', role: 'user', content: 'please fix', timestamp: d1(10) },
        { id: 2, session_id: 's_titled', role: 'assistant', content: '', tool_calls: CLAUDE_CALL, timestamp: d1(10, 1) },
        { id: 3, session_id: 's_titled', role: 'tool', tool_call_id: 'call_bg', tool_name: 'terminal', content: '{"output": "Background process started", "session_id": "proc_abc"}', timestamp: d1(10, 2) },
        { id: 4, session_id: 's_titled', role: 'user', content: NOTICE, timestamp: d1(10, 30) },
        { id: 5, session_id: 's_titled', role: 'user', content: 'inactive', timestamp: d1(10, 40), active: 0 },
        // s_titled, day 2: unrelated chatter plus a process call/result
        { id: 6, session_id: 's_titled', role: 'user', content: 'how did it go?', timestamp: d2(9) },
        { id: 7, session_id: 's_titled', role: 'assistant', content: '', tool_calls: PROCESS_CALL, timestamp: d2(9, 1) },
        { id: 8, session_id: 's_titled', role: 'tool', tool_call_id: 'call_proc', tool_name: 'process', content: '{"status": "exited", "exit_code": 0}', timestamp: d2(9, 2) },
        { id: 9, session_id: 's_titled', role: 'assistant', content: 'done', timestamp: d2(9, 3) },
        // s_untitled, day 2
        { id: 10, session_id: 's_untitled', role: 'user', content: NOTICE, timestamp: d2(11) },
        { id: 11, session_id: 's_untitled', role: 'user', content: '\n  Deploy the site now\nwith details', timestamp: d2(11, 5) },
        { id: 12, session_id: 's_untitled', role: 'assistant', content: 'ok', timestamp: d2(11, 6) },
      ],
    },
  })
}

describe('checkSchema', () => {
  it('is ok on a complete schema', () => {
    standardDb()
    expect(checkSchema(dbPath)).toEqual({ ok: true })
  })

  it('reports a missing column as a schema error', () => {
    buildDb(dbPath, {
      sessions: { columns: SESSION_COLS, rows: [] },
      messages: {
        columns: MESSAGE_COLS.filter((c) => !c.startsWith('tool_name')),
        rows: [],
      },
    })
    expect(checkSchema(dbPath)).toEqual({
      ok: false,
      kind: 'schema',
      missing: ['messages.tool_name'],
    })
    expect(listDays(dbPath)).toMatchObject({ ok: false, kind: 'schema' })
    expect(readDay('s', '2026-11-24', dbPath)).toMatchObject({
      ok: false,
      kind: 'schema',
    })
  })

  it('reports a missing db', () => {
    const gone = path.join(dir, 'nope.db')
    expect(checkSchema(gone)).toEqual({ ok: false, kind: 'missing' })
    expect(listDays(gone)).toEqual({ ok: false, kind: 'missing' })
    expect(readDay('s', '2026-11-24', gone)).toEqual({ ok: false, kind: 'missing' })
    expect(fs.existsSync(gone)).toBe(false)
  })
})

describe('listDays', () => {
  it('groups by session and local day, newest day first', () => {
    standardDb()
    const result = listDays(dbPath)
    if (!result.ok) throw new Error(JSON.stringify(result))
    expect(result.days.map((d) => [d.sessionId, d.day])).toEqual([
      ['s_untitled', '2026-11-25'],
      ['s_titled', '2026-11-25'],
      ['s_titled', '2026-11-24'],
    ])
    const [untitled, titledD2, titledD1] = result.days
    // a notice is not a user message; the inactive row is ignored
    expect(titledD1).toMatchObject({
      source: 'telegram',
      title: 'Fix kyron',
      userMessages: 1,
      claudeRuns: 1,
      firstAt: local(2026, 11, 24, 10),
      lastAt: local(2026, 11, 24, 10, 30),
    })
    expect(titledD2).toMatchObject({ userMessages: 1, claudeRuns: 0 })
    // title fallback: first line of the first non-notice user message
    expect(untitled).toMatchObject({
      source: 'cli',
      title: 'Deploy the site now',
      userMessages: 1,
    })
  })
})

describe('readDay', () => {
  it('returns the day in order plus the later rows that resolve runs', () => {
    standardDb()
    const result = readDay('s_titled', '2026-11-24', dbPath)
    if (!result.ok) throw new Error(JSON.stringify(result))
    expect(result.session).toEqual({
      id: 's_titled',
      source: 'telegram',
      title: 'Fix kyron',
    })
    expect(result.dayMessages.map((m) => m.id)).toEqual([1, 2, 3, 4])
    expect(result.dayMessages[1]).toMatchObject({
      role: 'assistant',
      toolCalls: CLAUDE_CALL,
      toolCallId: null,
      toolName: null,
      timestamp: local(2026, 11, 24, 10, 1),
    })
    // only the process call and its result; not the chatter
    expect(result.laterMessages.map((m) => m.id)).toEqual([7, 8])
  })

  it('uses the title fallback and handles an unknown session', () => {
    standardDb()
    const result = readDay('s_untitled', '2026-11-25', dbPath)
    if (!result.ok) throw new Error(JSON.stringify(result))
    expect(result.session?.title).toBe('Deploy the site now')
    expect(result.dayMessages.map((m) => m.id)).toEqual([10, 11, 12])

    const none = readDay('nobody', '2026-11-25', dbPath)
    expect(none).toEqual({
      ok: true,
      session: null,
      dayMessages: [],
      laterMessages: [],
    })
  })
})
