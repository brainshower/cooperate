import { app, BrowserWindow, nativeTheme, screen } from 'electron'
import logo from '../../../resources/brand/logo-symbol-color.svg?raw'
import { t } from '../../shared/i18n'
import { aboutPage, aboutWindowSize, readBuildDetails } from '../aboutPanel'
import { getAllSettings } from '../settingsFile'
import { resolveActiveTheme } from '../themeBootCache'
import { revealWindow } from './reveal'

let aboutWindow: BrowserWindow | undefined
let aboutContent: { html: string } | undefined

export function refreshAboutWindowTheme(): void {
  const win = aboutWindow
  if (!win || win.isDestroyed()) return
  const icon = `data:image/svg+xml;base64,${Buffer.from(logo).toString('base64')}`
  const theme = resolveActiveTheme(getAllSettings())
  const page = aboutPage(app.getName(), app.getVersion(), readBuildDetails(), icon, theme)
  if (page === aboutContent?.html) return
  const content = { html: page }
  aboutContent = content
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`).catch(() => {
    if (!win.isDestroyed() && content === aboutContent) win.close()
  })
}

export function showAboutWindow(parent?: BrowserWindow): void {
  if (aboutWindow) {
    revealWindow(aboutWindow, { focus: true })
    return
  }

  const { workArea } = parent
    ? screen.getDisplayMatching(parent.getBounds())
    : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const { width, height } = aboutWindowSize(workArea)
  const win = new BrowserWindow({
    parent,
    width,
    height,
    x: workArea.x + Math.floor((workArea.width - width) / 2),
    y: workArea.y + Math.floor((workArea.height - height) / 2),
    title: t('main:aboutWindow.title', { appName: app.getName() }),
    show: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
  })
  aboutWindow = win
  if (process.platform !== 'darwin') win.removeMenu()
  nativeTheme.on('updated', refreshAboutWindowTheme)
  win.once('closed', () => {
    nativeTheme.off('updated', refreshAboutWindowTheme)
    aboutWindow = undefined
    aboutContent = undefined
  })
  win.once('ready-to-show', () => revealWindow(win, { focus: true }))
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      event.preventDefault()
      win.close()
    }
  })
  refreshAboutWindowTheme()
}
