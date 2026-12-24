// A terminal agent's install request under Needs input (Build Spec C-14). In a joined workspace the
// request is the server's: the row reads it from the server's list and answers it there, as the
// chat's install card does (Always-On Server Fixes REQ-003, REQ-018 AC1, AC5; Test Plan §4.1.3,
// T-I-23.3.04): always-on-server-fixes
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionApproval, ServedApproval, ServedExtensions, StoredApproval } from '../../shared/extensionData'
import type { AccessEntry } from '../../shared/extensionDeclaration'
import type { Interrupt } from '../../shared/types'
import { t } from '../../shared/i18n'
import { resetServedExtensionsForTests, useExtensionsStore } from '../stores/extensionsStore'
import { useAppStore } from '../stores/appStore'
import { InstallApprovalRow } from './ExtensionRequestRows'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const JOINED = 'joined-ws'
const own = { id: 'own', kind: 'own', records: 'notes' } as unknown as AccessEntry
const asked: ExtensionApproval = {
  requestId: 'req-1', kind: 'install', extensionId: 'sticky-board', name: 'Sticky Board', icon: 'note', source: '/apps/sticky-board', fingerprint: 'f1',
  installedVersion: null, newVersion: 1, accessEntries: [own], chat: null, actorId: null, workspaceId: 'server-ws', interruptId: 'int-1', createdAt: '2026-12-11T00:00:00Z',
}
const stored = (overrides: Partial<StoredApproval> = {}): StoredApproval => ({ ...asked, state: 'pending', resolvedAt: null, ...overrides })
/** As the server serves it: nothing of where its code came from or who asked. */
const served = (overrides: Partial<StoredApproval> = {}): ServedApproval => {
  const { source: _source, fingerprint: _fingerprint, chat: _chat, actorId: _actorId, workspaceId: _workspaceId, interruptId: _interruptId, ...rest } = stored(overrides)
  return rest
}
const record = (workspaceId: string) => ({ id: 'int-1', workspaceId, payload: { extensionApproval: asked } }) as unknown as Interrupt

let host: HTMLDivElement
let root: Root
let api: { extensionApprovalAnswer: ReturnType<typeof vi.fn>; extensionServedViews: ReturnType<typeof vi.fn>; extensionInstalled: ReturnType<typeof vi.fn>; extensionApprovals: ReturnType<typeof vi.fn>; extensionList: ReturnType<typeof vi.fn>; onExtensionsChanged: ReturnType<typeof vi.fn> }
let answer: ServedExtensions

const serve = (next: ServedExtensions) => {
  answer = next
  act(() => useExtensionsStore.setState(state => ({ served: { ...state.served, [JOINED]: next } })))
}
const render = (workspaceId: string) => act(() => root.render(<InstallApprovalRow record={record(workspaceId)} approval={asked} />))
const button = (label: string) => [...host.querySelectorAll('button')].find(candidate => candidate.textContent === label)
const press = async (label: string) => {
  const found = button(label)
  expect(found, label).toBeTruthy()
  await act(async () => { found!.click() })
}

beforeEach(() => {
  resetServedExtensionsForTests()
  answer = { kind: 'unreachable' }
  api = {
    extensionApprovalAnswer: vi.fn(async () => ({ ok: true, state: 'approved' })),
    extensionServedViews: vi.fn(async () => answer),
    extensionInstalled: vi.fn(async () => []), extensionApprovals: vi.fn(async () => []), extensionList: vi.fn(async () => []),
    onExtensionsChanged: vi.fn(() => () => {}),
  }
  Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: api })
  useAppStore.setState({ workspaces: [
    { id: JOINED, rootPath: 'cooperate-runtime://srv-1/home/project', connection: { kind: 'server', serverId: 'server-1' }, panels: {} },
    { id: 'ws', rootPath: '/ws', panels: {} },
  ] } as never)
  // This computer's own lists say something else: a joined row must never read them (INV-01).
  useExtensionsStore.setState({ entries: [], installed: [], approvals: [stored({ state: 'declined', resolvedAt: '2026-12-11T00:01:00Z' })], installedLoaded: true })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  resetServedExtensionsForTests()
})

describe('T-I-23.3.04 a joined workspace\'s Needs input install row is the server\'s request', () => {
  it('pending on the server: Install answers there, naming the workspace, and the server\'s lists are read again', async () => {
    serve({ kind: 'served', views: [], approvals: [served()] })
    render(JOINED)
    expect(button(t('extensions:card.install'))?.disabled).toBe(false)
    const readsBefore = api.extensionServedViews.mock.calls.length
    await press(t('extensions:card.install'))
    expect(api.extensionApprovalAnswer).toHaveBeenCalledExactlyOnceWith('req-1', 'install', JOINED)
    expect(api.extensionServedViews.mock.calls.length).toBeGreaterThan(readsBefore)
  })

  it('Not now answers on the server too', async () => {
    serve({ kind: 'served', views: [], approvals: [served()] })
    render(JOINED)
    await press(t('extensions:card.notNow'))
    expect(api.extensionApprovalAnswer).toHaveBeenCalledExactlyOnceWith('req-1', 'not-now', JOINED)
  })

  it('a watching screen\'s press is refused by the server: the row shows no error and stays as it was', async () => {
    serve({ kind: 'served', views: [], approvals: [served()] })
    api.extensionApprovalAnswer.mockResolvedValueOnce({ ok: false, code: 'not-in-control', error: 'not-in-control', message: 'Take control to change this.' })
    render(JOINED)
    await press(t('extensions:card.install'))
    expect(api.extensionApprovalAnswer).toHaveBeenCalledExactlyOnceWith('req-1', 'install', JOINED)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(button(t('extensions:card.install'))?.disabled).toBe(false)
  })

  it('while the server\'s lists aren\'t here, or it can\'t be reached, nothing can be pressed', async () => {
    render(JOINED)
    expect(button(t('extensions:card.install'))?.disabled).toBe(true)
    expect(button(t('extensions:card.notNow'))?.disabled).toBe(true)
    serve({ kind: 'unreachable' })
    expect(button(t('extensions:card.install'))?.disabled).toBe(true)
    await press(t('extensions:card.install'))
    expect(api.extensionApprovalAnswer).not.toHaveBeenCalled()
  })

  it('already answered on the server: nothing to press', () => {
    serve({ kind: 'served', views: [], approvals: [served({ state: 'approved', resolvedAt: '2026-12-11T00:01:00Z' })] })
    render(JOINED)
    expect(button(t('extensions:card.install'))?.disabled).toBe(true)
  })

  it('an older server (no served requests) answers here, as before', async () => {
    serve({ kind: 'served', views: [] })
    render(JOINED)
    await press(t('extensions:card.install'))
    expect(api.extensionApprovalAnswer).toHaveBeenCalledExactlyOnceWith('req-1', 'install')
  })

  it('a local workspace\'s row is unchanged: answered here', async () => {
    render('ws')
    await press(t('extensions:card.install'))
    expect(api.extensionApprovalAnswer).toHaveBeenCalledExactlyOnceWith('req-1', 'install')
  })
})
