// CoOperate's folder browser — Phase 23.4 (Remote Works Like Local REQ-028 AC3, AC4, AC6; REQ-036 AC2)
// Test Plan: remote-works-like-local §4.5.8
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowsedFolder } from '../../shared/workspaceChooser'
import { crumbsOf, ServerFolderBrowser, type FolderSource } from './ServerFolderBrowser'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const folder = (path: string, hasWorkspace = false): BrowsedFolder => ({ name: path.split('/').pop()!, path, hasWorkspace })
const TREE: Record<string, BrowsedFolder[]> = {
  '/': [folder('/home')],
  '/home': [folder('/home/sam')],
  '/home/sam': [folder('/home/sam/archive'), folder('/home/sam/website-redesign', true)],
  '/home/sam/archive': [],
}

let host: HTMLDivElement
let root: Root
let onChoose: ReturnType<typeof vi.fn>
let onCancel: ReturnType<typeof vi.fn>
let source: FolderSource & { start: ReturnType<typeof vi.fn>; list: ReturnType<typeof vi.fn>; makeFolder: ReturnType<typeof vi.fn> }

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  onChoose = vi.fn()
  onCancel = vi.fn()
  source = {
    start: vi.fn(async () => ({ ok: true as const, folder: '/home/sam' })),
    list: vi.fn(async (at: string) => TREE[at] ? { ok: true as const, folders: TREE[at] } : { ok: false as const, reason: 'not-found' as const }),
    makeFolder: vi.fn(async (parent: string, name: string) => {
      const made = folder(`${parent}/${name}`)
      TREE[parent] = [...TREE[parent], made]
      return { ok: true as const, path: made.path }
    }),
  }
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete TREE['/home/sam/newsletter']
  TREE['/home/sam'] = TREE['/home/sam'].filter(item => item.name !== 'newsletter')
})

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const q = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)
const rows = () => [...host.querySelectorAll<HTMLElement>('[data-folder-row]')]
const crumbs = () => [...host.querySelectorAll<HTMLElement>('[data-folder-crumb]')].map(crumb => crumb.textContent)

async function draw(keepForm = false, root_ = { path: '/', label: 'studio.local' }) {
  act(() => root.render(<ServerFolderBrowser source={source} root={root_} server="studio.local" keepForm={keepForm} onChoose={onChoose} onCancel={onCancel} />))
  await flush()
}

