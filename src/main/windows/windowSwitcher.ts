import { app, BrowserWindow, ipcMain, type WebContents } from 'electron'
import { t } from '../../shared/i18n'
import { isDefaultWorkspaceName } from '../../shared/defaultTitles'
import type { WorkspaceInfo } from '../../shared/types'
import { MENU_TERMINAL_FOCUS, WORKSPACE_SELECT, WINDOW_SWITCHER_CHOICE, WINDOW_SWITCHER_OPEN, WINDOW_SWITCHER_RECORDING, WINDOW_SWITCHER_VIEW } from '../../shared/ipc-channels'
import { shortcutMatches, terminalControlKey } from '../../shared/shortcutPlatform'
import { detectShortcutPlatform, normaliseShortcutKey, resolveShortcuts } from '../../shared/types'
import type { WindowSwitcherRow, WindowSwitcherView, WindowWorkspaceLabel } from '../../shared/windowSwitcher'
import { getSetting } from '../settingsFile'
import { traceWorkspaceWindow, workspaceWindowTraceEnabled } from '../workspaceWindowTrace'
import {
  focusWindow, getActiveMainWindow, getFocusedWindow, getWindow, getWindowType, listWindows,
  onMainWindowFocused, onWindowClosed, onWindowRegistered, sendToWindow, windowForRenderer, windowFromEvent,
} from '../windowRegistry'
import { IS_E2E } from './reveal'

const SHOW_DELAY_MS = 150
const labels = new Map<number, WindowWorkspaceLabel>()
const mainFocusOrder = new Map<number, number>()
const recording = new Set<number>()
const terminalFocus = new WeakSet<WebContents>()
const ignoredMenuShortcuts = new WeakSet<WebContents>()
let focusSequence = 0
let sessionSequence = 0

interface Target extends WindowWorkspaceLabel {
  windowId: number
}

let members: (windowId: number) => WorkspaceInfo[] = () => []
const recent = new Map<string, number>()

interface Session {
  id: number
  sourceId: number
  hostId: number
  targets: Map<number, Target>
  currentId: number
  highlightedId: number
  explicit: boolean
  showHints: boolean
  shown: boolean
  held: { meta: boolean; control: boolean; alt: boolean } | null
  timer?: ReturnType<typeof setTimeout>
}

let session: Session | undefined

export function windowSwitcherRows(
  ids: readonly number[],
  workspaceLabels: ReadonlyMap<number, WindowWorkspaceLabel>,
  untitled: string,
): WindowSwitcherRow[] {
  const named = ids.map(id => {
    const label = workspaceLabels.get(id)
    const folder = label?.folder
    const name = label?.name || folder?.split(/[\\/]/).filter(Boolean).at(-1) || untitled
    return { id, name, folder }
  })
  return named.map(({ id, name, folder }) => {
    const sameName = named.filter(row => row.name === name)
    if (sameName.length === 1) return { id, name }
    const number = !folder || sameName.some(row => row.id !== id && row.folder === folder) ? id : undefined
    return { id, name, folder, number }
  })
}

export function setWindowSwitcherLabel(windowId: number, workspace: unknown): void {
  if (getWindowType(windowId) !== 'main') return
  const label = workspace as WindowWorkspaceLabel | undefined
  const next: WindowWorkspaceLabel = {
    tab: typeof label?.tab === 'string' ? label.tab : undefined,
    workspaceId: typeof label?.workspaceId === 'string' ? label.workspaceId : undefined,
    name: typeof label?.name === 'string' ? label.name.trim() : undefined,
    folder: typeof label?.folder === 'string' ? label.folder.trim() || undefined : undefined,
  }
  if (next.workspaceId && next.workspaceId !== labels.get(windowId)?.workspaceId) recent.set(next.workspaceId, ++focusSequence)
  labels.set(windowId, next)
  traceSwitcherLabel('label', windowId, next)
  if (session) {
    for (const target of session.targets.values()) {
      if (target.windowId === windowId && target.workspaceId === next.workspaceId) Object.assign(target, next)
    }
    publish(session)
  }
}

