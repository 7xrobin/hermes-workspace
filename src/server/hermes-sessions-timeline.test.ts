import { describe, expect, it } from 'vitest'
import { buildTimeline } from './hermes-sessions-timeline'
import type {
  ClaudeRun,
  RawMessage,
  TimelineItem,
} from './hermes-sessions-timeline'

// Fixtures are trimmed copies of real ~/.hermes/state.db rows
// (messages 2123, 2124, 2141, 2151, 2152, 2153, 2154).

const T0 = 1795720568.606623889 // message 2151

function call(
  id: number,
  timestamp: number,
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>,
  content = '',
): RawMessage {
  return {
    id,
    role: 'assistant',
    content,
    toolCallId: null,
    toolCalls: JSON.stringify(
      calls.map((c) => ({
        id: c.id,
        call_id: c.id,
        response_item_id: `fc_${c.id}`,
        type: 'function',
        function: { name: c.name, arguments: JSON.stringify(c.args) },
      })),
    ),
    toolName: null,
    timestamp,
  }
}

function toolResult(
  id: number,
  timestamp: number,
  toolCallId: string,
  toolName: string,
  content: unknown,
): RawMessage {
  return {
    id,
    role: 'tool',
    content: typeof content === 'string' ? content : JSON.stringify(content),
    toolCallId,
    toolCalls: null,
    toolName,
    timestamp,
  }
}

function text(
  id: number,
  role: string,
  timestamp: number,
  content: string,
): RawMessage {
  return {
    id,
    role,
    content,
    toolCallId: null,
    toolCalls: null,
    toolName: null,
    timestamp,
  }
}

function runs(items: Array<TimelineItem>): Array<ClaudeRun> {
  return items.filter((i): i is ClaudeRun => i.kind === 'claude-run')
}

const FILE_COMMAND =
  'TASK=$(cat /tmp/kyron-tips-task.txt) && claude -p "$TASK" --session-id 1eb7f204-8226-4079-84ee-93781f1cd0af --permission-mode acceptEdits --allowedTools \'Read,Edit,Write,Bash\' --output-format json 2>&1'

// message 2151 + 2152: background run, prompt from a file
const fileCall = call(2151, T0, [
  {
    id: 'call_0d1d394aef8145a5b6d36254',
    name: 'terminal',
    args: {
      background: true,
      command: FILE_COMMAND,
      notify_on_complete: true,
      timeout: 600,
      workdir: '/Users/robin/Dev/Projects/kyron/kyron-app',
    },
  },
])
const fileStart = toolResult(
  2152,
  T0 + 0.2,
  'call_0d1d394aef8145a5b6d36254',
  'terminal',
  {
    output: 'Background process started',
    session_id: 'proc_4be525e252cf',
    pid: 11808,
    exit_code: 0,
    error: null,
    notify_on_complete: true,
  },
)
// message 2153
const reply = text(
  2153,
  'assistant',
  T0 + 2.6,
  'Re-dispatched with a shorter prompt to avoid the shell quoting issue!',
)
// message 2154: the "exited" notice form (JSON trimmed)
const FAILED_JSON = JSON.stringify({
  session_id: '1eb7f204-8226-4079-84ee-93781f1cd0af',
  total_cost_usd: 0,
  is_error: true,
  result:
    'Failed to authenticate: OAuth session expired and could not be refreshed',
  type: 'result',
  duration_ms: 91,
})
const exitedNotice = text(
  2154,
  'user',
  T0 + 7.6,
  `[IMPORTANT: Background process proc_4be525e252cf exited (exit code 1).\nCommand: ${FILE_COMMAND}\nOutput:\n(eval):1: can't change option: zle\n(eval):1: can't change option: zle\n${FAILED_JSON}\n]`,
)

