// @vitest-environment jsdom
// Extensions REQ-014.7, REQ-015.7 (Build Spec C-1): an extension's tab and
// window rows carry the extension's own icon.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { Note, PuzzlePiece } from '@phosphor-icons/react'
import type { PanelState } from '../../shared/types'
import { useExtensionsStore } from '../stores/extensionsStore'
import { switcherIcon } from '../lib/canvas/switcherRows'
import { extensionIdentity, ExtensionTabIcon } from './extensionIdentity'
import { extensionView } from './extensionPanelHarness'

const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
const installed = (views = [extensionView()]) => act(() => { useExtensionsStore.setState({ entries: [], installed: views, approvals: [], installedLoaded: true }) })
async function render(active: boolean, extensionId = 'sticky-board') {
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { extensionList: async () => [], extensionInstalled: async () => useExtensionsStore.getState().installed, onExtensionsChanged: () => () => {} }
  await act(async () => { root.render(<ExtensionTabIcon extensionId={extensionId} size={13} active={active} />) })
}
const colour = () => host.querySelector<SVGElement>('svg')!.style.color
const panel = { id: 'p', type: 'extension', title: 'Vendor renewal', isDirty: false, extensionId: 'sticky-board' } as PanelState
afterEach(() => { act(() => root.unmount()); root = createRoot(host) })

describe('an extension tab', () => {
  it('draws the active tab’s glyph in the extension colour and an inactive tab’s muted', async () => {
    installed()
    await render(true)
    expect(colour()).toBe('var(--panel-extension)')
    await render(false)
    expect(colour()).toBe('var(--text-muted)')
  })

  it('draws a removed extension’s glyph muted, also on the active tab', async () => {
    installed([extensionView({ removed: true })])
    await render(true)
    expect(colour()).toBe('var(--text-muted)')
  })

  it('an extension the app does not know reads as removed only once the list has loaded', () => {
    expect(extensionIdentity({ installed: [], entries: [], installedLoaded: false }, 'sticky-board').removed).toBe(false)
    expect(extensionIdentity({ installed: [], entries: [], installedLoaded: true }, 'sticky-board').removed).toBe(true)
  })
})

describe('an extension panel in the window switcher', () => {
  it('shows the extension’s own icon in the extension colour', () => {
    installed()
    expect(switcherIcon({ kind: 'panel', panelId: 'p' } as never, panel)).toStrictEqual({ kind: 'panel', Icon: Note, color: 'var(--panel-extension)' })
  })

  it('shows the puzzle piece for an icon it does not have, and a removed extension’s icon muted', () => {
    installed([extensionView({ icon: 'not-an-icon' })])
    expect(switcherIcon({ kind: 'panel', panelId: 'p' } as never, panel)).toMatchObject({ Icon: PuzzlePiece, color: 'var(--panel-extension)' })
    installed([extensionView({ removed: true })])
    expect(switcherIcon({ kind: 'panel', panelId: 'p' } as never, panel)).toMatchObject({ Icon: Note, color: 'var(--text-muted)' })
  })
})