function traceSwitcherLabel(event: 'label' | 'switcher-row', windowId: number, label?: WindowWorkspaceLabel): void {
  traceWorkspaceWindow(event, {
    windowId, workspaceId: label?.workspaceId, hasName: !!label?.name, hasFolder: !!label?.folder,
  })
}

function publish(current: Session): void {
  if (!current.shown) return
  const view: WindowSwitcherView = {
    sessionId: current.id,
    rows: windowSwitcherRows([...current.targets.keys()], current.targets, t('common:windowSwitcher.untitled')).map(row => {
      const target = current.targets.get(row.id)!
      return {
        ...row, windowId: target.windowId, workspaceId: target.workspaceId,
        ...(row.number === undefined ? {} : { number: target.windowId }),
      }
    }),
    currentId: current.currentId,
    highlightedId: current.highlightedId,
    showHints: current.showHints,
  }
  sendToWindow(current.hostId, WINDOW_SWITCHER_VIEW, view)
}

function dismiss(): void {
  const current = session
  if (!current) return
  session = undefined
  clearTimeout(current.timer)
  if (current.shown) sendToWindow(current.hostId, WINDOW_SWITCHER_VIEW, null)
}

function activate(win: BrowserWindow): void {
  if (IS_E2E && process.env.CATE_PERF_VISIBLE !== '1') return
  // A background window can be hidden as well as minimized.
  if (!win.isVisible() && !win.isMinimized()) win.show()
  focusWindow(win)
}

function choose(current: Session, id: number): void {
  const target = current.targets.get(id)
  if (!target) return
  dismiss()
  const win = getWindow(target.windowId)
  if (!win || getWindowType(win.id) !== 'main') return
  if (target.workspaceId) {
    if (!members(win.id).some(ws => ws.id === target.workspaceId)) return
    if (labels.get(win.id)?.workspaceId !== target.workspaceId) sendToWindow(win.id, WORKSPACE_SELECT, target.workspaceId)
  }
  if (current.targets.size > 1 && !win.isFocused()) activate(win)
}

function show(current: Session): void {
  if (session !== current) return
  const host = getWindow(current.hostId)
  if (!host) { dismiss(); return }
  if (current.sourceId !== current.hostId) activate(host)
  current.shown = true
  if (workspaceWindowTraceEnabled()) {
    for (const target of current.targets.values()) traceSwitcherLabel('switcher-row', target.windowId, target)
  }
  publish(current)
}

function start(source: BrowserWindow, held: Session['held']): void {
  const type = getWindowType(source.id)
  const host = type === 'main' ? source
    : type === 'navigator' ? windowForRenderer(source)
      : type === 'dock' ? getActiveMainWindow() : undefined
  if (!host || getWindowType(host.id) !== 'main') return
  const alternatives = listWindows().filter(win => win.id !== host.id && getWindowType(win.id) === 'main')
    .sort((a, b) => (mainFocusOrder.get(b.id) ?? 0) - (mainFocusOrder.get(a.id) ?? 0) || b.id - a.id)
  dismiss()
  // Freeze the order until dismissal so key repeats and clicks agree.
  const targets = new Map<number, Target>()
  let currentId = 1
  let highlightedId = 1
  let latest = -1
  for (const win of [host, ...alternatives]) {
    const label = labels.get(win.id)
    const workspaces = members(win.id)
    if (label && !label.workspaceId && !label.name && !label.folder && !workspaces.length) continue
    const selected = workspaces.find(ws => ws.id === label?.workspaceId) ?? workspaces[0]
    const entries: WindowWorkspaceLabel[] = workspaces.length ? workspaces.map(ws => ({
      workspaceId: ws.id,
      name: label?.tab && label.workspaceId === ws.id && [...labels.values()].some(other => other !== label && other.workspaceId === ws.id)
        ? `${ws.name} · ${label.tab}`
        : isDefaultWorkspaceName(ws) ? undefined : ws.name,
      folder: ws.rootPath ?? undefined,
    })) : [label ?? {}]
    for (const entry of entries) {
      const id = targets.size + 1
      targets.set(id, { ...entry, windowId: win.id })
      const showing = entry.workspaceId === (selected?.id ?? label?.workspaceId)
      if (win.id === host.id && showing) {
        currentId = id
        continue
      }
      const used = Math.max(showing ? mainFocusOrder.get(win.id) ?? 0 : 0, entry.workspaceId ? recent.get(entry.workspaceId) ?? 0 : 0)
      if (used > latest) {
        latest = used
        highlightedId = id
      }
    }
  }
  const open = new Set([...targets.values()].map(target => target.workspaceId))
  for (const id of recent.keys()) if (!open.has(id)) recent.delete(id)
  const current: Session = {
    id: ++sessionSequence,
    sourceId: source.id,
    hostId: host.id,
    targets, currentId, highlightedId,
    explicit: !held,
    showHints: false,
    shown: false,
    held,
  }
  session = current
  if (held) current.timer = setTimeout(() => show(current), SHOW_DELAY_MS)
  else show(current)
}