describe('T-I-23.4.24 the server folder browser', () => {
  it('opens at the account\'s home folder, the path across the top, folders as rows, "Workspace" on one that holds a workspace; Choose waits for a folder (AC3)', async () => {
    await draw()
    expect(source.start).toHaveBeenCalledExactlyOnceWith()
    expect(source.list).toHaveBeenCalledExactlyOnceWith('/home/sam')
    expect(crumbs()).toStrictEqual(['studio.local', 'home', 'sam'])
    expect(q('[aria-current="page"]')!.textContent).toBe('sam')
    expect(rows().map(row => row.textContent)).toStrictEqual(['archive', 'website-redesignWorkspace'])
    expect(rows()[0].querySelector('[data-folder-workspace]')).toBeNull()
    expect(q<HTMLButtonElement>('[data-folder-choose]')!.disabled).toBe(true)
    act(() => rows()[1].click())
    expect(rows()[1].getAttribute('aria-selected')).toBe('true')
    act(() => q('[data-folder-choose]')!.click())
    expect(onChoose).toHaveBeenCalledExactlyOnceWith(folder('/home/sam/website-redesign', true))
  })

  it('the path\'s parts go back up; a double-click or Return goes into a folder; an empty one says so', async () => {
    await draw()
    act(() => (host.querySelectorAll<HTMLButtonElement>('button[data-folder-crumb]')[1]).click())
    await flush()
    expect(source.list).toHaveBeenLastCalledWith('/home')
    expect(crumbs()).toStrictEqual(['studio.local', 'home'])
    act(() => rows()[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    await flush()
    expect(crumbs()).toStrictEqual(['studio.local', 'home', 'sam'])
    const list = q('[data-folder-list]')!
    act(() => { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    act(() => { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    await flush()
    expect(crumbs()).toStrictEqual(['studio.local', 'home', 'sam', 'archive'])
    expect(list.textContent).toBe('No folders here.')
    // The root part goes to the top.
    act(() => (host.querySelectorAll<HTMLButtonElement>('button[data-folder-crumb]')[0]).click())
    await flush()
    expect(source.list).toHaveBeenLastCalledWith('/')
  })

  it('New Folder: a name field and Create make the folder there and select it (AC4)', async () => {
    await draw()
    act(() => q('[data-folder-new]')!.click())
    const field = q<HTMLInputElement>('[data-folder-new-name]')!
    expect(q<HTMLButtonElement>('[data-folder-choose]')!.disabled).toBe(true)
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'newsletter')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    await flush()
    expect(source.makeFolder).toHaveBeenCalledExactlyOnceWith('/home/sam', 'newsletter')
    const selected = rows().find(row => row.getAttribute('aria-selected') === 'true')
    expect(selected?.textContent).toBe('newsletter')
    expect(q<HTMLButtonElement>('[data-folder-choose]')!.disabled).toBe(false)
  })

  it('a name the server refuses is said under the field, and nothing is made', async () => {
    source.makeFolder.mockResolvedValueOnce({ ok: false, reason: 'exists' } as never)
    await draw()
    act(() => q('[data-folder-new]')!.click())
    const field = q<HTMLInputElement>('[data-folder-new-name]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'archive')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    await flush()
    expect(q('[role="alert"]')!.textContent).toBe('That name can\'t be used: a folder or file of that name is already there.')
    expect(rows().map(row => row.textContent)).toStrictEqual(['archive', 'website-redesignWorkspace'])
  })

  it('a refused name gets its field back: focused, its text selected, to correct from the keyboard', async () => {
    let answer!: (value: { ok: false; reason: 'exists' }) => void
    source.makeFolder.mockReturnValueOnce(new Promise(resolve => { answer = resolve }) as never)
    await draw()
    act(() => q('[data-folder-new]')!.click())
    const field = q<HTMLInputElement>('[data-folder-new-name]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'archive')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    // While the name is checked the field is disabled, and a browser drops its focus
    // (jsdom keeps it there, so it is moved away here as a browser does).
    expect(field.disabled).toBe(true)
    const elsewhere = document.createElement('button')
    document.body.append(elsewhere)
    act(() => elsewhere.focus())
    expect(document.activeElement).toBe(elsewhere)
    await act(async () => { answer({ ok: false, reason: 'exists' }) })
    await flush()
    expect(q('[role="alert"]')).not.toBeNull()
    expect(document.activeElement).toBe(field)
    expect([field.selectionStart, field.selectionEnd]).toStrictEqual([0, 'archive'.length])
    elsewhere.remove()
  })

  it('a server that can\'t be reached: "Can\'t reach {server}." with Try again in the list; New Folder and Choose disabled; Try again lists it (AC6)', async () => {
    source.list.mockResolvedValueOnce({ ok: false, reason: 'unreachable' } as never)
    await draw()
    const list = q('[data-folder-list]')!
    expect(list.textContent).toBe('Can\'t reach studio.local.Try again')
    expect(list.querySelectorAll('button')).toHaveLength(1)
    expect(q<HTMLButtonElement>('[data-folder-new]')!.disabled).toBe(true)
    expect(q<HTMLButtonElement>('[data-folder-choose]')!.disabled).toBe(true)
    await act(async () => { list.querySelector('button')!.click() })
    await flush()
    expect(rows()).toHaveLength(2)
    expect(q<HTMLButtonElement>('[data-folder-new]')!.disabled).toBe(false)
  })

  it('an older server that can\'t show its folders says so plainly (INV-05)', async () => {
    source.start.mockResolvedValueOnce({ ok: false, reason: 'older' } as never)
    await draw()
    expect(q('[data-folder-list]')!.textContent).toBe('studio.local needs a newer CoOperate to show its folders here.')
    expect(q<HTMLButtonElement>('[data-folder-choose]')!.disabled).toBe(true)
  })

  it('Cancel, Back and Esc choose nothing', async () => {
    await draw()
    act(() => q('[data-chooser-back]')!.click())
    act(() => [...host.querySelectorAll('button')].find(button => button.textContent === 'Cancel')!.click())
    act(() => { q('[data-folder-list]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(onCancel).toHaveBeenCalledTimes(3)
    expect(onChoose).not.toHaveBeenCalled()
  })

  it('the Keep / Move form: the workspace is the top of the path, nothing above it, no Workspace marks, and the folder shown can be chosen (REQ-036 AC2)', async () => {
    source.start.mockResolvedValueOnce({ ok: true, folder: '/home/sam/archive' } as never)
    await draw(true, { path: '/home/sam', label: 'website-redesign' })
    expect(q('[data-chooser-step="folder-browser-keep"]')).not.toBeNull()
    expect(crumbs()).toStrictEqual(['website-redesign', 'archive'])
    expect(q('[data-folder-workspace]')).toBeNull()
    expect(q<HTMLButtonElement>('[data-folder-choose]')!.disabled).toBe(false)
    act(() => q('[data-folder-choose]')!.click())
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ path: '/home/sam/archive' }))
  })

  it('the Keep / Move form at the workspace\'s top: the workspace itself can\'t be chosen, a folder in it can', async () => {
    source.start.mockResolvedValueOnce({ ok: true, folder: '/home/sam' } as never)
    await draw(true, { path: '/home/sam', label: 'website-redesign' })
    expect(q<HTMLButtonElement>('[data-folder-choose]')!.disabled).toBe(true)
    act(() => q('[data-folder-row]')!.click())
    expect(q<HTMLButtonElement>('[data-folder-choose]')!.disabled).toBe(false)
  })
})

describe('the path across the top', () => {
  it('parts from the top down, each going back to its folder; nothing above the top', () => {
    expect(crumbsOf({ path: '/', label: 'studio.local' }, '/home/sam')).toStrictEqual([
      { label: 'studio.local', path: '/', root: true }, { label: 'home', path: '/home' }, { label: 'sam', path: '/home/sam' },
    ])
    expect(crumbsOf({ path: '/srv/site', label: 'site' }, '/srv/site/artifacts')).toStrictEqual([
      { label: 'site', path: '/srv/site', root: true }, { label: 'artifacts', path: '/srv/site/artifacts' },
    ])
    expect(crumbsOf({ path: '/srv/site', label: 'site' }, '/srv')).toStrictEqual([{ label: 'site', path: '/srv/site', root: true }])
  })
})
