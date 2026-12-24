// Test Plan: pi-agent-panel §4.3.7
import { expect, test } from 'vitest'
import { costRule } from './costRule'
import { formatEstimatedCost } from '../../shared/agentFormat'
const message = (provider: string, total: number) => ({ provider, usage: { cost: { total } } })
test('T-U-092 T-U-109 charges only positive API-key messages; mixed, OAuth, unknown and zero sessions', () => {
  expect(costRule([message('key', 1.42), message('account', 10)], { key: 'api_key', account: 'oauth' })).toStrictEqual({ cost: { usd: 1.42, estimate: true } })
  expect(costRule([message('key', 0)], { key: 'api_key' })).toStrictEqual({ costAbsentReason: 'none' })
  expect(costRule([message('local', 100)], {})).toStrictEqual({ costAbsentReason: 'none' })
  expect(costRule([], {})).toStrictEqual({ costAbsentReason: 'none' })
  expect(formatEstimatedCost(1.42)).toBe('~$1.42 est.')
})
test('T-U-130 account labels follow the latest assistant provider, including the fixed map and registry fallback', () => {
  for (const [id, name] of [['anthropic', 'Claude'], ['openai-codex', 'ChatGPT'], ['github-copilot', 'Copilot'], ['other', 'Other']]) {
    expect(costRule([message('anthropic', 1), message(id, 2)], { anthropic: 'oauth', [id]: 'oauth' }, { other: 'Other (Account)' })).toStrictEqual({ costAbsentReason: 'account', costAbsentProvider: name })
  }
})
