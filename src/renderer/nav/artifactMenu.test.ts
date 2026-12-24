// @vitest-environment jsdom
// Artifacts REQ-025.4 and REQ-021.1: an artifact row's right-click menu in the
// Navigator, and the delete confirmation it leads to.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ openArtifact: vi.fn(async () => 'viewer'), openCreatorChat: vi.fn(async () => true) }))
vi.mock('../artifacts/openArtifact', () => ({ openArtifact: h.openArtifact }))
vi.mock('../artifacts/creatorChat', () => ({ openCreatorChat: h.openCreatorChat }))
vi.mock('../stores/appStore', () => ({ useAppStore: { getState: () => ({ workspaces: [{ id: 'ws', rootPath: '/work' }] }) } }))

import type { ArtifactSummary } from '../../shared/artifacts'
import { artifactRowMenuItems, artifactTarget, runArtifactRowAction } from './artifactMenu'
import { useDeleteConfirmation } from '../artifacts/DeleteArtifactDialog'
import type { ArtifactActionTarget } from '../artifacts/artifactActions'

const summary = (overrides: Partial<ArtifactSummary> = {}): ArtifactSummary => ({
  id: 'art_1a2b3c', label: 'Vendor comparison', folder: '.cooperate/artifacts/vendor-comparison', file: '.cooperate/artifacts/vendor-comparison/artifact.jsx', kind: 'jsx',
  creatorChat: 'actor-chat', createdAt: '2026-11-10T10:00:00Z', updatedAt: '2026-11-11T10:00:00Z', ready: true, open: false, kept: false, ...overrides })
const labels = (artifact: ArtifactSummary, chatTitle?: string) => artifactRowMenuItems(artifact, chatTitle).map(item => item.type === 'separator' ? '—' : item.label)

const api = {
  artifactDelete: vi.fn(async (_request: unknown) => ({ ok: true })),
  artifactPickFolder: vi.fn(async (_request: unknown) => null),
  artifactRelocate: vi.fn(),
}
beforeEach(() => {
  h.openArtifact.mockClear(); h.openCreatorChat.mockClear()
  for (const mock of Object.values(api)) mock.mockClear()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = api
})

describe('the row menu', () => {
  it('T-U-054 lists Open, Open its chat — <chat title>, Rename…, Keep in workspace…, Delete…, in that order', () => {
    expect(labels(summary(), 'Compare vendors')).toStrictEqual(['Open', 'Open its chat — Compare vendors', '—', 'Rename…', 'Keep in workspace…', '—', 'Delete…'])
    expect(artifactRowMenuItems(summary(), 'Compare vendors').filter(item => item.id).map(item => item.id)).toStrictEqual(['open', 'open-chat', 'rename', 'relocate', 'delete'])
  })

  it('T-U-054 Open its chat names the chat in the one label', () => {
    const item = artifactRowMenuItems(summary(), 'Q4 planning').find(candidate => candidate.id === 'open-chat')!
    expect(item.label!.endsWith(' — Q4 planning')).toBe(true)
  })

  it('T-U-054 Open its chat is absent without a creator chat, with no stray separator', () => {
    expect(labels(summary({ creatorChat: null }))).toStrictEqual(['Open', '—', 'Rename…', 'Keep in workspace…', '—', 'Delete…'])
  })

  it('T-U-054 a kept artifact reads Move…', () => {
    expect(labels(summary({ kept: true, folder: 'artifacts/vendor-comparison' }), 'Compare vendors')).toStrictEqual(['Open', 'Open its chat — Compare vendors', '—', 'Rename…', 'Move…', '—', 'Delete…'])
  })

  it('T-U-054 an artifact whose folder is gone can still be opened (to see that) and deleted', () => {
    expect(labels(summary({ missing: true }))).toStrictEqual(['Open', '—', 'Delete…'])
  })

  it('T-U-054 Open opens the viewer; the other choices run the actions the viewer ⋯ menu runs', async () => {
    const target = artifactTarget('ws', summary())
    expect(target).toStrictEqual({ workspaceId: 'ws', id: 'art_1a2b3c', label: 'Vendor comparison', folder: '.cooperate/artifacts/vendor-comparison', kept: false, creatorChat: 'actor-chat' })
    const ui = { confirmDelete: vi.fn(async () => true), beginRename: vi.fn() }
    await runArtifactRowAction('open', target, ui)
    expect(h.openArtifact).toHaveBeenCalledWith('ws', 'art_1a2b3c')
    await runArtifactRowAction('open-chat', target, ui)
    expect(h.openCreatorChat).toHaveBeenCalledTimes(1)
    await runArtifactRowAction('rename', target, ui)
    expect(ui.beginRename).toHaveBeenCalledWith(target)
    await runArtifactRowAction('relocate', target, ui)
    expect(api.artifactPickFolder).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c' })
    await runArtifactRowAction(null, target, ui)
    expect(api.artifactDelete).not.toHaveBeenCalled()
  })
})

