import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, vi, test } from 'vitest'
import { useWorkspaceConfigStore, workspaceConfigFor } from './workspaceConfigStore'
import { resolveWorkspaceConfig } from '../../shared/workspaceConfig'
const snapshots: Record<string, any> = {}
let changed: Parameters<typeof window.electronAPI.onWorkspaceConfigChanged>[0]
beforeEach(() => {
  useWorkspaceConfigStore.setState({ workspaces: {}, failures: {}, errors: {} })
  for (const id of ['A', 'B'])
    snapshots[id] = { editable: true, config: resolveWorkspaceConfig({ version: 1 }) }
  Object.assign(window, {
    electronAPI: {
      workspaceConfigGet: vi.fn(async (id: string) => snapshots[id]),
      onWorkspaceConfigChanged: (listener: typeof changed) => {
        changed = listener
        return () => {}
      },
      workspaceConfigChange: vi.fn(async (id: string) => {
        changed?.({ workspaceId: id, config: snapshots[id].config })
        return { ok: true }
      }),
    },
  })
})
test('phase17 T-I-065 changes only the requested workspace from the authoritative broadcast without a second GET', async () => {
  await useWorkspaceConfigStore.getState().load('A')
  await useWorkspaceConfigStore.getState().load('B')
  snapshots.B = {
    editable: true,
    config: resolveWorkspaceConfig({ version: 1, voice: { keepLog: false } }),
  }
  await useWorkspaceConfigStore
    .getState()
    .change('B', { section: 'voice', value: { keepLog: false } })
  expect(window.electronAPI.workspaceConfigGet).toHaveBeenCalledTimes(2)
  expect(window.electronAPI.workspaceConfigChange).toHaveBeenCalledExactlyOnceWith('B', {
    section: 'voice',
    value: { keepLog: false },
  })
  expect(workspaceConfigFor('A').voice.keepLog).toBe(true)
  expect(workspaceConfigFor('B').voice.keepLog).toBe(false)
})
test('phase17 T-I-064 a failed write keeps the disk value and targets the inline row feedback', async () => {
  await useWorkspaceConfigStore.getState().load('B')
  vi.mocked(window.electronAPI.workspaceConfigChange).mockRejectedValue(
    new Error('disk unavailable'),
  )
  await useWorkspaceConfigStore
    .getState()
    .change('B', { section: 'voice', value: { keepLog: false } })
  expect(workspaceConfigFor('B').voice.keepLog).toBe(true)
  expect(useWorkspaceConfigStore.getState().failures.B).toMatchObject({
    anchor: 'keep-a-voice-log',
  })
  expect(useWorkspaceConfigStore.getState().failures.A).toBeUndefined()
})

test('phase17 T-I-015 a main-process workspace event updates an already mounted row', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window.electronAPI, { fsProbe: vi.fn(async () => ({ status: 'missing' })) })
  // The shipped Workspace Voice section, so the row under test is the real one.
  const { useAppStore } = await import('./appStore')
  const { WorkspaceVoice } = await import('../settings/WorkspaceSettings')
  const previous = useAppStore.getState().workspaces
  useAppStore.setState({ workspaces: [{ id: 'A', name: 'A', rootPath: '/project-a' }] as never })
  await useWorkspaceConfigStore.getState().load('A')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const row = () => host.querySelector<HTMLElement>('[data-anchor="keep-a-voice-log"] [role="switch"]')!
  try {
    await act(async () => root.render(<WorkspaceVoice workspaceId="A" />))
    expect(row().getAttribute('aria-checked')).toBe('true')
    act(() =>
      changed({
        workspaceId: 'A',
        config: resolveWorkspaceConfig({ version: 1, voice: { keepLog: false } }),
      }),
    )
    expect(row().getAttribute('aria-checked')).toBe('false')
  } finally {
    act(() => root.unmount())
    host.remove()
    useAppStore.setState({ workspaces: previous })
  }
})
