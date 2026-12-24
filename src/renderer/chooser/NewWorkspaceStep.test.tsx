// The New workspace step — Phase 23.4 (Remote Works Like Local REQ-027, REQ-028 AC1, AC5)
// Test Plan: remote-works-like-local §4.5.7
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NewWorkspaceStep } from './NewWorkspaceStep'
import { useChooserStore } from './chooserStore'
import type { ChooserMode } from './chooserModel'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const setTrusted = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../stores/workspaceTrustStore', () => ({ useWorkspaceTrustStore: { getState: () => ({ setTrusted }) } }))

const FOLDER = '/Users/sam/Documents/website-redesign'
let host: HTMLDivElement
let root: Root
let onOpen: ReturnType<typeof vi.fn>
let onBack: ReturnType<typeof vi.fn>
let onAddServer: ReturnType<typeof vi.fn>
let api: {
  openFolderDialog: ReturnType<typeof vi.fn>
  chooserLocalFolder: ReturnType<typeof vi.fn>
  chooserMakeLocalWorkspace: ReturnType<typeof vi.fn>
  chooserServerFolders: ReturnType<typeof vi.fn>
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  onOpen = vi.fn()
  onBack = vi.fn()
  onAddServer = vi.fn()
  setTrusted.mockClear()
  api = {
    openFolderDialog: vi.fn(async () => FOLDER),
    chooserLocalFolder: vi.fn(async () => ({ ok: true, hasWorkspace: false })),
    chooserMakeLocalWorkspace: vi.fn(async () => ({ ok: true, made: true })),
    chooserServerFolders: vi.fn(async () => ({ ok: true, made: true })),
  }
  Object.assign(window, { electronAPI: api })
  useChooserStore.setState({ mode: 'mid-session', step: 'new-workspace', target: 'this-window' })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T & HTMLElement>(selector)

function draw(mode: ChooserMode = 'mid-session', servers = [{ id: 'rec-1', label: 'studio.local' }]) {
  act(() => root.render(<NewWorkspaceStep mode={mode} servers={servers} onOpen={onOpen} onBack={onBack} onAddServer={onAddServer} />))
}

async function chooseFolder() {
  await act(async () => { q('[data-chooser-choose]')!.click() })
  await flush()
}

describe('T-I-23.4.23 the New workspace step on this computer', () => {
  it('starts with Where "This computer" and Create workspace disabled until a folder is chosen (AC1)', () => {
    draw()
    expect(q('[data-chooser-step="new-workspace"]')).not.toBeNull()
    expect(q('[data-chooser-where]')!.textContent).toBe('This computer')
    expect(q('[data-chooser-where] svg:not(:last-child)')).toBeNull()
    expect(q('[data-chooser-folder]')!.textContent).toBe('No folder chosen')
    const create = q<HTMLButtonElement>('[data-chooser-create]')!
    expect(create.disabled).toBe(true)
    expect(create.textContent).toBe('Create workspace')
    // No Cancel button: Back is the step's Cancel (C-39).
    expect([...document.querySelectorAll('button')].map(button => button.textContent)).not.toContain('Cancel')
  })

  it('Choose… opens the system folder dialog; cancelling it leaves the step as it was (AC2)', async () => {
    api.openFolderDialog.mockResolvedValueOnce(null)
    draw()
    await chooseFolder()
    expect(api.openFolderDialog).toHaveBeenCalledOnce()
    expect(api.chooserLocalFolder).not.toHaveBeenCalled()
    expect(q('[data-chooser-folder]')!.textContent).toBe('No folder chosen')
    expect(q<HTMLButtonElement>('[data-chooser-create]')!.disabled).toBe(true)
  })

  it('a folder with no workspace shows its full path, never shortened with ~, and Create workspace makes it, trusts it and opens it (AC3)', async () => {
    draw()
    await chooseFolder()
    const folder = q('[data-chooser-folder]')!
    expect(folder.textContent).toBe(FOLDER)
    expect(folder.getAttribute('title')).toBe(FOLDER)
    expect(folder.textContent).not.toContain('~')
    expect(q('[role="status"]')).toBeNull()
    const create = q<HTMLButtonElement>('[data-chooser-create]')!
    expect(create.disabled).toBe(false)
    await act(async () => { create.click() })
    await flush()
    expect(api.chooserMakeLocalWorkspace).toHaveBeenCalledExactlyOnceWith(FOLDER)
    expect(setTrusted).toHaveBeenCalledExactlyOnceWith(FOLDER, true)
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'history', rootPath: FOLDER })
  })

  it('a folder that holds a workspace says so once, and the button reads Open workspace and opens it without making one (AC4)', async () => {
    api.chooserLocalFolder.mockResolvedValueOnce({ ok: true, hasWorkspace: true })
    draw()
    await chooseFolder()
    const notes = document.querySelectorAll('[role="status"]')
    expect(notes).toHaveLength(1)
    expect(notes[0].textContent).toBe('This folder already has a workspace.')
    const create = q<HTMLButtonElement>('[data-chooser-create]')!
    expect(create.textContent).toBe('Open workspace')
    await act(async () => { create.click() })
    await flush()
    expect(api.chooserMakeLocalWorkspace).not.toHaveBeenCalled()
    expect(setTrusted).not.toHaveBeenCalled()
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'history', rootPath: FOLDER })
  })

  it('Back and Esc make nothing (AC5)', async () => {
    draw()
    await chooseFolder()
    act(() => q('[data-chooser-back]')!.click())
    expect(onBack).toHaveBeenCalledOnce()
    act(() => { q('[data-chooser-choose]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(onBack).toHaveBeenCalledTimes(2)
    expect(api.chooserMakeLocalWorkspace).not.toHaveBeenCalled()
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('a folder where no workspace can be made says so and opens nothing', async () => {
    api.chooserMakeLocalWorkspace.mockResolvedValueOnce({ ok: false, reason: 'cant-write' })
    draw()
    await chooseFolder()
    await act(async () => { q('[data-chooser-create]')!.click() })
    await flush()
    expect(q('[role="alert"]')!.textContent).toBe('A workspace can\'t be made in this folder.')
    expect(onOpen).not.toHaveBeenCalled()
    expect(setTrusted).not.toHaveBeenCalled()
  })

  it('mid-session the window choice shows; at launch it doesn\'t (AC6, DS-24)', () => {
    draw('mid-session')
    expect(q('[data-chooser-window-choice]')).not.toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    draw('launch')
    expect(q('[data-chooser-window-choice]')).toBeNull()
  })
})

describe('T-I-23.4.23 the Where menu and a server chosen (REQ-028 AC1, AC5)', () => {
  it('lists This computer, each server, then Add a server… last; one item is checked, and none says WSL', async () => {
    draw('mid-session', [{ id: 'rec-1', label: 'studio.local' }, { id: 'rec-2', label: 'home-mac.local:2222' }])
    act(() => q('[data-chooser-where]')!.click())
    const menu = q('[data-chooser-menu="where"]')!
    const items = [...menu.querySelectorAll('[role^="menuitem"]')].map(item => item.textContent)
    expect(items).toStrictEqual(['This computer', 'studio.local', 'home-mac.local:2222', 'Add a server…'])
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(1)
    expect(menu.querySelectorAll('[data-chooser-menu-check]')).toHaveLength(1)
    expect(menu.textContent).not.toContain('WSL')
    // Add a server… runs the server steps.
    act(() => (menu.querySelectorAll('[role^="menuitem"]')[3] as HTMLElement).click())
    expect(onAddServer).toHaveBeenCalledOnce()
  })

  it('back from Add a server… (A10): the new server is chosen, even when it reaches the list just after the step', () => {
    const step = (servers: Array<{ id: string; label: string }>) => act(() => root.render(<NewWorkspaceStep mode="mid-session" servers={servers} initialServer="rec-2" onOpen={onOpen} onBack={onBack} onAddServer={onAddServer} />))
    step([{ id: 'rec-1', label: 'studio.local' }])
    expect(q('#chooser-where-value')!.textContent).toBe('This computer')
    step([{ id: 'rec-1', label: 'studio.local' }, { id: 'rec-2', label: 'nas.local' }])
    expect(q('#chooser-where-value')!.textContent).toBe('nas.local')
  })

  it('a server chosen shows its glyph and name as typed, clears the folder, and Create workspace has the server make it, then opens it there', async () => {
    draw()
    await chooseFolder()
    act(() => q('[data-chooser-where]')!.click())
    act(() => (q('[data-chooser-menu="where"]')!.querySelectorAll('[role^="menuitem"]')[1] as HTMLElement).click())
    const where = q('[data-chooser-where]')!
    expect(where.textContent).toBe('studio.local')
    expect(where.querySelectorAll('svg')).toHaveLength(2) // HardDrives, then the caret
    expect(q('[data-chooser-folder]')!.textContent).toBe('No folder chosen')
    // Choose… opens CoOperate's own folder browser, not the system dialog.
    api.chooserServerFolders.mockImplementation(async (_id: string, ask: { op: string }) =>
      ask.op === 'home' ? { ok: true, home: '/home/sam' }
        : ask.op === 'list' ? { ok: true, folders: [{ name: 'newsletter', path: '/home/sam/newsletter', hasWorkspace: false }] }
          : { ok: true, made: true })
    await chooseFolder()
    expect(api.openFolderDialog).toHaveBeenCalledOnce()
    expect(q('[data-chooser-step="folder-browser"]')).not.toBeNull()
    act(() => q('[data-folder-row]')!.click())
    act(() => q('[data-folder-choose]')!.click())
    expect(q('[data-chooser-folder]')!.textContent).toBe('/home/sam/newsletter')
    await act(async () => { q('[data-chooser-create]')!.click() })
    await flush()
    expect(api.chooserServerFolders).toHaveBeenLastCalledWith('rec-1', { op: 'make-workspace', folder: '/home/sam/newsletter' })
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'server', serverId: 'rec-1', folder: '/home/sam/newsletter', name: 'newsletter' })
  })

  it('a server folder holding a workspace reads Open workspace and opens it without making one (S6)', async () => {
    draw('mid-session')
    act(() => q('[data-chooser-where]')!.click())
    act(() => (q('[data-chooser-menu="where"]')!.querySelectorAll('[role^="menuitem"]')[1] as HTMLElement).click())
    api.chooserServerFolders.mockImplementation(async (_id: string, ask: { op: string }) =>
      ask.op === 'home' ? { ok: true, home: '/home/sam' }
        : ask.op === 'list' ? { ok: true, folders: [{ name: 'site', path: '/home/sam/site', hasWorkspace: true }] }
          : { ok: false, reason: 'unreachable' })
    await chooseFolder()
    act(() => q('[data-folder-row]')!.click())
    act(() => q('[data-folder-choose]')!.click())
    // A folder holding one: Open workspace, and nothing is made.
    expect(q('[data-chooser-create]')!.textContent).toBe('Open workspace')
    api.chooserServerFolders.mockClear()
    await act(async () => { q('[data-chooser-create]')!.click() })
    await flush()
    expect(api.chooserServerFolders).not.toHaveBeenCalled()
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'server', serverId: 'rec-1', folder: '/home/sam/site', name: 'site' })
  })

  it('a server that can\'t be reached when making the workspace says so and opens nothing', async () => {
    draw('mid-session')
    act(() => q('[data-chooser-where]')!.click())
    act(() => (q('[data-chooser-menu="where"]')!.querySelectorAll('[role^="menuitem"]')[1] as HTMLElement).click())
    api.chooserServerFolders.mockImplementation(async (_id: string, ask: { op: string }) =>
      ask.op === 'home' ? { ok: true, home: '/home/sam' }
        : ask.op === 'list' ? { ok: true, folders: [{ name: 'site', path: '/home/sam/site', hasWorkspace: false }] }
          : { ok: false, reason: 'unreachable' })
    await chooseFolder()
    act(() => q('[data-folder-row]')!.click())
    act(() => q('[data-folder-choose]')!.click())
    await act(async () => { q('[data-chooser-create]')!.click() })
    await flush()
    expect(q('[role="alert"]')!.textContent).toBe('Can\'t reach studio.local.')
    expect(onOpen).not.toHaveBeenCalled()
  })
})
