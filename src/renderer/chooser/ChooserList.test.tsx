// The Workspace Chooser's list — Phase 23.4 (Remote Works Like Local REQ-022 to REQ-024, REQ-026; an open row goes to it, REQ-026 AC5)
// Test Plan: remote-works-like-local §4.5.2 to §4.5.6
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChooserData, HistoryEntry } from '../../shared/workspaceChooser'
import { ChooserList, type ChooserOpenRequest } from './ChooserList'
import { CantOpenDialog, useCantOpenStore } from './CantOpenDialog'
import type { ChooserMode, ChooserRowModel } from './chooserModel'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const SERVER = 'studio.local'
const local = (name: string, lastOpened: number, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({ rootPath: `/work/${name}`, name, canvases: [], lastOpened, ...extra })
const onServer = (name: string, lastOpened: number): HistoryEntry & { server: string } => ({
  rootPath: `cate-runtime://srv_abc/srv/${name}`,
  name,
  canvases: [],
  lastOpened,
  connection: { kind: 'server', runtimeId: 'srv_abc', host: SERVER, user: 'sam', remotePath: `/srv/${name}` },
  server: SERVER,
})

function data(overrides: Partial<ChooserData> = {}): ChooserData {
  return {
    history: [
      local('website-redesign', 50, { canvases: [{ id: 'c1', name: 'Main' }, { id: 'c2', name: 'Sketches' }], lastCanvas: 'c2' }),
      local('client-portal', 40),
      onServer('render-farm', 30),
      local('notes', 20),
    ],
    sessions: [{ savedAt: 1_000, windows: [{ workspaces: ['/work/website-redesign', '/work/client-portal'], selected: '/work/client-portal' }] }],
    servers: [{
      id: 'rec-1',
      label: SERVER,
      workspaces: [
        { folder: '/srv/render-farm', name: 'render-farm', canvases: [], lastOpened: 30, known: 'cate-runtime://srv_abc/srv/render-farm' },
        { folder: '/srv/archive', name: 'archive', canvases: [], lastOpened: 10 },
      ],
    }],
    open: [],
    ...overrides,
  }
}

let host: HTMLDivElement
let root: Root
let onOpen: ReturnType<typeof vi.fn>
let onGoTo: ReturnType<typeof vi.fn>
let onRemoveEntry: ReturnType<typeof vi.fn>
let onClose: ReturnType<typeof vi.fn>

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  onOpen = vi.fn()
  onGoTo = vi.fn()
  onRemoveEntry = vi.fn(async () => true)
  onClose = vi.fn()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.querySelectorAll('[data-chooser-menu]').forEach(menu => menu.remove())
  useCantOpenStore.setState({ failures: [] })
})

function render(chooser: ChooserData, mode: ChooserMode = 'launch') {
  act(() => {
    root.render(
      <ChooserList
        data={chooser}
        mode={mode}
        onOpen={onOpen as unknown as (request: ChooserOpenRequest) => void}
        onGoTo={onGoTo as unknown as (row: ChooserRowModel) => void}
        onRemoveEntry={onRemoveEntry as unknown as () => Promise<boolean>}
        onNewWorkspace={() => {}}
        onAddServer={() => {}}
        onClose={onClose as unknown as () => void}
      />,
    )
  })
}

const rows = () => [...host.querySelectorAll<HTMLElement>('[data-chooser-row]')]
const row = (name: string) => rows().find(item => item.textContent?.includes(name))!
const groups = () => [...host.querySelectorAll('[data-chooser-group]')].map(group => group.textContent)
const button = () => host.querySelector<HTMLButtonElement>('[data-chooser-open]')!
const key = (target: Element, name: string, init: KeyboardEventInit = {}) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })) })
const ticked = () => rows().filter(item => item.getAttribute('aria-checked') === 'true').map(item => item.querySelector('span.truncate')!.textContent)

