// @vitest-environment jsdom
// The workspace's artifacts, kept current for every list and card that names one.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArtifactSummary } from '../../shared/artifacts'
import { refreshArtifacts, resetArtifactLists, useArtifactListStore, useArtifacts } from './artifactList'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const summary = (id: string, label: string): ArtifactSummary => ({ id, label, folder: `.cooperate/artifacts/${id}`, file: 'artifact.jsx', kind: 'jsx', creatorChat: null,
  createdAt: 'a', updatedAt: 'a', ready: true, open: false, kept: false })
let lists: Record<string, ArtifactSummary[]>
const listeners = new Set<(payload: { workspaceId: string; id: string }) => void>()
const artifactList = vi.fn(async (workspaceId: string) => lists[workspaceId] ?? [])
const onArtifactChanged = vi.fn((callback: (payload: { workspaceId: string; id: string }) => void) => { listeners.add(callback); return () => { listeners.delete(callback) } })
const announce = (workspaceId: string) => act(async () => { for (const listener of listeners) listener({ workspaceId, id: 'art_000001' }) })

function Probe({ workspaceId, name }: { workspaceId: string; name: string }) {
  const { artifacts, loaded } = useArtifacts(workspaceId)
  return <p data-probe={name}>{loaded ? artifacts.map(item => item.label).join(',') : 'loading'}</p>
}
const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
const text = (name: string) => host.querySelector(`[data-probe="${name}"]`)?.textContent

beforeEach(() => {
  lists = { ws: [summary('art_000001', 'One')] }
  listeners.clear(); artifactList.mockClear(); onArtifactChanged.mockClear()
  resetArtifactLists()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { artifactList, onArtifactChanged }
})
afterEach(() => { act(() => root.unmount()); root = createRoot(host) })

describe('the artifact list', () => {
  it('loads once for every reader of a workspace, through one listener', async () => {
    await act(async () => { root.render(<><Probe workspaceId="ws" name="a" /><Probe workspaceId="ws" name="b" /><Probe workspaceId="ws" name="c" /></>) })
    expect([text('a'), text('b'), text('c')]).toStrictEqual(['One', 'One', 'One'])
    expect(artifactList).toHaveBeenCalledTimes(1)
    expect(onArtifactChanged).toHaveBeenCalledTimes(1)
  })

  it('refetches when the registry changes, and only for workspaces someone is reading', async () => {
    await act(async () => { root.render(<Probe workspaceId="ws" name="a" />) })
    lists = { ws: [summary('art_000001', 'Renamed'), summary('art_000002', 'Two')], other: [summary('art_000009', 'Elsewhere')] }
    await announce('other')
    expect(artifactList).toHaveBeenCalledTimes(1)
    await announce('ws')
    expect(text('a')).toBe('Renamed,Two')
  })

  it('remembers the last label of an artifact that is gone', async () => {
    await act(async () => { root.render(<Probe workspaceId="ws" name="a" />) })
    lists = { ws: [] }
    await announce('ws')
    expect(text('a')).toBe('')
    expect(useArtifactListStore.getState().labels.ws).toStrictEqual({ art_000001: 'One' })
  })

  it('a read that fails keeps what was known, and a first read that fails is not "loaded with nothing"', async () => {
    artifactList.mockRejectedValueOnce(new Error('ipc'))
    await act(async () => { root.render(<Probe workspaceId="ws" name="a" />) })
    expect(text('a')).toBe('loading')
    await announce('ws')
    expect(text('a')).toBe('One')
    artifactList.mockRejectedValueOnce(new Error('ipc'))
    await announce('ws')
    expect(text('a')).toBe('One')
  })

  it('a slower, older answer never overwrites a newer one', async () => {
    let finishOld: (list: ArtifactSummary[]) => void = () => {}
    let markOldStarted: () => void = () => {}
    const oldStarted = new Promise<void>(resolve => { markOldStarted = resolve })
    artifactList.mockImplementationOnce(() => {
      markOldStarted()
      return new Promise<ArtifactSummary[]>(resolve => { finishOld = resolve })
    })
    const old = refreshArtifacts('ws')
    await oldStarted
    lists = { ws: [summary('art_000001', 'New')] }
    await refreshArtifacts('ws')
    finishOld([summary('art_000001', 'Old')])
    await old
    expect(useArtifactListStore.getState().lists.ws.map(item => item.label)).toStrictEqual(['New'])
  })

  it('stops listening when the last reader goes, and reads nothing with no workspace or where artifacts are unavailable', async () => {
    await act(async () => { root.render(<Probe workspaceId="ws" name="a" />) })
    expect(listeners.size).toBe(1)
    await act(async () => { root.render(<Probe workspaceId="" name="a" />) })
    expect(listeners.size).toBe(0)
    expect(text('a')).toBe('loading')
    ;(window as unknown as { electronAPI: unknown }).electronAPI = {}
    artifactList.mockClear()
    await act(async () => { root.render(<Probe workspaceId="ws2" name="a" />) })
    expect(artifactList).not.toHaveBeenCalled()
  })
})
