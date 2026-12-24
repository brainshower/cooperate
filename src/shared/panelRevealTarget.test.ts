import { expect, test } from 'vitest'
import { validPanelRevealTarget } from './panelRevealTarget'

test('T-U-026 a reveal target takes a comment index only as a non-negative integer', () => {
  expect(validPanelRevealTarget({ cardId: 'crd_000001', comment: 0 })).toBe(true)
  expect(validPanelRevealTarget({ nodeId: 'nod_000001', comment: 7 })).toBe(true)
  for (const comment of [-1, 1.5, '2', null, Number.NaN]) expect(validPanelRevealTarget({ cardId: 'crd_000001', comment }), String(comment)).toBe(false)
})

test('T-U-026 (chat search): a message target needs a chat, a known role and short strings', () => {
  expect(validPanelRevealTarget({ message: { chatId: 'c1', role: 'assistant', entryId: 'a1b2c3d4', text: 'the reply', terms: ['vendor'] } })).toBe(true)
  expect(validPanelRevealTarget({ message: { chatId: 'c1', role: 'tool', toolCallId: 'call_1', text: '' } })).toBe(true)
  for (const message of [
    { role: 'user', text: 'x' },
    { chatId: 'c1', role: 'system', text: 'x' },
    { chatId: 'c1', role: 'user', text: 'x'.repeat(4001) },
    { chatId: 'c1', role: 'user', text: 'x', terms: 'vendor' },
    { chatId: 'c1', role: 'user', text: 'x', extra: 1 },
    'c1',
  ]) expect(validPanelRevealTarget({ message }), JSON.stringify(message).slice(0, 60)).toBe(false)
})
