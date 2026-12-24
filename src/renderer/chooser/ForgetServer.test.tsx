// @vitest-environment jsdom
// Forget a server — Phase 23.4 (Remote Works Like Local REQ-031 AC1 to AC3; REQ-018's
// screen; Build Spec C-44; boards F1, F2, F3). Test Plan §4.5.11:
// remote-works-like-local
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChooserData } from '../../shared/workspaceChooser'
import type { ForgetServerResult } from '../../shared/serverSignIn'
import { ChooserList } from './ChooserList'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const SERVER = 'studio.local'
const chooser = (): ChooserData => ({
  history: [{ rootPath: '/work/notes', name: 'notes', canvases: [], lastOpened: 20 }],
  sessions: [],
  servers: [
    { id: 'rec-studio', label: SERVER, workspaces: [{ folder: '/srv/archive', name: 'archive', canvases: [], lastOpened: 10 }] },
    // Added, with nothing on its list yet: its heading still shows (A9), with its menu.
    { id: 'rec-nas', label: 'nas.local', workspaces: [] },
  ],
  open: [],
})

let host: HTMLDivElement
let root: Root
let onForgotten: ReturnType<typeof vi.fn>
let answers: ForgetServerResult[]
const serverForget = vi.fn(async (_id: string, _opts?: { evenIfUnreachable?: boolean }) => answers.shift()!)

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  onForgotten = vi.fn()
  serverForget.mockClear()
  answers = []
  Object.assign(window, { electronAPI: { serverForget } })
  act(() => root.render(
    <ChooserList data={chooser()} mode="mid-session" onOpen={() => {}} onGoTo={() => {}} onRemoveEntry={async () => true} onNewWorkspace={() => {}} onAddServer={() => {}} onClose={() => {}} onForgotten={onForgotten as unknown as () => void} />,
  ))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T & HTMLElement>(selector)
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === name)!
const heading = (server: string) => [...document.querySelectorAll('[data-chooser-group]')].find(group => group.textContent?.includes(server))!

function openForget(server = SERVER) {
  act(() => heading(server).querySelector<HTMLButtonElement>('[data-chooser-server-more]')!.click())
  const items = [...document.querySelectorAll('[data-chooser-menu] [role^="menuitem"]')]
  act(() => (items[0] as HTMLElement).click())
}

describe('T-I-23.4.27 Forget this server', () => {
  it('T-I-23.4.27 every server\'s heading has a … named for it, whose menu has one item, in the failed colour (AC1; F1)', () => {
    expect([...document.querySelectorAll('[data-chooser-server-more]')].map(more => more.getAttribute('aria-label'))).toStrictEqual(['More for studio.local', 'More for nas.local'])
    act(() => heading(SERVER).querySelector<HTMLButtonElement>('[data-chooser-server-more]')!.click())
    const items = [...document.querySelectorAll<HTMLElement>('[data-chooser-menu] [role^="menuitem"]')]
    expect(items.map(item => item.textContent)).toStrictEqual(['Forget this server…'])
    expect(items[0].className).toContain('text-status-failed')
  })

  it('T-I-23.4.27 the heading menu opens 1 px below the heading row, its right edge 18 px left of the … (F1; Build Spec C-32)', () => {
    const row = heading(SERVER) as HTMLElement
    const more = row.querySelector<HTMLButtonElement>('[data-chooser-server-more]')!
    const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) })
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(box(20, 100, 500, 32))
    vi.spyOn(more, 'getBoundingClientRect').mockReturnValue(box(494, 111, 16, 16))
    act(() => more.click())
    const menu = $('[data-chooser-menu="server-more"]')!
    expect(menu.style.top).toBe('133px')
    expect(parseFloat(menu.style.left) + 202).toBe(510 - 18)
  })

  it('T-I-23.4.27 F2: its title and words, Cancel focused then Forget (danger outline); Cancel forgets nothing (AC2)', () => {
    openForget()
    expect($('[data-chooser-step]')!.getAttribute('data-chooser-step')).toBe('forget-server-f2')
    expect($('[data-chooser-step] h1')!.textContent).toBe('Forget studio.local?')
    expect(document.body.textContent).toContain("This computer's access is removed from studio.local, and its workspaces leave this list. Nothing on the server is deleted.")
    const footer = [...document.querySelectorAll('.chooser-step-footer button')]
    expect(footer.map(b => b.textContent)).toStrictEqual(['Cancel', 'Forget'])
    expect(document.activeElement).toBe(footer[0])
    expect(footer[1].className).toContain('text-status-failed')
    act(() => button('Cancel').click())
    expect(serverForget).not.toHaveBeenCalled()
    expect($('[data-chooser-step]')!.getAttribute('data-chooser-step')).toBe('list')
  })

  it('T-I-23.4.27 reached: Forget asks the server once, its Forget disabled meanwhile; the list is read again (AC2)', async () => {
    let finish!: (result: ForgetServerResult) => void
    serverForget.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    openForget()
    act(() => button('Forget').click())
    expect(button('Forget').disabled).toBe(true)
    await act(async () => { finish({ forgotten: true, keyStillOnServer: false }) })
    await flush()
    expect(serverForget).toHaveBeenCalledWith('rec-studio', undefined)
    expect(onForgotten).toHaveBeenCalledOnce()
    expect($('[data-chooser-step]')!.getAttribute('data-chooser-step')).toBe('list')
  })

  it('T-I-23.4.27 not reached: F3 says the key stays on the server and where to remove it; Cancel keeps the server (AC3)', async () => {
    answers = [{ forgotten: false, keyStillOnServer: true, unreachable: true }]
    openForget()
    await act(async () => { button('Forget').click() })
    await flush()
    expect($('[data-chooser-step]')!.getAttribute('data-chooser-step')).toBe('forget-server-f3')
    expect(document.body.textContent).toContain("studio.local can't be reached right now. It's forgotten on this computer, and its workspaces leave the list. This computer's key stays on studio.local; you can remove it there, in Global Settings › General, under the computers that can connect.")
    expect(document.activeElement).toBe(button('Cancel'))
    act(() => button('Cancel').click())
    expect(serverForget).toHaveBeenCalledTimes(1)
    expect(onForgotten).not.toHaveBeenCalled()
    expect(heading(SERVER)).toBeDefined()
  })

  it('T-I-23.4.27 not reached, then Forget on F3: forgotten on this computer only, even unreached (AC3)', async () => {
    answers = [{ forgotten: false, keyStillOnServer: true, unreachable: true }, { forgotten: true, keyStillOnServer: true }]
    openForget('nas.local')
    await act(async () => { button('Forget').click() })
    await flush()
    await act(async () => { button('Forget').click() })
    await flush()
    expect(serverForget.mock.calls).toStrictEqual([['rec-nas', undefined], ['rec-nas', { evenIfUnreachable: true }]])
    expect(onForgotten).toHaveBeenCalledOnce()
  })
})