describe('buildTimeline', () => {
  it('resolves a foreground run from its tool result', () => {
    const items = buildTimeline([
      text(1, 'user', 100, 'fix the bug'),
      call(2, 101, [
        {
          id: 'call_fg',
          name: 'terminal',
          args: {
            command:
              "cd /Users/robin/Dev/Projects/kyron/kyron-app && claude -p 'TASK: fix it' --output-format json",
          },
        },
      ]),
      toolResult(3, 161, 'call_fg', 'terminal', {
        output: JSON.stringify({
          type: 'result',
          is_error: false,
          result: 'Fixed the bug.',
          total_cost_usd: 0.42,
          duration_ms: 59000,
          session_id: 'aaaaaaaa-1111-2222-3333-444444444444',
        }),
        exit_code: 0,
        error: null,
      }),
    ])
    expect(items.map((i) => i.kind)).toEqual(['user', 'claude-run'])
    const [run] = runs(items)
    expect(run).toMatchObject({
      callId: 'call_fg',
      repo: 'kyron-app',
      background: false,
      status: 'done',
      exitCode: 0,
      task: 'TASK: fix it',
      taskIsCommand: false,
      answer: 'Fixed the bug.',
      costUsd: 0.42,
      durationMs: 59000,
      claudeSessionId: 'aaaaaaaa-1111-2222-3333-444444444444',
    })
    expect(run.procId).toBeUndefined()
  })

  it('resolves a background run by the latest process result (message 2123/2124)', () => {
    const start = 1795700000
    const items = buildTimeline([
      call(10, start, [
        {
          id: 'call_bg',
          name: 'terminal',
          args: {
            background: true,
            command:
              "claude -p 'TASK: Execute the 0152 knowledge units plan.' --output-format json",
          },
        },
      ]),
      toolResult(11, start + 0.2, 'call_bg', 'terminal', {
        output: 'Background process started',
        session_id: 'proc_cab5263cf1bc',
        pid: 1,
        exit_code: 0,
        error: null,
        notify_on_complete: true,
      }),
      call(12, start + 60, [
        {
          id: 'call_wait',
          name: 'process',
          args: { action: 'wait', session_id: 'proc_cab5263cf1bc' },
        },
      ]),
      toolResult(13, start + 120, 'call_wait', 'process', {
        status: 'timeout',
        command: 'claude -p …',
        output: '',
        timeout_note: 'clamped',
      }),
      call(2123, start + 3000, [
        {
          id: 'call_3868facd91c240bb95b63354',
          name: 'process',
          args: { action: 'log', limit: 5, session_id: 'proc_cab5263cf1bc' },
        },
      ]),
      toolResult(
        2124,
        start + 3000.5,
        'call_3868facd91c240bb95b63354',
        'process',
        {
          session_id: 'proc_cab5263cf1bc',
          command: "claude -p 'TASK: Execute the 0152 knowledge units plan.'",
          status: 'exited',
          output: JSON.stringify({
            type: 'result',
            is_error: false,
            result: 'Plan executed. ✨',
            total_cost_usd: 3.5,
            duration_ms: 2750940,
            session_id: 'bbbbbbbb-1111-2222-3333-444444444444',
          }),
          total_lines: 3,
          showing: '3 lines',
        },
      ),
    ])
    const [run] = runs(items)
    expect(run).toMatchObject({
      background: true,
      procId: 'proc_cab5263cf1bc',
      status: 'done',
      answer: 'Plan executed. ✨',
      costUsd: 3.5,
      durationMs: 2750940,
      claudeSessionId: 'bbbbbbbb-1111-2222-3333-444444444444',
    })
    // The process calls fold into one tools item between the card and the end.
    const tools = items.filter((i) => i.kind === 'tools')
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({ count: 2, byName: { process: 2 } })
  })

  it('reads the proc id when text follows the start JSON (message 2103–2107)', () => {
    const start = 1795627971.142698
    const items = buildTimeline([
      call(2102, start, [
        {
          id: 'call_fb7e3a37c8aa4c7fb41025cd',
          name: 'terminal',
          args: {
            background: true,
            command:
              "cd /Users/robin/Dev/Projects/kyron/kyron-app && claude -p 'TASK: Debug why the Optimize screen shows no tips.' --output-format json",
          },
        },
      ]),
      toolResult(
        2103,
        start + 0.1,
        'call_fb7e3a37c8aa4c7fb41025cd',
        'terminal',
        `${JSON.stringify({
          output: 'Background process started',
          session_id: 'proc_c017f397779d',
          pid: 50140,
          exit_code: 0,
          error: null,
          notify_on_complete: true,
        })}\n\n[Subdirectory context discovered: Dev/Projects/kyron/kyron-app/CLAUDE.md] # kyron-app {not json`,
      ),
      call(2106, start + 54, [
        {
          id: 'call_472a7bdc94004f80a33ec07c',
          name: 'process',
          args: { action: 'log', limit: 5, session_id: 'proc_c017f397779d' },
        },
      ]),
      toolResult(2107, start + 54.2, 'call_472a7bdc94004f80a33ec07c', 'process', {
        session_id: 'proc_c017f397779d',
        status: 'exited',
        output: `(eval):1: can't change option: zle\n${JSON.stringify({
          type: 'result',
          is_error: false,
          result: 'I found the cause.',
          total_cost_usd: 0.55,
          session_id: '9426095a-40df-4718-9370-3222b441820b',
        })}`,
      }),
    ])
    const [run] = runs(items)
    expect(run).toMatchObject({
      procId: 'proc_c017f397779d',
      status: 'done',
      answer: 'I found the cause.',
      costUsd: 0.55,
      repo: 'kyron-app',
    })
  })

  it('resolves a background run only by an "exited" notice; prompt from a file (2151–2154)', () => {
    const items = buildTimeline([fileCall, fileStart, reply, exitedNotice])
    expect(items.map((i) => i.kind)).toEqual(['claude-run', 'reply'])
    const [run] = runs(items)
    expect(run).toMatchObject({
      callId: 'call_0d1d394aef8145a5b6d36254',
      repo: 'kyron-app',
      background: true,
      procId: 'proc_4be525e252cf',
      status: 'failed',
      exitCode: 1,
      task: FILE_COMMAND,
      taskIsCommand: true,
      answer:
        'Failed to authenticate: OAuth session expired and could not be refreshed',
      costUsd: 0,
      durationMs: 91,
      claudeSessionId: '1eb7f204-8226-4079-84ee-93781f1cd0af',
    })
  })

  it('resolves a background run by a "completed normally" notice with non-JSON output', () => {
    const start = 1795600000
    const items = buildTimeline([
      call(20, start, [
        {
          id: 'call_ok',
          name: 'terminal',
          args: {
            background: true,
            command:
              "claude -p 'BUG REPORT: savings card overlaps' --session-id 26998ad7-cb45-425b-a4e8-9f4e421f494a",
          },
        },
      ]),
      toolResult(21, start + 0.1, 'call_ok', 'terminal', {
        output: 'Background process started',
        session_id: 'proc_3de2d6fbea7b',
        exit_code: 0,
        notify_on_complete: true,
      }),
      text(
        22,
        'user',
        start + 30,
        "[IMPORTANT: Background process proc_3de2d6fbea7b completed normally (exit code 0).\nCommand: claude -p 'BUG REPORT: savings card overlaps'\nOutput:\nFixed the card layout.\n]",
      ),
    ])
    expect(items.map((i) => i.kind)).toEqual(['claude-run'])
    const [run] = runs(items)
    expect(run).toMatchObject({
      status: 'done',
      exitCode: 0,
      task: 'BUG REPORT: savings card overlaps',
      taskIsCommand: false,
      rawOutput: 'Fixed the card layout.',
      durationMs: 30000,
      claudeSessionId: '26998ad7-cb45-425b-a4e8-9f4e421f494a',
      repo: null,
    })
    expect(run.answer).toBeUndefined()
    expect(run.costUsd).toBeUndefined()
  })

  it('keeps raw text when a foreground output is not JSON', () => {
    const items = buildTimeline([
      call(30, 100, [
        {
          id: 'c',
          name: 'terminal',
          args: { command: 'claude --print "say hi"' },
        },
      ]),
      toolResult(31, 105, 'c', 'terminal', {
        output: '{not json\nhi there',
        exit_code: 0,
        error: null,
      }),
    ])
    const [run] = runs(items)
    expect(run).toMatchObject({
      status: 'done',
      task: 'say hi',
      rawOutput: '{not json\nhi there',
      durationMs: 5000,
    })
    expect(run.answer).toBeUndefined()
  })

  it('shows a run with no result yet as running', () => {
    const items = buildTimeline([fileCall, fileStart, reply])
    const [run] = runs(items)
    expect(run).toMatchObject({
      status: 'running',
      procId: 'proc_4be525e252cf',
      claudeSessionId: '1eb7f204-8226-4079-84ee-93781f1cd0af',
    })
    expect(run.exitCode).toBeUndefined()
    expect(run.durationMs).toBeUndefined()
  })

  it('finds the result of a run that crosses midnight in laterMessages', () => {
    const items = buildTimeline([fileCall, fileStart, reply], [exitedNotice])
    const [run] = runs(items)
    expect(run.status).toBe('failed')
    expect(run.exitCode).toBe(1)
    expect(items.some((i) => i.kind === 'notice')).toBe(false)
  })

  it('folds non-Claude tool calls between text items, with counts', () => {
    const items = buildTimeline([
      text(1, 'user', 1, 'look around'),
      call(2, 2, [
        { id: 'a', name: 'terminal', args: { command: 'ls' } },
        { id: 'b', name: 'read_file', args: { path: 'x' } },
      ]),
      toolResult(3, 3, 'a', 'terminal', { output: 'x', exit_code: 0 }),
      call(4, 4, [
        { id: 'c', name: 'terminal', args: { command: 'git status' } },
      ]),
      text(5, 'assistant', 5, 'Found it.'),
      call(6, 6, [{ id: 'd', name: 'read_file', args: { path: 'y' } }]),
    ])
    expect(items.map((i) => i.kind)).toEqual([
      'user',
      'tools',
      'reply',
      'tools',
    ])
    expect(items[1]).toMatchObject({
      count: 3,
      byName: { terminal: 2, read_file: 1 },
      calls: [
        { name: 'terminal', command: 'ls' },
        { name: 'read_file' },
        { name: 'terminal', command: 'git status' },
      ],
    })
    expect(items[3]).toMatchObject({ count: 1, byName: { read_file: 1 } })
  })

  it('shows a stray notice as a notice, never as a user message', () => {
    const items = buildTimeline([exitedNotice])
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      kind: 'notice',
      procId: 'proc_4be525e252cf',
      exitCode: 1,
      text: 'IMPORTANT: Background process proc_4be525e252cf exited (exit code 1).',
    })
  })

  it('never throws on unknown shapes', () => {
    const items = buildTimeline([
      {
        id: 1,
        role: 'assistant',
        content: null,
        toolCallId: null,
        toolCalls: '{broken',
        toolName: null,
        timestamp: 1,
      },
      call(2, 2, [
        { id: 'x', name: 'terminal', args: { command: 'claude -p' } },
      ]),
      toolResult(3, 3, 'x', 'terminal', 'plain text, not json'),
      {
        id: 4,
        role: 'system',
        content: 'sys',
        toolCallId: null,
        toolCalls: null,
        toolName: null,
        timestamp: 4,
      },
    ])
    const [run] = runs(items)
    expect(run).toMatchObject({
      taskIsCommand: true,
      status: 'done',
      rawOutput: 'plain text, not json',
    })
  })
})
