import { expect, test } from 'vitest'
import { activitySearchHits } from './ActivitySearchResults'
import type { ToolMessage } from './codingStore'
const search = (name: string, args: unknown, result: string): ToolMessage => ({ type: 'tool', id: 's', toolCallId: 's', name, args, result, status: 'success' })
test('resolves grep and find output against the actual searched directory', () => {
  expect(activitySearchHits(search('grep', { path: '/ws/src' }, 'a.ts:12: hit\na.ts:16: repeated'))).toStrictEqual([{ path: '/ws/src/a.ts', line: 12, snippet: 'hit' }])
  expect(activitySearchHits(search('find', { path: 'src' }, 'nested/a.ts'))).toStrictEqual([{ path: 'src/nested/a.ts' }])
  expect(activitySearchHits(search('find', { path: '/ws/src' }, '/other/b.ts'))).toStrictEqual([{ path: '/other/b.ts' }])
})
test('keeps workspace search paths and distinct first-hit snippets intact', () => {
  expect(activitySearchHits(search('workspace_search', {}, JSON.stringify({ hits: [{ path: 'a.ts', snippet: 'first' }, { path: 'a.ts', snippet: 'again' }] })))).toStrictEqual([{ path: 'a.ts', line: undefined, snippet: 'first' }])
})

test('keeps a single-file grep result on the scope file instead of appending its basename', () => {
  expect(activitySearchHits(search('grep', { path: '/ws/src/a.ts' }, 'a.ts:12: hit'), true)).toStrictEqual([{ path: '/ws/src/a.ts', line: 12, snippet: 'hit' }])
})
