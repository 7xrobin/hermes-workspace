/**
 * Read-only reader for Hermes conversations in ~/.hermes/state.db (spec 0004).
 *
 * Same style as swarm-chat-reader.ts: a `python3 -c` subprocess opens the db
 * with `?mode=ro` and prints JSON, so there is no npm sqlite dependency and no
 * way to write. Every call checks the schema first and reports missing columns
 * instead of guessing.
 *
 * Day rule: a message belongs to its local calendar day,
 * `date(timestamp, 'unixepoch', 'localtime')`.
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RawMessage } from './hermes-sessions-timeline'

export const DEFAULT_STATE_DB = path.join(os.homedir(), '.hermes', 'state.db')

export const REQUIRED_COLUMNS: Record<string, Array<string>> = {
  sessions: ['id', 'source', 'title', 'started_at'],
  messages: [
    'id',
    'session_id',
    'role',
    'content',
    'tool_call_id',
    'tool_calls',
    'tool_name',
    'timestamp',
  ],
}

/** Cap on the rows read after the day to resolve runs that cross midnight. */
export const LATER_MESSAGES_CAP = 500

export type SessionDay = {
  sessionId: string
  source: string | null
  /** YYYY-MM-DD, local time. */
  day: string
  title: string | null
  userMessages: number
  /** Estimate: assistant rows whose tool calls mention `claude -p`. */
  claudeRuns: number
  /** Epoch seconds. */
  firstAt: number
  lastAt: number
}

export type SessionInfo = {
  id: string
  source: string | null
  title: string | null
}

export type ReaderError =
  | { ok: false; kind: 'missing' }
  | { ok: false; kind: 'schema'; missing: Array<string> }
  | { ok: false; kind: 'error'; error: string }

export type SchemaResult = { ok: true } | ReaderError
export type ListDaysResult = { ok: true; days: Array<SessionDay> } | ReaderError
export type ReadDayResult =
  | {
      ok: true
      /** null when the session id is not in `sessions`. */
      session: SessionInfo | null
      dayMessages: Array<RawMessage>
      laterMessages: Array<RawMessage>
    }
  | ReaderError

