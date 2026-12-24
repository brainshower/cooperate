// Test Plan: voice-interface §4.1.8
import { expect, test } from 'vitest'
import type { CodingModelDescriptor, CodingThinkingLevel } from '../../shared/types'
const model = (levels: CodingThinkingLevel[], reasoning = true): CodingModelDescriptor => ({
  provider: 'test', id: 'test', label: 'Test', contextWindow: 0, reasoning, thinkingLevels: levels,
})
test('T-U-036 picks the lowest supported thinking level and rejects medium-only models', async () => {
  const { voiceThinking } = await import('./voiceModel')
  expect(voiceThinking(model(['off', 'low']))).toStrictEqual({ selectable: true, level: 'off' })
  expect(voiceThinking(model(['minimal', 'low']))).toStrictEqual({ selectable: true, level: 'minimal' })
  expect(voiceThinking(model(['low', 'high']))).toStrictEqual({ selectable: true, level: 'low' })
  expect(voiceThinking(model(['medium', 'high']))).toStrictEqual({ selectable: false, level: null })
  expect(voiceThinking(model([], false))).toStrictEqual({ selectable: true, level: null })
})
test('T-U-038 selects connected Gemini first, otherwise the first selectable connected model', async () => {
  const { resolveVoiceModel } = await import('./voiceModel')
  const other = model(['off'])
  const gemini = { ...model(['low']), provider: 'google', id: 'gemini-3.6-flash' }
  expect(resolveVoiceModel([other, gemini], null)).toStrictEqual(gemini)
  expect(resolveVoiceModel([other], null)).toStrictEqual(other)
  expect(resolveVoiceModel([other], { provider: 'missing', id: 'missing' })).toBeNull()
})
