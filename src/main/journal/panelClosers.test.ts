// panel.close records who closed the panel (harness review 2026-12-16, cluster 5: "panels left
// open" flags could not tell the person's, an agent's or CoOperate's closes apart). Driven through
// the real window-panel union, so the removal listeners that run before the journal looks
// (and empty the other close stores) are in the way as they are in the app.
import { afterEach, expect, vi, test } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {}, ipcMain: { on: vi.fn() } }))
vi.mock('../perf/perfMonitor', () => ({ PERF_ENABLED: false, countIpc: vi.fn() }))
vi.mock('../panelWriteHistory', () => ({ recordHumanPanelWrite: () => null }))

import { registerWindow } from '../windowRegistry'
import { getWindowPanels, removeWindowPanel, setWindowPanels, subscribeWindowPanelRemoved, subscribeWindowPanels } from '../windowPanels'
import { recordOwnedHumanPanelWrite } from '../ipc/panelWriteHistory'
import type { WindowPanelReport } from '../../shared/types'
import type { JournalInput } from './envelope'
import { PanelJournal } from './panelEvents'
import { noteCallerClose, notePanelCloser, takePanelCloser } from './panelClosers'

const closers: Array<() => void> = []
const openWorkspaces = new Set<string>()

function captured(windowId: number, panels: WindowPanelReport[]) {
  const handlers: Record<string, () => void> = {}
  registerWindow({
    id: windowId, isDestroyed: () => false, isMinimized: () => false, focus: vi.fn(), restore: vi.fn(),
    isAlwaysOnTop: () => false, setAlwaysOnTop: vi.fn(), getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    on: (event: string, cb: () => void) => { handlers[event] = cb }, webContents: { send: vi.fn() },
  } as never, 'main', 'synthetic-ws')
  closers.push(() => handlers.closed?.())
  const events: JournalInput[] = []
  const journal = new PanelJournal(() => undefined, panel => takePanelCloser(panel.panelId, openWorkspaces.has(panel.workspaceId)))
  // Another feature's removal listener, subscribed first as in the app, emptying its own close store.
  const unsubscribeRemoved = subscribeWindowPanelRemoved(() => undefined)
  const unsubscribe = subscribeWindowPanels(() => journal.update(getWindowPanels(), event => { events.push(event) }))
  closers.push(unsubscribe, unsubscribeRemoved)
  setWindowPanels(windowId, panels)
  return { events, closes: () => events.filter(event => event.kind === 'panel.close').map(event => ({ panel: event.panel, actor: event.actor, closedBy: event.data?.closedBy })) }
}

const panel = (panelId: string): WindowPanelReport => ({ panelId, type: 'terminal', title: 'Synthetic', workspaceId: 'synthetic-ws' })

afterEach(() => {
  for (const close of closers.splice(0).reverse()) close()
  openWorkspaces.clear()
})

test('panel.close by person: a close the person made in a window is recorded as theirs', () => {
  openWorkspaces.add('synthetic-ws')
  const { closes } = captured(301, [panel('kept'), panel('closed')])
  recordOwnedHumanPanelWrite(301, 'synthetic-ws', 'closed', 'close')
  setWindowPanels(301, [panel('kept')])
  expect(closes()).toStrictEqual([{ panel: 'closed', actor: undefined, closedBy: 'person' }])
})

test('panel.close by agent: an agent\'s close carries its actor id', () => {
  openWorkspaces.add('synthetic-ws')
  const { closes } = captured(302, [panel('worker-terminal')])
  noteCallerClose('worker-terminal', { kind: 'agent', id: 'cate-agent:synthetic-ws:synthetic-session' })
  removeWindowPanel('worker-terminal')
  expect(closes()).toStrictEqual([{ panel: 'worker-terminal', actor: 'cate-agent:synthetic-ws:synthetic-session', closedBy: 'agent' }])
})

test('panel.close by app: panels that go with their window, or with a closed workspace, are CoOperate\'s closes', () => {
  openWorkspaces.add('synthetic-ws')
  const window = captured(303, [panel('in-window')])
  closers.shift()!()
  expect(window.closes()).toStrictEqual([{ panel: 'in-window', actor: undefined, closedBy: 'app' }])
  const workspace = captured(304, [panel('in-workspace')])
  openWorkspaces.delete('synthetic-ws')
  setWindowPanels(304, [])
  expect(workspace.closes()).toStrictEqual([{ panel: 'in-workspace', actor: undefined, closedBy: 'app' }])
})

test('panel.close by unknown: a close no path noted, an extension\'s close and a stale note are recorded as unknown', () => {
  openWorkspaces.add('synthetic-ws')
  const { closes } = captured(305, [panel('unnoted'), panel('by-extension'), panel('stale')])
  noteCallerClose('by-extension', undefined)
  notePanelCloser('stale', { by: 'person' }, Date.now() - 60_000)
  setWindowPanels(305, [])
  expect(closes()).toStrictEqual([
    { panel: 'unnoted', actor: undefined, closedBy: 'unknown' },
    { panel: 'by-extension', actor: undefined, closedBy: 'unknown' },
    { panel: 'stale', actor: undefined, closedBy: 'unknown' },
  ])
})