const PYTHON_SCRIPT = `import json, sqlite3, sys

db_path = sys.argv[1]
mode = sys.argv[2]
required = json.loads(sys.argv[3])
NOTICE = "[IMPORTANT: Background process"

conn = sqlite3.connect("file:" + db_path + "?mode=ro", uri=True)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

def columns(table):
    return {row[1] for row in cur.execute("PRAGMA table_info(" + table + ")").fetchall()}

cols = {t: columns(t) for t in required}
missing = [t + "." + c for t, cs in required.items() for c in cs if c not in cols[t]]
if missing:
    print(json.dumps({"ok": False, "kind": "schema", "missing": missing}))
    sys.exit(0)

active = " AND m.active = 1" if "active" in cols["messages"] else ""
DAY = "date(m.timestamp, 'unixepoch', 'localtime')"

def is_notice(content):
    return isinstance(content, str) and content.startswith(NOTICE)

def first_line(content):
    if not isinstance(content, str):
        return None
    for line in content.splitlines():
        line = line.strip()
        if line:
            return line[:80]
    return None

def clean_title(title):
    if isinstance(title, str) and title.strip():
        return title.strip()
    return None

def fallback_title(session_id, day):
    rows = cur.execute(
        "SELECT m.content FROM messages m WHERE m.session_id = ? AND m.role = 'user' AND "
        + DAY + " = ?" + active + " ORDER BY m.timestamp, m.id",
        (session_id, day),
    ).fetchall()
    for r in rows:
        if not is_notice(r["content"]):
            line = first_line(r["content"])
            if line:
                return line
    return None

def raw(r):
    return {
        "id": r["id"],
        "role": r["role"] or "",
        "content": r["content"] if isinstance(r["content"], str) else (None if r["content"] is None else str(r["content"])),
        "toolCallId": r["tool_call_id"],
        "toolCalls": r["tool_calls"],
        "toolName": r["tool_name"],
        "timestamp": float(r["timestamp"] or 0),
    }

def call_names_and_ids(tool_calls):
    out = []
    if not isinstance(tool_calls, str) or not tool_calls:
        return out
    try:
        parsed = json.loads(tool_calls)
    except Exception:
        return out
    if not isinstance(parsed, list):
        return out
    for call in parsed:
        if not isinstance(call, dict):
            continue
        fn = call.get("function") if isinstance(call.get("function"), dict) else {}
        out.append((fn.get("name") or call.get("name"), call.get("id") or call.get("call_id")))
    return out

MSG_COLS = "m.id, m.role, m.content, m.tool_call_id, m.tool_calls, m.tool_name, m.timestamp"

if mode == "schema":
    print(json.dumps({"ok": True}))

elif mode == "days":
    rows = cur.execute(
        "SELECT m.session_id AS sid, " + DAY + " AS day, "
        + "SUM(CASE WHEN m.role = 'user' AND (m.content IS NULL OR substr(m.content, 1, "
        + str(len(NOTICE)) + ") != ?) THEN 1 ELSE 0 END) AS user_messages, "
        + "SUM(CASE WHEN m.tool_calls LIKE '%claude -p%' THEN 1 ELSE 0 END) AS claude_runs, "
        + "MIN(m.timestamp) AS first_at, MAX(m.timestamp) AS last_at, "
        + "s.source AS source, s.title AS title "
        + "FROM messages m LEFT JOIN sessions s ON s.id = m.session_id "
        + "WHERE m.timestamp IS NOT NULL" + active + " "
        + "GROUP BY m.session_id, day ORDER BY day DESC, last_at DESC",
        (NOTICE,),
    ).fetchall()
    days = []
    for r in rows:
        title = clean_title(r["title"]) or fallback_title(r["sid"], r["day"])
        days.append({
            "sessionId": r["sid"],
            "source": r["source"],
            "day": r["day"],
            "title": title,
            "userMessages": r["user_messages"] or 0,
            "claudeRuns": r["claude_runs"] or 0,
            "firstAt": r["first_at"],
            "lastAt": r["last_at"],
        })
    print(json.dumps({"ok": True, "days": days}))

elif mode == "day":
    session_id = sys.argv[4]
    day = sys.argv[5]
    cap = int(sys.argv[6])
    srow = cur.execute(
        "SELECT id, source, title FROM sessions WHERE id = ?", (session_id,)
    ).fetchone()
    session = None
    if srow is not None:
        session = {
            "id": srow["id"],
            "source": srow["source"],
            "title": clean_title(srow["title"]) or fallback_title(session_id, day),
        }
    day_rows = cur.execute(
        "SELECT " + MSG_COLS + " FROM messages m WHERE m.session_id = ? AND "
        + DAY + " = ?" + active + " ORDER BY m.timestamp, m.id",
        (session_id, day),
    ).fetchall()
    day_messages = [raw(r) for r in day_rows]
    # Calls made on the day whose result may land after midnight.
    day_call_ids = set()
    for r in day_rows:
        for _name, cid in call_names_and_ids(r["tool_calls"]):
            if cid:
                day_call_ids.add(cid)
    later = []
    for r in cur.execute(
        "SELECT " + MSG_COLS + " FROM messages m WHERE m.session_id = ? AND "
        + DAY + " > ?" + active + " ORDER BY m.timestamp, m.id",
        (session_id, day),
    ):
        keep = False
        if r["role"] == "tool":
            keep = r["tool_name"] == "process" or r["tool_call_id"] in day_call_ids
        elif r["role"] == "user":
            keep = is_notice(r["content"])
        elif r["tool_calls"]:
            keep = any(name == "process" for name, _cid in call_names_and_ids(r["tool_calls"]))
        if keep:
            later.append(raw(r))
            if len(later) >= cap:
                break
    print(json.dumps({
        "ok": True,
        "session": session,
        "dayMessages": day_messages,
        "laterMessages": later,
    }))

conn.close()
`

function run<T>(dbPath: string, args: Array<string>): T | ReaderError {
  if (!existsSync(dbPath)) return { ok: false, kind: 'missing' }
  try {
    const out = execFileSync(
      'python3',
      ['-c', PYTHON_SCRIPT, dbPath, ...args],
      { encoding: 'utf-8', timeout: 5_000, maxBuffer: 64 * 1024 * 1024 },
    )
    return JSON.parse(out) as T | ReaderError
  } catch (err) {
    return {
      ok: false,
      kind: 'error',
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

const REQUIRED_JSON = JSON.stringify(REQUIRED_COLUMNS)

/** Check that every column the reader relies on exists. */
export function checkSchema(dbPath: string = DEFAULT_STATE_DB): SchemaResult {
  return run<SchemaResult>(dbPath, ['schema', REQUIRED_JSON])
}

/** One row per (session, local day) with messages, newest day first. */
export function listDays(dbPath: string = DEFAULT_STATE_DB): ListDaysResult {
  return run<ListDaysResult>(dbPath, ['days', REQUIRED_JSON])
}

/**
 * That day's messages in time order, plus the later rows of the same session
 * that can resolve a run started that day: `process` calls and results,
 * background notices, and results of calls made that day.
 */
export function readDay(
  sessionId: string,
  day: string,
  dbPath: string = DEFAULT_STATE_DB,
): ReadDayResult {
  return run<ReadDayResult>(dbPath, [
    'day',
    REQUIRED_JSON,
    sessionId,
    day,
    String(LATER_MESSAGES_CAP),
  ])
}
