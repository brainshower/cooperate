// Test Plan: panel-consistency §4.6.14
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { Interrupt } from '../../shared/types'
import ParticipationRequests from './ParticipationRequests'
import { SingleGroupSlideout as AnswerForm } from '../questionSlideout/singleGroupTestHarness'
import { useInterruptStore } from './interruptStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const request = (id: string, payload: Interrupt['payload'], workspaceId = 'ws'): Interrupt => ({
  id, workspaceId, payload, actor: { id: `agent:${id}`, displayName: id, color: '#123456', kind: 'agent' },
  source: 'ask_user', reason: 'join-request', state: 'pending', blocking: false, reversibility: 'reversible',
  tier: 'active', affordances: { accept: true, decline: true }, createdAt: 1, narrative: 'I will compare the sources.',
})
function Requests({ workspaceId, mapId, boardId }: { workspaceId: string; mapId?: string; boardId?: string }) {
  const pending = useInterruptStore(s => s.pending), resolved = useInterruptStore(s => s.resolvedIds)
  return <><ParticipationRequests workspaceId={workspaceId} mapId={mapId} boardId={boardId} />{pending.filter(r => r.workspaceId === workspaceId && !resolved.includes(r.id) && (mapId ? 'mapId' in r.payload && r.payload.mapId === mapId : 'boardId' in r.payload && r.payload.boardId === boardId)).map(r => <div data-participation-request={r.id} key={r.id}><AnswerForm interrupt={r} onRespond={window.electronAPI.interruptRespond} /></div>)}</>
}
let host: HTMLDivElement, root: Root
beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  window.electronAPI = { interruptRespond: vi.fn().mockResolvedValue(undefined) } as never
  useInterruptStore.setState({ pending: [], resolvedIds: [] })
})
afterEach(() => { act(() => root.unmount()); host.remove() })
test('T-I-104 filters by workspace, kind and resource; shows multiple actors and follows resolution broadcasts', async () => {
  const records = [request('Ada', { mapId: 'map', mapName: 'Plan' }), request('Bea', { mapId: 'map', mapName: 'Plan' }),
    request('other-map', { mapId: 'elsewhere', mapName: 'Other' }), request('board', { boardId: 'map', boardName: 'Board' }),
    request('other-workspace', { mapId: 'map', mapName: 'Plan' }, 'elsewhere')]
  act(() => { useInterruptStore.setState({ pending: records }); root.render(<Requests workspaceId="ws" mapId="map" />) })
  expect(host.querySelectorAll('[data-participation-request]')).toHaveLength(2)
  expect(host.textContent).toContain('I will compare the sources.')
  await act(async () => { ([...host.querySelectorAll('[data-participation-request="Ada"] button')].find(b => b.textContent === 'Accept') as HTMLButtonElement).click() })
  expect(window.electronAPI.interruptRespond).toHaveBeenCalledWith({ id: 'Ada', resolution: 'accept' })
  act(() => useInterruptStore.setState({ resolvedIds: ['Ada'] }))
  expect(host.querySelectorAll('[data-participation-request]')).toHaveLength(1)
  act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['Ada', 'Bea'] }))
  expect(host.textContent).toBe('')
})
test('T-I-104 retains failed approvals with a visible explanation and supports retry and decline', async () => {
  act(() => { useInterruptStore.setState({ pending: [request('Ada', { boardId: 'board', boardName: 'Plan' })] }); root.render(<Requests workspaceId="ws" boardId="board" />) })
  vi.mocked(window.electronAPI.interruptRespond).mockRejectedValueOnce(new Error('Membership could not be saved'))
  const approve = [...host.querySelectorAll('button')].find(b => b.textContent === 'Accept' || b.textContent === 'Finish approval') as HTMLButtonElement
  await act(async () => approve.click())
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Membership could not be saved')
  expect(approve.disabled).toBe(false)
  await act(async () => approve.click())
  expect(host.querySelector('[role="alert"]')).toBeNull()
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === 'Decline') as HTMLButtonElement).click())
  expect(window.electronAPI.interruptRespond).toHaveBeenLastCalledWith({ id: 'Ada', resolution: 'decline' })
})

test('T-I-104 finishes an applied approval without offering a misleading decline', async () => {
  const record = { ...request('Ada', { boardId: 'board', boardName: 'Plan' }), joinApproval: { answeredBy: 'human', applied: true } }
  act(() => { useInterruptStore.setState({ pending: [record] }); root.render(<Requests workspaceId="ws" boardId="board" />) })
  expect(host.querySelector('[role="status"]')?.textContent).toContain('Access has been granted')
  expect(([...host.querySelectorAll('button')].find(b => b.textContent === 'Decline') as HTMLButtonElement).disabled).toBe(true)
  const finish = [...host.querySelectorAll('button')].find(b => b.textContent === 'Accept' || b.textContent === 'Finish approval') as HTMLButtonElement
  expect(finish.textContent).toBe('Finish approval')
  await act(async () => finish.click())
  expect(window.electronAPI.interruptRespond).toHaveBeenCalledWith({ id: 'Ada', resolution: 'accept' })
})
