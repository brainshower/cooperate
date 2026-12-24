import { describe, expect, it } from 'vitest'
import { answerCatchUp, answerSoFar } from './answerSoFar'

const piece = (delta: string) => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } })
const run = (events: Array<{ type: string; [key: string]: unknown }>) => events.reduce<string | undefined>(answerSoFar, undefined)

describe('REQ-006 AC4 the answer a running chat is writing', () => {
  it('is the text of every piece since the answer started', () => {
    expect(run([{ type: 'message_start', message: { role: 'assistant' } }, piece('word0 wo'), piece('rd1')])).toBe('word0 word1')
  })

  it('is nothing once the answer ends, or before one starts', () => {
    expect(run([{ type: 'message_start', message: { role: 'assistant' } }, piece('done'), { type: 'message_end' }])).toBeUndefined()
    expect(run([{ type: 'message_start', message: { role: 'user' } }, piece('stray')])).toBeUndefined()
  })

  it('leaves thinking out', () => {
    expect(run([{ type: 'message_start', message: { role: 'assistant' } }, { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'hmm' } }, piece('Hi')])).toBe('Hi')
  })

  it('is sent to one joining mid-answer as the answer\'s start and one piece; nothing when no answer is being written', () => {
    expect(answerCatchUp('word0 word1')).toStrictEqual([
      { type: 'message_start', message: { role: 'assistant', content: [] } },
      piece('word0 word1'),
    ])
    expect(answerCatchUp('')).toStrictEqual([{ type: 'message_start', message: { role: 'assistant', content: [] } }])
    expect(answerCatchUp(undefined)).toStrictEqual([])
  })
})
