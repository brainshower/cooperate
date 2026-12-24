// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, vi, test } from 'vitest'
import { ActivityNavigationProvider, useActivityNavigation } from './activityNavigation'
import type { ToolMessage } from './codingStore'
import { render, type Rendered } from './test-support/overviewFixtures'

const message: ToolMessage = {
  type: 'tool', id: 'tool', toolCallId: 'call', name: 'read',
  args: { path: '/outside/SKILL.md' }, status: 'success',
}

function Row() {
  const activity = useActivityNavigation(message)
  return <div data-unavailable>{activity.unavailable}</div>
}

let view: Rendered | undefined
afterEach(() => { view?.unmount(); view = undefined })

test.each([
  ['missing', 'File not found'],
  ['denied', 'File access unavailable'],
] as const)('renders the %s probe result without a rejected filesystem call', async (status, label) => {
  const fsProbe = vi.fn(async () => ({ status }))
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {
    fsHomeDirectory: vi.fn(async () => '/home/test'), fsProbe,
  } })
  view = render(<ActivityNavigationProvider workspaceId="ws" rootPath="/workspace"><Row /></ActivityNavigationProvider>)
  await act(async () => {})
  expect(view.host.querySelector('[data-unavailable]')?.textContent).toBe(label)
  expect(fsProbe).toHaveBeenCalledWith('/outside/SKILL.md', 'ws')
})

test('deduplicates concurrent probes for repeated historical rows', async () => {
  let finish!: (value: { status: 'missing' }) => void
  const fsProbe = vi.fn(() => new Promise<{ status: 'missing' }>(resolve => { finish = resolve }))
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {
    fsHomeDirectory: vi.fn(async () => '/home/test'), fsProbe,
  } })
  view = render(<ActivityNavigationProvider workspaceId="ws" rootPath="/workspace"><Row /><Row /></ActivityNavigationProvider>)
  expect(fsProbe).toHaveBeenCalledTimes(1)
  await act(async () => finish({ status: 'missing' }))
  expect(view.host.querySelectorAll('[data-unavailable]')[0]?.textContent).toBe('File not found')
})
