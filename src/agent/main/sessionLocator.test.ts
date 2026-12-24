import { expect, test } from 'vitest'
import { formatLocator } from '../../shared/runtimeLocator'
import { sessionFileOnRuntime } from './sessionLocator'

const file = '/srv/repo/.cooperate/agent/sessions/2026-12-04_chat.jsonl'

test('a bare path saved in a remote workspace\'s chat list is the file on that server', () => {
  expect(sessionFileOnRuntime(file, 'srv_1')).toBe(formatLocator({ runtimeId: 'srv_1', path: file }))
})

test('a locator is kept as it is, so one naming another server is still refused by the caller', () => {
  const elsewhere = formatLocator({ runtimeId: 'srv_2', path: file })
  expect(sessionFileOnRuntime(elsewhere, 'srv_1')).toBe(elsewhere)
})

test('a local workspace\'s path, and anything not absolute, are unchanged', () => {
  expect(sessionFileOnRuntime(file, 'local')).toBe(file)
  expect(sessionFileOnRuntime('relative.jsonl', 'srv_1')).toBe('relative.jsonl')
})