export function openWindowSwitcherFromMenu(): void {
  if (session?.held) return
  const source = getFocusedWindow() ?? getActiveMainWindow()
  if (source) start(source, null)
}

function matchesBinding(input: Electron.Input): boolean {
  if (!input.meta && !input.control && !input.alt) return false
  const platform = detectShortcutPlatform()
  const binding = resolveShortcuts(getSetting('customShortcuts'), platform).switchWorkspaceWindow
  const key = binding.key === '`' && input.code === 'Backquote' && !input.shift && !input.alt
    ? '`' : normaliseShortcutKey(input.key, input.code, { shiftKey: input.shift, altKey: input.alt })
  return shortcutMatches(platform === 'darwin' ? binding : { ...binding, command: false, control: binding.command || binding.control }, {
    key,
    command: !!input.meta, control: !!input.control, option: !!input.alt, shift: !!input.shift,
  })
}

export function handleWindowSwitcherInput(
  event: Electron.Event, input: Electron.Input, host: WebContents | undefined, contents = host,
): boolean {
  if (contents && ignoredMenuShortcuts.delete(contents)) contents.setIgnoreMenuShortcuts(false)
  if (!host || !contents || (input.type !== 'keyDown' && input.type !== 'keyUp') || input.isComposing) return false
  if (terminalFocus.has(contents) && input.type === 'keyDown' && !input.alt) {
    const platform = detectShortcutPlatform()
    const shellKey = platform === 'linux' && input.control && !input.meta && terminalControlKey(input.key, input.code, input.shift)
    const lineKey = platform === 'darwin' && input.meta && !input.control && !input.shift &&
      (input.code === 'ArrowLeft' || input.code === 'ArrowRight')
    if (shellKey || lineKey) {
      contents.setIgnoreMenuShortcuts(true)
      ignoredMenuShortcuts.add(contents)
      return false
    }
  }
  const binding = input.type === 'keyDown' && matchesBinding(input)
  const current = session
  if (!current && !binding) return false
  const source = BrowserWindow.fromWebContents(host)
  if (!source || recording.has(source.id)) return false
  const type = getWindowType(source.id)
  if (type !== 'main' && type !== 'navigator' && type !== 'dock') return false
  const owned = current && (current.sourceId === source.id || current.hostId === source.id) ? current : undefined
  if (input.type === 'keyUp') {
    const held = owned?.held
    if (!owned || !held || (held.meta && input.meta) || (held.control && input.control) || (held.alt && input.alt)) return false
    owned.held = null
    if (!owned.explicit) choose(owned, owned.highlightedId)
    return true
  }
  const up = input.key === 'ArrowUp' || input.key === 'Up'
  const down = input.key === 'ArrowDown' || input.key === 'Down'
  if (!binding && !(owned && (up || down || input.key === 'Enter' || input.key === 'Escape' || input.key === 'Tab'))) return false
  if (binding) {
    // A guest has no renderer shortcut handler to consume the chord.
    if (contents !== host) event.preventDefault()
    // Consuming the host keydown here drops the following native modifier keyups.
    // Main owns activation and the app renderer consumes the chord at the DOM.
    contents.setIgnoreMenuShortcuts(true)
    ignoredMenuShortcuts.add(contents)
  } else {
    event.preventDefault()
  }
  if (!owned) {
    if (!input.isAutoRepeat) start(source, { meta: input.meta, control: input.control, alt: input.alt })
    return true
  }
  if (input.key === 'Escape' && !binding) dismiss()
  else if (input.key === 'Enter' && !binding) choose(owned, owned.highlightedId)
  else if (binding ? !input.isAutoRepeat : up || down) {
    const ids = [...owned.targets.keys()]
    const index = ids.indexOf(owned.highlightedId)
    const direction = up && !binding ? -1 : 1
    owned.highlightedId = ids[(index + direction + ids.length) % ids.length]
    if (!binding) {
      owned.explicit = true
      owned.showHints = true
    }
    publish(owned)
  }
  return true
}

