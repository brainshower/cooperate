// @vitest-environment jsdom
// A panel's own menu, offered to its tab: registration follows the panel,
// the menu is built when it opens, and the tab's menu can tell its items apart.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { panelItemFromTab, panelMenu, panelMenuItemsForTab, showPanelMenu, usePanelMenu, usePanelMenus, type PanelMenu } from './panelMenu'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const Offer: React.FC<{ panelId: string; menu: PanelMenu | null }> = ({ panelId, menu }) => { usePanelMenu(panelId, menu); return null }
const items = (...ids: string[]): NativeContextMenuItem[] => ids.map(id => id === '—' ? { type: 'separator' } : { id, label: id })

let host: HTMLDivElement
let root: Root
const showContextMenu = vi.fn<(items: NativeContextMenuItem[]) => Promise<string | null>>()

beforeEach(() => {
  host = document.createElement('div'); root = createRoot(host)
  showContextMenu.mockReset()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { showContextMenu }
  usePanelMenus.setState({ menus: {} })
})
afterEach(() => { act(() => root.unmount()) })

describe('offering a menu', () => {
  it('is offered while the panel gives one, and withdrawn when it gives none or goes away', () => {
    const menu: PanelMenu = { items: () => items('reload'), run: vi.fn() }
    act(() => root.render(<Offer panelId="p1" menu={menu} />))
    expect(panelMenu('p1')).toBeDefined()
    act(() => root.render(<Offer panelId="p1" menu={null} />))
    expect(panelMenu('p1')).toBeUndefined()
    act(() => root.render(<Offer panelId="p1" menu={menu} />))
    act(() => root.render(<></>))
    expect(panelMenu('p1')).toBeUndefined()
  })

  it('builds its items and runs them from the latest render, so they follow the panel’s state', async () => {
    const first = vi.fn(), second = vi.fn()
    act(() => root.render(<Offer panelId="p1" menu={{ items: () => items('reload'), run: first }} />))
    act(() => root.render(<Offer panelId="p1" menu={{ items: () => items('reload', 'rename'), run: second }} />))
    expect(panelMenu('p1')!.items()).toStrictEqual(items('reload', 'rename'))
    await panelMenu('p1')!.run('rename')
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith('rename')
  })

  it('panels keep their own menus apart', () => {
    act(() => root.render(<><Offer panelId="a" menu={{ items: () => items('one'), run: vi.fn() }} /><Offer panelId="b" menu={{ items: () => items('two'), run: vi.fn() }} /></>))
    expect(panelMenu('a')!.items()).toStrictEqual(items('one'))
    expect(panelMenu('b')!.items()).toStrictEqual(items('two'))
  })
})

describe('showing it', () => {
  it('shows the items natively and runs the one picked', async () => {
    const run = vi.fn()
    act(() => root.render(<Offer panelId="p1" menu={{ items: () => items('reload', '—', 'delete'), run }} />))
    showContextMenu.mockResolvedValue('delete')
    await showPanelMenu('p1')
    expect(showContextMenu).toHaveBeenCalledWith(items('reload', '—', 'delete'))
    expect(run).toHaveBeenCalledWith('delete')
  })

  it('a dismissed menu runs nothing', async () => {
    const run = vi.fn()
    act(() => root.render(<Offer panelId="p1" menu={{ items: () => items('reload'), run }} />))
    showContextMenu.mockResolvedValue(null)
    await showPanelMenu('p1')
    expect(run).not.toHaveBeenCalled()
  })

  it('an empty menu, or a panel with none, is never shown', async () => {
    act(() => root.render(<Offer panelId="p1" menu={{ items: () => [], run: vi.fn() }} />))
    await showPanelMenu('p1')
    await showPanelMenu('nobody')
    expect(showContextMenu).not.toHaveBeenCalled()
  })
})

describe('in the tab’s menu', () => {
  it('the panel’s ids are prefixed, separators and submenus kept, and read back to the panel’s own id', () => {
    act(() => root.render(<Offer panelId="p1" menu={{ items: () => items('reload', '—', 'rename'), run: vi.fn() }} />))
    expect(panelMenuItemsForTab('p1')).toStrictEqual([{ id: 'panel:reload', label: 'reload' }, { type: 'separator' }, { id: 'panel:rename', label: 'rename' }])
    expect(panelItemFromTab('panel:rename')).toBe('rename')
    expect(panelItemFromTab('rename')).toBeNull()
    expect(panelMenuItemsForTab('nobody')).toStrictEqual([])
  })
})
