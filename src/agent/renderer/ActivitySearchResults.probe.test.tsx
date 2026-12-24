// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, vi, test } from 'vitest'
import { ActivityNavigationProvider } from './activityNavigation'
import { ActivitySearchResults } from './ActivitySearchResults'
import type { ToolMessage } from './codingStore'
import { render, type Rendered } from './test-support/overviewFixtures'

const search: ToolMessage = {
  type: 'tool', id: 'search', toolCallId: 'search', name: 'grep', status: 'success',
  args: { path: '/workspace/src/index.ts' }, result: 'index.ts:4:match',
}

let view: Rendered | undefined
afterEach(() => { view?.unmount(); view = undefined })

test('uses a non-throwing probe to recognize a single-file search scope', async () => {
  const fsProbe = vi.fn(async () => ({ status: 'ok' as const, isFile: true, isDirectory: false }))
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {
    fsHomeDirectory: vi.fn(async () => '/home/test'), fsProbe,
  } })
  view = render(<ActivityNavigationProvider workspaceId="ws" rootPath="/workspace"><ActivitySearchResults msg={search} /></ActivityNavigationProvider>)
  await act(async () => {})
  expect(fsProbe).toHaveBeenCalledWith('/workspace/src/index.ts', 'ws')
  expect(view.host.querySelector('[data-activity-search-results]')).not.toBeNull()
})
