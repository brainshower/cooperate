// Native context menus can't be clicked from Playwright. This answers them in
// main instead: each menu the app shows is recorded, and the next queued item
// id is "clicked" (none queued: the menu is dismissed).
import type { ElectronApplication } from 'playwright'

export interface ShownMenuItem { id?: string; label?: string; enabled?: boolean; type?: string; submenu?: ShownMenuItem[] }

export async function answerNativeMenus(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const state = globalThis as unknown as { __menuAnswers: string[]; __menusShown: unknown[] }
    state.__menuAnswers = []
    state.__menusShown = []
    ipcMain.removeHandler('menu:showContext')
    ipcMain.handle('menu:showContext', (_event, items: unknown) => {
      state.__menusShown.push(items)
      return state.__menuAnswers.shift() ?? null
    })
  })
}

/** Queue the item the next menu should pick. */
export async function pickNextMenuItem(app: ElectronApplication, id: string): Promise<void> {
  await app.evaluate((_electron, itemId) => {
    (globalThis as unknown as { __menuAnswers: string[] }).__menuAnswers.push(itemId)
  }, id)
}

export async function menusShown(app: ElectronApplication): Promise<ShownMenuItem[][]> {
  return app.evaluate(() => (globalThis as unknown as { __menusShown: ShownMenuItem[][] }).__menusShown)
}

export const menuIds = (items: ShownMenuItem[]): string[] => items.filter(item => item.type !== 'separator').map(item => item.id ?? item.label ?? '')

// answerNativeMenus records the renderer's labels before Electron escapes ampersands.
export function canvasAppsMenu(items: ShownMenuItem[]): ShownMenuItem[] {
  return items.find(item => item.label === 'Apps & Extensions')?.submenu ?? []
}
