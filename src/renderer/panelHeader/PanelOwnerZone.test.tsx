import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import { PanelOwnerZone } from './PanelOwnerZone'
import { PanelHeader } from './PanelHeader'
import { useTeamStore } from '../stores/teamStore'
import { actors } from '../kanban/fixtures.test-support'
vi.mock(import('../interrupts/NeedsInputSection'), () => ({ revealInterrupt: vi.fn() }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const host=document.createElement('div');document.body.append(host)
let root=createRoot(host)
afterEach(()=>{act(()=>root.unmount());root=createRoot(host);useTeamStore.setState({workspaces:{}})})
test('T-I-008 / T-I-015 / T-I-018: live panel claims update owner and history without badge or per-panel reads', async()=>{
  window.electronAPI={} as never
  const push=(owner:string|null,action?:string)=>useTeamStore.getState().setState('ws',{roots:[],ownerActors:actors,panelAttributions:{p:{ok:true,actors,owner,creatorActorId:actors[1].id,history:action?[{kind:'ownership-change',action,actorId:actors[0].id,previousOwner:actors[1].id,nextOwner:owner,delegatedFrom:null,targetId:'p',targetKind:'panel',timestamp:'2026-10-05T10:00:00Z'}]:[]}}})
  act(()=>push(actors[1].id))
  await act(async()=>root.render(<PanelHeader identity="Terminal" owner={<PanelOwnerZone workspaceId="ws" panelId="p"/>}/>))
  expect(host.querySelector('[data-owner-dot]')?.getAttribute('aria-label')).toBe('Owner: Alice')
  act(()=>push(actors[0].id,'take-over'))
  expect(host.querySelector('[data-owner-dot]')?.getAttribute('aria-label')).toBe('Owner: Matt')
  act(()=>(host.querySelector('[data-owner-dot]') as HTMLButtonElement).click())
  expect(host.textContent).toContain('Matt took over from Alice')
  expect(host.querySelector('[data-panel-owner-badge]')).toBeNull()
  expect(host.textContent).not.toContain('Unclaimed')
  expect(host.querySelectorAll('[aria-label="Invite contributors"]')).toHaveLength(0)
  act(()=>push(null,'force-released'))
  expect(host.textContent).toContain('New owner Matt (released)')
  expect(host.querySelector('[data-owner-dot]')?.getAttribute('aria-label')).toBe('Owner: Matt')
})


test('T-I-027 only an owner adds a 10px mark before the type icon, and the mark opens the card', async () => {
  window.electronAPI = {} as never
  const title = (agentId?: string) => <div data-window-title><PanelOwnerZone workspaceId="ws" panelId="p" agentId={agentId} titleStrip="compact" /><span data-test-icon /></div>
  await act(async () => root.render(title()))
  const icon = host.querySelector('[data-test-icon]')!
  expect(icon.previousElementSibling).toBeNull()
  act(() => useTeamStore.getState().setState('ws', { roots: [], ownerActors: actors }))
  await act(async () => root.render(title(actors[1].id)))
  const mark = host.querySelector<HTMLButtonElement>('[data-owner-dot]')!
  expect(mark.querySelector<HTMLElement>('[data-owner-mark]')?.style.width).toBe('10px')
  expect(icon.previousElementSibling?.contains(mark)).toBe(true)
  act(() => mark.click())
  expect(host.querySelector('[aria-label="Owner card"]')?.textContent).toContain('Alice')
})

test('T-I-028 team pause follows the mark and only shows for teams of two or more', async () => {
  const pauseSet = vi.fn().mockResolvedValue({ teams: [actors[1].id], workspace: false })
  window.electronAPI = { pauseSet } as never
  const lead = { actor: actors[1], children: [] }
  act(() => useTeamStore.getState().setState('ws', { roots: [lead], ownerActors: actors }))
  await act(async () => root.render(<PanelOwnerZone workspaceId="ws" panelId="p" agentId={actors[1].id} titleStrip="standard" />))
  expect(host.querySelector('[aria-label="Pause"]')).toBeNull()
  const child = { actor: { ...actors[1], id: 'worker', parentActorId: actors[1].id }, children: [] }
  act(() => useTeamStore.getState().setState('ws', { roots: [{ ...lead, children: [child] }], ownerActors: actors }))
  const pause = host.querySelector<HTMLButtonElement>('[aria-label="Pause"]')!
  expect(pause.previousElementSibling?.querySelector('[data-owner-dot]')).not.toBeNull()
  await act(async () => pause.click())
  expect(pauseSet).toHaveBeenCalledWith({ workspaceId: 'ws', scope: { team: actors[1].id }, paused: true })
  expect(pause.getAttribute('aria-pressed')).toBe('true')
})