describe('Delete… from the row menu', () => {
  const host = document.createElement('div')
  document.body.append(host)
  let root = createRoot(host)
  let ask: (target: ArtifactActionTarget) => Promise<boolean>
  function Host() {
    const { dialog, confirmDelete } = useDeleteConfirmation()
    ask = confirmDelete
    return React.createElement(React.Fragment, null, dialog)
  }
  beforeEach(async () => { await act(async () => { root.render(React.createElement(Host)) }) })
  afterEach(() => { act(() => root.unmount()); root = createRoot(host) })
  const dialog = () => document.querySelector('[data-confirm-dialog]')
  const button = (text: string) => [...dialog()!.querySelectorAll('button')].find(item => item.textContent === text)!
  /** Chooses Delete… and waits for the dialog; `done` settles once the user has answered. */
  const choose = async (target: ArtifactActionTarget) => {
    let done!: Promise<void>
    await act(async () => { done = runArtifactRowAction('delete', target, { confirmDelete: ask, beginRename: vi.fn() }) })
    return { done }
  }

  it('T-U-049 the confirmation is titled with the label, has Cancel focused and a Delete button', async () => {
    const running = await choose(artifactTarget('ws', summary()))
    expect(dialog()!.querySelector('h3')!.textContent).toBe('Delete “Vendor comparison”?')
    expect(document.activeElement).toBe(button('Cancel'))
    expect(button('Delete').className).toContain('text-status-failed')
    expect(dialog()!.querySelector('[data-artifact-delete-text]')!.textContent).toBe("The artifact and its file are removed. This can't be undone.")
    await act(async () => { button('Delete').click() })
    await act(async () => { await running.done })
    expect(api.artifactDelete).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c' })
    expect(dialog()).toBeNull()
  })

  it('T-U-049 a kept artifact’s wording says its folder is in the workspace and git can bring it back', async () => {
    const running = await choose(artifactTarget('ws', summary({ kept: true, folder: 'artifacts/vendor-comparison' })))
    const text = dialog()!.querySelector('[data-artifact-delete-text]')!.textContent!
    expect(text).toContain('artifacts/vendor-comparison')
    expect(text).toContain('workspace')
    expect(text).toContain('git')
    await act(async () => { button('Cancel').click() })
    await act(async () => { await running.done })
  })

  it('T-U-049 Cancel does nothing', async () => {
    const running = await choose(artifactTarget('ws', summary()))
    await act(async () => { button('Cancel').click() })
    await act(async () => { await running.done })
    expect(api.artifactDelete).not.toHaveBeenCalled()
    expect(dialog()).toBeNull()
  })

  it('T-U-049 Escape cancels too', async () => {
    const running = await choose(artifactTarget('ws', summary()))
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    await act(async () => { await running.done })
    expect(api.artifactDelete).not.toHaveBeenCalled()
  })

  it('T-U-049 asking about another artifact while one is open cancels the first', async () => {
    const first = await choose(artifactTarget('ws', summary()))
    const second = await choose(artifactTarget('ws', summary({ id: 'art_ffffff', label: 'Launch checklist' })))
    await act(async () => { await first.done })
    expect(dialog()!.querySelector('h3')!.textContent).toBe('Delete “Launch checklist”?')
    await act(async () => { button('Delete').click() })
    await act(async () => { await second.done })
    expect(api.artifactDelete).toHaveBeenCalledTimes(1)
    expect(api.artifactDelete).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_ffffff' })
  })
})
