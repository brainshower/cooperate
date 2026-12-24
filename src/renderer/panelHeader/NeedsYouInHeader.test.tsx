import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import { useAppStore } from '../stores/appStore'
import { PanelOwnerZone, TitleNeedsYou } from './PanelOwnerZone'
import { actors } from '../kanban/fixtures.test-support'
import { useInterruptStore } from '../interrupts/interruptStore'
import { useTeamStore } from '../stores/teamStore'
import { revealInterrupt } from '../interrupts/NeedsInputSection'
vi.mock(import('../interrupts/NeedsInputSection'), () => ({ revealInterrupt: vi.fn() }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const host = document.createElement('div'); document.body.append(host)
let root = createRoot(host)
afterEach(() => { act(() => root.unmount()); root = createRoot(host); vi.unstubAllGlobals(); useInterruptStore.setState({ pending: [] }); useTeamStore.setState({ workspaces: {} }) })
test('T-I-029 after the name, one Needs You pill reveals the first question and dismisses all questions for the panel', async () => {
  const needsYouDismiss = vi.fn().mockResolvedValue({ seen: ['first', 'second'], failed: [] })
  window.electronAPI = { needsYouDismiss } as never
  useAppStore.setState({ workspaces: [{ id: 'ws', panels: { panel: { id: 'panel', type: 'extension' } } }] as never })
  useTeamStore.getState().setState('ws', { roots: [], ownerActors: actors })
  useInterruptStore.setState({ pending: ['first', 'second'].map(id => ({ id, workspaceId: 'ws', askerPanelId: 'panel', state: 'pending', actor: actors[1] })) as never })
  const title = (agentId?: string) => <div data-window-title><span data-test-name>Research</span>
    <PanelOwnerZone workspaceId="ws" panelId="panel" titleStrip="compact" attention agentId={agentId} />
  </div>
  act(() => root.render(title()))
  const pill = host.querySelector<HTMLButtonElement>('[data-window-title] [data-panel-needs-input]')!
  expect(host.querySelectorAll('[data-panel-needs-input]')).toHaveLength(1)
  expect(host.querySelector('[data-test-name]')?.nextElementSibling?.contains(pill)).toBe(true)
  expect(pill.style.height).toBe('22px')
  expect(pill.textContent).toBe('Needs You')
  await act(async () => pill.click())
  expect(revealInterrupt).toHaveBeenCalledWith('first')
  await act(async () => host.querySelector<HTMLButtonElement>('[data-needs-you-dismiss]')!.click())
  expect(needsYouDismiss).toHaveBeenCalledWith('panel')
  act(() => root.render(title(actors[1].id)))
  expect(host.querySelector('[data-panel-needs-input]')).toBeNull()
})

test('keeps the reader’s comment-reply action on an agent-owned resource title', async () => {
  useAppStore.setState({ workspaces: [{ id: 'ws', panels: { panel: { id: 'panel', type: 'kanban' } } }] as never })
  useInterruptStore.setState({ pending: [
    { id: 'ask', workspaceId: 'ws', askerPanelId: 'panel', state: 'pending', actor: actors[1] },
    { id: 'reply', workspaceId: 'ws', surfaceId: 'panel', state: 'pending', actor: actors[1], reason: 'comment-reply' },
  ] as never })
  act(() => root.render(<TitleNeedsYou workspaceId="ws" panelId="panel" ownedByAgent />))
  const pill = host.querySelector<HTMLButtonElement>('[data-panel-needs-input]')!
  expect(pill.textContent).toBe('Needs You')
  await act(async () => pill.click())
  expect(revealInterrupt).toHaveBeenLastCalledWith('reply')
})