describe('the list', () => {
  it('T-I-23.4.18 groups: the previous session ticked, Earlier, then each server\'s workspaces not already shown; the button focused', () => {
    render(data())
    expect(groups()).toStrictEqual(['Open in your previous session', 'Earlier', SERVER])
    expect(rows().map(item => item.querySelector('span.truncate')!.textContent)).toStrictEqual(['website-redesign', 'client-portal', 'render-farm', 'notes', 'archive'])
    expect(ticked()).toStrictEqual(['website-redesign', 'client-portal'])
    expect(document.activeElement).toBe(button())
    expect(button().textContent).toBe('Open 2 workspaces')
  })

  it('T-I-23.4.18 at launch a "Can\'t open" message showing before the list comes back keeps the focus on Close; after the last one the button takes it', () => {
    const gone = (name: string) => ({ rootPath: `/work/${name}`, name, reason: 'folder-missing' as const, path: `/work/${name}` })
    act(() => useCantOpenStore.getState().add([gone('website-redesign'), gone('client-portal')]))
    const message = document.createElement('div')
    document.body.append(message)
    const messageRoot = createRoot(message)
    act(() => messageRoot.render(<CantOpenDialog onRemove={async () => {}} />))
    const close = () => document.querySelector<HTMLButtonElement>('[data-cant-open-close]')!
    expect(document.activeElement).toBe(close())
    render(data())
    expect(document.activeElement).toBe(close())
    // The second message gets the focus too.
    act(() => close().click())
    expect(document.querySelector('[data-cant-open] h3')!.textContent).toContain('client-portal')
    expect(document.activeElement).toBe(close())
    act(() => close().click())
    expect(document.querySelector('[data-cant-open]')).toBeNull()
    expect(document.activeElement).toBe(button())
    act(() => messageRoot.unmount())
    message.remove()
  })

  it('T-I-23.4.18 a canvas name only with more than one canvas; a server marker only for a server workspace', () => {
    render(data())
    expect(row('website-redesign').querySelector('[data-chooser-canvas]')?.textContent).toBe('· Sketches')
    expect(row('client-portal').querySelector('[data-chooser-canvas]')).toBeNull()
    for (const name of ['website-redesign', 'client-portal', 'notes']) {
      expect(row(name).getAttribute('data-row-kind')).toBe('local')
      expect(row(name).querySelector('[data-chooser-server-marker]')).toBeNull()
    }
    for (const name of ['render-farm', 'archive']) {
      expect(row(name).getAttribute('data-row-kind')).toBe('server')
      const markers = row(name).querySelectorAll('[data-chooser-server-marker]')
      expect(markers).toHaveLength(1)
      expect(markers[0].textContent).toBe(SERVER)
      expect(markers[0].querySelectorAll('svg')).toHaveLength(1)
    }
  })

  it('T-I-23.4.18 clicks and keys: a click ticks, arrows move, Space ticks, Return opens what is ticked; the count follows', () => {
    render(data())
    act(() => row('notes').click())
    expect(ticked()).toStrictEqual(['website-redesign', 'client-portal', 'notes'])
    expect(button().textContent).toBe('Open 3 workspaces')
    act(() => row('website-redesign').focus())
    key(row('website-redesign'), 'ArrowDown')
    expect(document.activeElement).toBe(row('client-portal'))
    key(row('client-portal'), ' ')
    expect(ticked()).toStrictEqual(['website-redesign', 'notes'])
    expect(button().textContent).toBe('Open 2 workspaces')
    key(row('client-portal'), 'Enter')
    expect(onOpen).toHaveBeenCalledWith({
      entries: [{ kind: 'history', rootPath: '/work/website-redesign', canvas: 'c2' }, { kind: 'history', rootPath: '/work/notes' }],
      target: 'launch',
      session: 1_000,
    })
  })

  it('T-I-23.4.18 one ticked reads "Open 1 workspace"; none ticked disables the button', () => {
    render(data())
    act(() => row('website-redesign').click())
    expect(button().textContent).toBe('Open 1 workspace')
    act(() => row('client-portal').click())
    expect(button().textContent).toBe('Open 0 workspaces')
    expect(button().disabled).toBe(true)
    act(() => button().click())
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('T-I-23.4.18 opened with nothing ticked (the button disabled): the first row has the focus and ↓ moves it', () => {
    render(data(), 'mid-session')
    expect(button().disabled).toBe(true)
    expect(document.activeElement).toBe(rows()[0])
    key(rows()[0], 'ArrowDown')
    expect(document.activeElement).toBe(rows()[1])
  })

  it('T-I-23.4.18 Esc does nothing at launch and closes the chooser mid-session', () => {
    render(data())
    key(row('notes'), 'Escape')
    expect(onClose).not.toHaveBeenCalled()
    act(() => root.unmount())
    root = createRoot(host)
    render(data(), 'mid-session')
    key(row('notes'), 'Escape')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('T-I-23.4.19 with ten ticked-plus-open no other row can be ticked and a line says so; unticking one frees them', () => {
    const history = Array.from({ length: 12 }, (_, index) => local(`project-${index + 1}`, 100 - index))
    const open = history.slice(0, 3).map(entry => ({ rootPath: entry.rootPath, thisWindow: true }))
    render(data({ history, sessions: [], servers: [], open }), 'mid-session')
    expect(host.querySelector('[data-chooser-cap-line]')).toBeNull()
    for (let index = 4; index <= 10; index++) act(() => row(`project-${index}`).click())
    expect(host.querySelector('[data-chooser-cap-line]')?.textContent).toBe('Up to 10 workspaces can be open at once.')
    for (const name of ['project-11', 'project-12']) {
      expect(row(name).getAttribute('aria-disabled')).toBe('true')
      expect(row(name).querySelector<HTMLInputElement>('input')!.disabled).toBe(true)
      act(() => row(name).click())
    }
    expect(ticked()).toHaveLength(7)
    // A ticked row stays enabled and unticks.
    expect(row('project-4').querySelector<HTMLInputElement>('input')!.disabled).toBe(false)
    act(() => row('project-4').click())
    expect(host.querySelector('[data-chooser-cap-line]')).toBeNull()
    act(() => row('project-11').click())
    expect(ticked()).toContain('project-11')
  })

  it('T-I-23.4.19 no row shows an error mark, whatever the server', () => {
    render(data())
    const text = host.textContent ?? ''
    expect(text).not.toMatch(/can't|unreachable|error/i)
    expect(host.querySelector('[data-runtime-dot], [role="alert"]')).toBeNull()
  })
})

describe('the canvas', () => {
  it('T-I-23.4.20 the canvas menu lists the canvases with the last shown checked; picking another changes the row and is sent', () => {
    render(data())
    const trigger = row('website-redesign').querySelector<HTMLButtonElement>('[data-chooser-canvas]')!
    act(() => trigger.click())
    const menu = document.querySelector('[data-chooser-menu="canvas"]')!
    expect(menu.parentElement).toBe(document.body)
    const items = [...menu.querySelectorAll('[role="menuitemradio"]')]
    expect(items.map(item => item.textContent)).toStrictEqual(['Main', 'Sketches'])
    expect(items.map(item => item.getAttribute('aria-checked'))).toStrictEqual(['false', 'true'])
    expect(menu.querySelectorAll('[data-chooser-menu-check]')).toHaveLength(1)
    act(() => (items[0] as HTMLElement).click())
    expect(document.querySelector('[data-chooser-menu]')).toBeNull()
    expect(row('website-redesign').querySelector('[data-chooser-canvas]')?.textContent).toBe('· Main')
    // Picking a canvas leaves the ticks as they were.
    expect(ticked()).toStrictEqual(['website-redesign', 'client-portal'])
    act(() => button().click())
    expect(onOpen.mock.calls[0][0].entries[0]).toStrictEqual({ kind: 'history', rootPath: '/work/website-redesign', canvas: 'c1' })
  })
})

describe('removing from the list', () => {
  it('T-I-23.4.21 a server row asks to confirm, then calls the server; the row leaves', async () => {
    render(data())
    act(() => row('archive').querySelector<HTMLButtonElement>('[data-chooser-row-more]')!.click())
    const item = document.querySelector<HTMLElement>('[data-chooser-menu="row-more"] [role="menuitem"]')!
    expect(item.textContent).toBe('Remove from list')
    act(() => item.click())
    const step = host.querySelector('[data-chooser-step="remove-server-entry"]')!
    expect(step.querySelector('h1')?.textContent).toBe(`Remove archive from ${SERVER}'s list?`)
    expect(document.activeElement?.textContent).toBe('Cancel')
    expect(onRemoveEntry).not.toHaveBeenCalled()
    const remove = [...step.querySelectorAll('button')].find(candidate => candidate.textContent === 'Remove')!
    await act(async () => { remove.click() })
    expect(onRemoveEntry).toHaveBeenCalledWith({ kind: 'server', serverId: 'rec-1', folder: '/srv/archive' })
    expect(host.querySelector('[data-chooser-step="list"]')).not.toBeNull()
  })

  it('T-I-23.4.21 the server can\'t be reached: it says so and nothing is removed', async () => {
    onRemoveEntry = vi.fn(async () => false)
    render(data())
    act(() => row('archive').querySelector<HTMLButtonElement>('[data-chooser-row-more]')!.click())
    act(() => document.querySelector<HTMLElement>('[data-chooser-menu="row-more"] [role="menuitem"]')!.click())
    const remove = [...host.querySelectorAll('button')].find(candidate => candidate.textContent === 'Remove')!
    remove.focus()
    await act(async () => { remove.click() })
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(`Can't reach ${SERVER}, so nothing was removed.`)
    // Focus is back on Cancel, not lost with the busy Remove (C-36).
    expect(document.activeElement?.textContent).toBe('Cancel')
    // Back: the row is still there.
    act(() => host.querySelector<HTMLButtonElement>('[data-chooser-back]')!.click())
    expect(row('archive')).toBeTruthy()
  })

  it('T-I-23.4.21 a local row leaves at once, with no confirm', async () => {
    render(data())
    act(() => row('notes').querySelector<HTMLButtonElement>('[data-chooser-row-more]')!.click())
    await act(async () => { document.querySelector<HTMLElement>('[data-chooser-menu="row-more"] [role="menuitem"]')!.click() })
    expect(onRemoveEntry).toHaveBeenCalledWith({ kind: 'history', rootPath: '/work/notes' })
    expect(host.querySelector('[data-chooser-step="remove-server-entry"]')).toBeNull()
  })

  it('T-I-23.4.21 a refreshed server list replaces its rows without unticking or moving focus', () => {
    const before = data()
    render(before)
    act(() => row('archive').click())
    act(() => row('notes').focus())
    const refreshed = { ...before, servers: [{ ...before.servers[0], workspaces: [...before.servers[0].workspaces, { folder: '/srv/new-site', name: 'new-site', canvases: [], lastOpened: 60 }] }] }
    render(refreshed)
    expect(rows().map(item => item.querySelector('span.truncate')!.textContent)).toContain('new-site')
    expect(ticked()).toStrictEqual(['website-redesign', 'client-portal', 'archive'])
    expect(document.activeElement).toBe(row('notes'))
  })
})

describe('mid-session', () => {
  it('T-I-23.4.22 "Open now" rows say Open and can\'t be ticked; the window choice shows, Add to this window first', () => {
    render(data({ open: [{ rootPath: '/work/website-redesign', thisWindow: true }, { rootPath: '/work/client-portal', thisWindow: false }] }), 'mid-session')
    expect(groups()[0]).toBe('Open now')
    const openRow = row('website-redesign')
    expect(openRow.textContent).toContain('Open')
    expect(openRow.querySelector('input')).toBeNull()
    expect(openRow.getAttribute('aria-checked')).toBeNull()
    expect(openRow.getAttribute('aria-disabled')).toBeNull()
    expect(ticked()).toStrictEqual([])
    const choice = host.querySelector('[data-chooser-window-choice]')!
    const radios = [...choice.querySelectorAll('[role="radio"]')]
    expect(radios.map(radio => radio.textContent)).toStrictEqual(['Add to this window', 'New window'])
    expect(radios.map(radio => radio.getAttribute('aria-checked'))).toStrictEqual(['true', 'false'])
    act(() => row('notes').click())
    act(() => (radios[1] as HTMLElement).click())
    act(() => button().click())
    expect(onOpen).toHaveBeenCalledWith({ entries: [{ kind: 'history', rootPath: '/work/notes' }], target: 'new-window' })
  })

  // As main sends it: a server workspace just joined isn't in the history yet, its root is
  // percent-encoded, and the server's list doesn't know it.
  const joinedRoot = 'cooperate-runtime://srv_def/srv/Design%20Files'
  const joined = (extra: Partial<ChooserData['open'][number]> = {}) => data({
    servers: [{ id: 'rec-1', label: SERVER, workspaces: [
      { folder: '/srv/Design Files', name: 'Design Files', canvases: [], lastOpened: 60 },
      { folder: '/srv/archive', name: 'archive', canvases: [], lastOpened: 10 },
    ] }],
    open: [{ rootPath: '/work/notes', thisWindow: true }, { rootPath: joinedRoot, thisWindow: true, ...extra }],
  })

  it('T-I-23.4.22 an open server workspace not in the history is one "Open now" row, the server\'s, and its server\'s group leaves it out', () => {
    render(joined({ server: SERVER, serverId: 'rec-1', folder: '/srv/Design Files' }), 'mid-session')
    const openRow = rows().find(item => item.getAttribute('data-row-key') === joinedRoot)!
    expect(openRow.hasAttribute('data-chooser-row-open')).toBe(true)
    expect(openRow.getAttribute('data-row-kind')).toBe('server')
    expect(openRow.querySelector('span.truncate')!.textContent).toBe('Design Files')
    expect(openRow.querySelectorAll('[data-chooser-server-marker] svg')).toHaveLength(1)
    expect(openRow.querySelector('[data-chooser-server-marker]')!.textContent).toBe(SERVER)
    expect(rows().filter(item => item.textContent?.includes('Design Files'))).toHaveLength(1)
    expect(row('archive').getAttribute('aria-checked')).toBe('false')
  })

  it('T-I-23.4.22 an open server workspace whose server isn\'t known here: a server row named by its address, never a local row', () => {
    render(joined({ server: 'old-box.lan' }), 'mid-session')
    const openRow = rows().find(item => item.getAttribute('data-row-key') === joinedRoot)!
    expect(openRow.getAttribute('data-row-kind')).toBe('server')
    expect(openRow.querySelector('[data-chooser-server-marker]')!.textContent).toBe('old-box.lan')
    // Nothing ties it to a listed server's folder, so that row stays as it is.
    expect(rows().filter(item => item.textContent?.includes('Design Files'))).toHaveLength(2)
  })

  it('T-I-23.4.32 at launch, a server workspace another window has (not in the history) is marked Open in its server\'s group, and going to it names its root', () => {
    render(joined({ thisWindow: false, server: SERVER, serverId: 'rec-1', folder: '/srv/Design Files' }))
    const openRow = row('Design Files')
    expect(openRow.hasAttribute('data-chooser-row-open')).toBe(true)
    expect(openRow.getAttribute('aria-checked')).toBeNull()
    act(() => openRow.click())
    expect(onGoTo.mock.calls[0]![0]).toMatchObject({ open: true, rootPath: joinedRoot, entry: { kind: 'history', rootPath: joinedRoot } })
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('T-I-23.4.22 at launch there is no window choice', () => {
    render(data())
    expect(host.querySelector('[data-chooser-window-choice]')).toBeNull()
  })
})

describe('going to an open workspace', () => {
  const twoWindows = { open: [{ rootPath: '/work/website-redesign', thisWindow: true }, { rootPath: '/work/client-portal', thisWindow: false }] }

  it('T-I-23.4.32 a click on an "Open now" row goes to it, in this window or another; ticks on other rows are dropped', () => {
    render(data(twoWindows), 'mid-session')
    act(() => row('notes').click())
    expect(ticked()).toStrictEqual(['notes'])
    act(() => row('client-portal').click())
    expect(onGoTo).toHaveBeenCalledOnce()
    expect(onGoTo.mock.calls[0]![0]).toMatchObject({ key: '/work/client-portal', open: true, entry: { kind: 'history', rootPath: '/work/client-portal' } })
    act(() => row('website-redesign').click())
    expect(onGoTo.mock.calls[1]![0]).toMatchObject({ key: '/work/website-redesign', open: true, openHere: true })
    expect(onGoTo.mock.calls[0]![0]).not.toHaveProperty('openHere')
    // Going there opens nothing ticked; the open row itself never ticks.
    expect(onOpen).not.toHaveBeenCalled()
    expect(ticked()).toStrictEqual(['notes'])
  })

  it('T-I-23.4.32 the keys reach an open row: ↑ moves onto it, Space or Return goes to it', () => {
    render(data(twoWindows), 'mid-session')
    const first = rows().find(item => !item.hasAttribute('data-chooser-row-open'))!
    expect(document.activeElement).toBe(first)
    key(first, 'ArrowUp')
    expect(document.activeElement).toBe(row('client-portal'))
    key(row('client-portal'), ' ')
    expect(onGoTo).toHaveBeenCalledTimes(1)
    key(row('client-portal'), 'ArrowUp')
    expect(document.activeElement).toBe(row('website-redesign'))
    key(row('website-redesign'), 'Enter')
    expect(onGoTo.mock.calls.map(call => (call[0] as ChooserRowModel).key)).toStrictEqual(['/work/client-portal', '/work/website-redesign'])
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('T-I-23.4.32 at launch, a workspace another window has is marked Open where it is listed, not ticked, and a click goes to it', () => {
    render(data({ open: [{ rootPath: '/work/client-portal', thisWindow: false }] }))
    expect(groups()).toStrictEqual(['Open in your previous session', 'Earlier', SERVER])
    const openRow = row('client-portal')
    expect(openRow.hasAttribute('data-chooser-row-open')).toBe(true)
    expect(openRow.querySelector('input')).toBeNull()
    expect(ticked()).toStrictEqual(['website-redesign'])
    expect(button().textContent).toBe('Open 1 workspace')
    act(() => openRow.click())
    expect(onGoTo.mock.calls[0]![0]).toMatchObject({ key: '/work/client-portal', open: true })
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('T-I-23.4.32 a row nobody has open still ticks: a click is never a go-to', () => {
    render(data(twoWindows), 'mid-session')
    act(() => row('notes').click())
    act(() => row('archive').click())
    expect(onGoTo).not.toHaveBeenCalled()
    expect(ticked()).toStrictEqual(['notes', 'archive'])
  })
})
