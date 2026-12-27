// =============================================================================
// Native context menu IPC — renderer sends a serializable template, main
// process pops up a native Electron Menu and resolves with the clicked item id.
// =============================================================================

import { nativeImage, Menu, ipcMain, type MenuItemConstructorOptions } from 'electron'
import { MENU_SHOW_CONTEXT, MENU_GET_BAR_ITEMS, MENU_KEEP_RUNNING_SETUP_WANTED, MENU_POPUP_BAR_ITEM } from '../../shared/ipc-channels'
import { getMenuBarLabels, popupMenuBarItem, takeKeepRunningSetup } from '../menu'
import { windowForPopup, windowFromEvent } from '../windowRegistry'

import type { NativeContextMenuItem } from '../../shared/electron-api'

// sRGB samples of the Sticky Board papers and their 70% OKLab rim.
// Accept a palette key only. Electron expects a little-endian BGRA bitmap.
const swatches = {
  yellow: [0xffed6c, 0xa19340], gold: [0xffca50, 0xa27c2e],
  orange: [0xffb56f, 0xa46f42], red: [0xff9795, 0xa15c5a],
  pink: [0xffb0d8, 0xa26c85], purple: [0xcbb2f8, 0x7d6d9a],
  blue: [0x92d8ff, 0x59859f], teal: [0x8ae8e1, 0x538f8b],
  green: [0xa8f298, 0x66965c], gray: [0xd7dbe2, 0x85878b],
}
function swatch(key: keyof typeof swatches) {
  const pixels = Buffer.alloc(13 * 13 * 4)
  const [paper, edge] = swatches[key]
  for (let y = 0; y < 13; y++) {
    for (let x = 0; x < 13; x++) {
      const d = Math.hypot(x - 6, y - 6)
      if (d <= 6.5) pixels.writeUInt32LE(0xff000000 + (d > 4.5 ? edge : paper), (y * 13 + x) * 4)
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: 13, height: 13 })
}

function buildTemplate(
  items: NativeContextMenuItem[],
  onClick: (id: string) => void,
): MenuItemConstructorOptions[] {
  return items.map((item) => {
    if (item.type === 'separator') return { type: 'separator' }
    const opt: MenuItemConstructorOptions = {
      // Electron treats a single ampersand as a mnemonic marker. Renderer labels are literal.
      label: (item.label ?? '').replaceAll('&', '&&'),
      enabled: item.enabled !== false,
    }
    if (item.type === 'checkbox' || item.type === 'radio') {
      opt.type = item.type
      opt.checked = item.checked === true
    }
    if (item.sectionColor && Object.hasOwn(swatches,item.sectionColor)) opt.icon=swatch(item.sectionColor)
    if (item.accelerator) {
      const preview = process.env.CATE_FAKE_PLATFORM
      opt.accelerator = preview === 'win32' || preview === 'linux'
        ? item.accelerator.replace('CmdOrCtrl+', 'Ctrl+')
        : preview === 'darwin'
          ? item.accelerator.replace('CmdOrCtrl+', 'Cmd+')
          : item.accelerator
    }
    if (item.submenu && item.submenu.length > 0) {
      opt.submenu = buildTemplate(item.submenu, onClick)
    } else if (item.id) {
      const id = item.id
      opt.click = () => onClick(id)
    }
    return opt
  })
}

export function registerHandlers(): void {
  ipcMain.handle(
    MENU_SHOW_CONTEXT,
    (event, items: NativeContextMenuItem[], target?: 'navigator') => {
      return new Promise<string | null>((resolve) => {
        const win = windowFromEvent(event)
        if (!win) {
          resolve(null)
          return
        }
        let chosen: string | null = null
        const menu = Menu.buildFromTemplate(
          buildTemplate(items, (id) => {
            chosen = id
          }),
        )
        menu.popup({
          window: windowForPopup(win, target === 'navigator'),
          callback: () => resolve(chosen),
        })
      })
    },
  )

  // Custom menu bar (frameless Windows/Linux title bar). The renderer draws the
  // top-level labels; clicking one pops the live application menu's matching
  // native submenu — so menu.ts stays the single source of truth.
  ipcMain.handle(MENU_GET_BAR_ITEMS, () => getMenuBarLabels())

  ipcMain.handle(MENU_KEEP_RUNNING_SETUP_WANTED, (event) => {
    const win = windowFromEvent(event)
    return !!win && takeKeepRunningSetup(win.id)
  })

  ipcMain.handle(
    MENU_POPUP_BAR_ITEM,
    (event, payload: { index: number; x: number; y: number }) => {
      const win = windowFromEvent(event)
      if (!win) return
      popupMenuBarItem(payload.index, win, Math.round(payload.x), Math.round(payload.y))
    },
  )
}