export function installWindowSwitcher(inWindow: (windowId: number) => WorkspaceInfo[] = () => []): void {
  members = inWindow
  onMainWindowFocused(id => mainFocusOrder.set(id, ++focusSequence))
  onWindowRegistered((win, type) => {
    if (type !== 'main' && type !== 'dock' && type !== 'navigator') return
    win.webContents.on('before-input-event', (event, input) => handleWindowSwitcherInput(event, input, win.webContents))
    win.webContents.on('did-start-loading', () => {
      terminalFocus.delete(win.webContents)
      recording.delete(win.id)
      if (session?.hostId === win.id) dismiss()
    })
  })
  onWindowClosed(id => {
    labels.delete(id)
    mainFocusOrder.delete(id)
    recording.delete(id)
    const current = session
    if (!current) return
    if (id === current.sourceId || id === current.hostId || id === current.targets.get(current.highlightedId)?.windowId) dismiss()
    else {
      for (const [key, target] of current.targets) if (target.windowId === id) current.targets.delete(key)
      if (current.targets.size < 2) dismiss()
      else publish(current)
    }
  })
  app.on('browser-window-focus', (_event, win) => {
    if (session && win.id !== session.hostId && win.id !== session.sourceId) dismiss()
  })
  app.on('browser-window-blur', () => {
    const current = session
    if (current) setImmediate(() => {
      if (session === current && !getFocusedWindow()) dismiss()
    })
  })
  ipcMain.on(WINDOW_SWITCHER_OPEN, (event) => {
    const win = windowFromEvent(event)
    if (win && event.senderFrame === event.sender.mainFrame) start(win, null)
  })
  ipcMain.on(MENU_TERMINAL_FOCUS, (event, active: unknown) => {
    if (!windowFromEvent(event) || event.senderFrame !== event.sender.mainFrame) return
    if (active === true) terminalFocus.add(event.sender)
    else terminalFocus.delete(event.sender)
  })
  ipcMain.on(WINDOW_SWITCHER_RECORDING, (event, active: unknown) => {
    const win = windowFromEvent(event)
    if (!win || event.senderFrame !== event.sender.mainFrame) return
    if (active === true) recording.add(win.id)
    else if (active === false) recording.delete(win.id)
  })
  ipcMain.on(WINDOW_SWITCHER_CHOICE, (event, sessionId: unknown, targetId: unknown) => {
    const current = session
    if (!current?.shown || current.id !== sessionId || windowFromEvent(event)?.id !== current.hostId
      || event.senderFrame !== event.sender.mainFrame) return
    if (targetId === null) dismiss()
    else if (typeof targetId === 'number') choose(current, targetId)
  })
}
