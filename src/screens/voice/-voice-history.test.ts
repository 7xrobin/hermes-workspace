import { describe, expect, it } from 'vitest'
import { voiceSearchSchema } from '../../routes/voice'
import { historyToTurns } from './voice-screen'
import type { ChatMessage } from '../chat/types'

describe('voiceSearchSchema', () => {
  it('keeps a session key', () => {
    expect(
      voiceSearchSchema.parse({ session: '20260907_123853_03da1b' }),
    ).toEqual({ session: '20260907_123853_03da1b' })
  })

  it('treats a missing session as the current talk', () => {
    expect(voiceSearchSchema.parse({})).toEqual({})
  })

  it('drops an empty or blank session', () => {
    expect(voiceSearchSchema.parse({ session: '' }).session).toBeUndefined()
    expect(voiceSearchSchema.parse({ session: '   ' }).session).toBeUndefined()
  })

  it('drops a session that is not a string instead of throwing', () => {
    expect(voiceSearchSchema.parse({ session: 42 }).session).toBeUndefined()
    expect(voiceSearchSchema.parse({ session: ['a'] }).session).toBeUndefined()
  })
})

describe('historyToTurns', () => {
  it('maps user and assistant text messages in order', () => {
    const messages: Array<ChatMessage> = [
      { id: 'm1', role: 'user', content: [{ type: 'text', text: 'hello' }] },
      {
        id: 'm2',
        role: 'assistant',
        content: [{ type: 'text', text: 'hi there' }],
      },
    ]
    expect(historyToTurns(messages)).toEqual([
      { id: 'm1', role: 'user', text: 'hello' },
      { id: 'm2', role: 'assistant', text: 'hi there' },
    ])
  })

  it('skips tool results and tool-call-only assistant steps', () => {
    const messages: Array<ChatMessage> = [
      { id: 'm1', role: 'user', content: [{ type: 'text', text: 'run it' }] },
      {
        id: 'm2',
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'c1', name: 'terminal', arguments: {} },
        ],
      },
      {
        id: 'm3',
        role: 'tool',
        content: [{ type: 'text', text: '{"ok":true}' }],
      },
      {
        id: 'm4',
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
      },
    ]
    expect(historyToTurns(messages).map((t) => t.id)).toEqual(['m1', 'm4'])
  })

  it('falls back to a top-level text field', () => {
    const messages: Array<ChatMessage> = [
      { id: 'm1', role: 'user', text: 'from telegram' },
    ]
    expect(historyToTurns(messages)).toEqual([
      { id: 'm1', role: 'user', text: 'from telegram' },
    ])
  })

  it('gives messages without an id a stable index id', () => {
    const messages: Array<ChatMessage> = [
      { role: 'user', content: [{ type: 'text', text: 'a' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'b' }] },
    ]
    expect(historyToTurns(messages).map((t) => t.id)).toEqual([
      'history-0',
      'history-1',
    ])
  })

  it('returns nothing for a missing message list', () => {
    expect(historyToTurns(undefined)).toEqual([])
    expect(historyToTurns(null)).toEqual([])
  })
})
