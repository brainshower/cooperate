import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getSupportedThinkingLevels, type Model, type SimpleStreamOptions } from '@earendil-works/pi-ai'
import { GOOGLE_MODELS } from '@earendil-works/pi-ai/providers/google.models'
import { streamSimple } from '@earendil-works/pi-ai/api/google-generative-ai'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'

const CAPTURE_STOP = 'Cate offline Google request capture complete'
const reasoningCases = ['unset', 'off', 'minimal', 'low', 'medium', 'high'] as const
type ReasoningCase = typeof reasoningCases[number]
const forbiddenSamplingFields = ['temperature', 'topP', 'topK', 'top_p', 'top_k']

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request in offline Google test') }))
})
afterEach(() => vi.unstubAllGlobals())

function requireModel(id: string): Model<'google-generative-ai'> {
  const model = Object.values(GOOGLE_MODELS).find(candidate => candidate.id === id)
  if (!model) throw new Error(`Required Google compatibility model missing from Pi catalog: ${id}`)
  return model
}

async function captureConfig(id: string, reasoning: ReasoningCase) {
  let captured: Record<string, unknown> | undefined
  const onPayload = vi.fn((payload: unknown) => {
    const request = payload as { config: Record<string, unknown> }
    captured = request.config
    throw new Error(CAPTURE_STOP)
  })
  // Pi's agent core represents the UI's "off" setting as undefined reasoning.
  // Keep unset (no property) separate from that explicit undefined value.
  const options: SimpleStreamOptions = {
    apiKey: 'cate-offline-placeholder',
    onPayload,
    maxRetries: 0,
    ...(reasoning === 'unset' ? {} : { reasoning: reasoning === 'off' ? undefined : reasoning }),
  }
  const result = await streamSimple(requireModel(id), normalizeContext({
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }], timestamp: 0 }],
  }), options).result()

  expect(onPayload).toHaveBeenCalledTimes(1)
  expect(result.stopReason).toBe('error')
  expect(result.errorMessage).toBe(CAPTURE_STOP)
  expect(globalThis.fetch).not.toHaveBeenCalled()
  expect(captured).toBeDefined()
  if (!captured) throw new Error('Google adapter did not provide a request configuration')
  for (const field of forbiddenSamplingFields) expect(captured).not.toHaveProperty(field)
  return captured
}

describe.each([
  { id: 'gemini-3.1-pro-preview', levels: ['low', 'medium', 'high'], minimum: 'LOW' },
  { id: 'gemini-3.6-flash', levels: ['minimal', 'low', 'medium', 'high'], minimum: 'MINIMAL' },
  { id: 'gemini-3.7-flash', levels: ['low', 'medium', 'high'], minimum: 'LOW' },
  { id: 'gemini-3.8-flash', levels: ['low', 'medium', 'high'], minimum: 'LOW' },
])('$id request compatibility', ({ id, levels, minimum }) => {
  it('advertises only the supported thinking levels', () => {
    expect(getSupportedThinkingLevels(requireModel(id))).toStrictEqual(levels)
  })

  it.each(reasoningCases)('uses a supported thinking level without deprecated fields for %s', async reasoning => {
    const config = await captureConfig(id, reasoning)
    const thinking = config.thinkingConfig
    const expected = reasoning === 'unset' || reasoning === 'off' || reasoning === 'minimal'
      ? minimum : reasoning.toUpperCase()
    expect(thinking).toHaveProperty('thinkingLevel', expected)
    expect(thinking).not.toHaveProperty('thinkingBudget')
    expect(thinking).not.toHaveProperty('thinking_budget')
  })
})

describe('Gemini 2.5 budget compatibility', () => {
  it.each(reasoningCases)('preserves the legacy budget format for %s', async reasoning => {
    const config = await captureConfig('gemini-2.5-flash', reasoning)
    const thinking = config.thinkingConfig as Record<string, unknown>
    expect(thinking).toHaveProperty('thinkingBudget')
    expect(thinking).not.toHaveProperty('thinkingLevel')
    expect(thinking).not.toHaveProperty('thinking_level')
    if (reasoning === 'off' || reasoning === 'unset') {
      expect(thinking.thinkingBudget).toBe(0)
    } else {
      expect(thinking.thinkingBudget).toBeGreaterThan(0)
    }
  })
})
