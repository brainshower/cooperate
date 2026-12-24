import { test as base, expect } from '@playwright/test'
import { launchBoardFixture, type BoardFixture } from './board'

export const test = base.extend<{ boardFixture: BoardFixture }>({
  // A failure screenshot and trace come from closeApp (electron-app.ts).
  // Playwright fixtures require an object pattern even without dependencies.
  // eslint-disable-next-line no-empty-pattern
  boardFixture: async ({}, runFixture) => {
    const fixture = await launchBoardFixture()
    try { await runFixture(fixture) } finally { await fixture.close() }
  },
})
export { expect }

/** One item of a native popup menu as Electron built it. */
export type NativeMenuEntry = { label: string; enabled: boolean; accelerator: string | null; submenu: NativeMenuEntry[] }

/** Capture the next native popup menu (labels, enabled state, accelerators,
 * submenus) at its popup boundary and close it without choosing an item. */
export async function readNativeMenu(f: Pick<BoardFixture, 'app'>, open: () => Promise<void>): Promise<NativeMenuEntry[]> {
  await f.app.evaluate(({ Menu }) => {
    const g = globalThis as { __cateMenuRead?: unknown }
    const original = Menu.prototype.popup
    g.__cateMenuRead = undefined
    Menu.prototype.popup = function(options) {
      Menu.prototype.popup = original
      const read = (menu: Electron.Menu): unknown[] => menu.items.filter((i) => i.type !== 'separator').map((i) => ({
        label: i.label,
        enabled: i.enabled,
        accelerator: i.accelerator ?? null,
        submenu: i.submenu ? read(i.submenu) : [],
      }))
      g.__cateMenuRead = read(this)
      options?.callback?.()
    }
  })
  await open()
  let entries: NativeMenuEntry[] | undefined
  await expect.poll(async () => {
    entries = await f.app.evaluate(() => (globalThis as { __cateMenuRead?: NativeMenuEntry[] }).__cateMenuRead)
    return entries !== undefined
  }).toBe(true)
  return entries!
}

/** Select a real Electron menu item at its native popup boundary. */
export async function chooseNativeMenu(f: Pick<BoardFixture, 'app'>, label: string): Promise<void> {
  await f.app.evaluate(({ Menu }, wanted) => {
    const original = Menu.prototype.popup
    Menu.prototype.popup = function(options) {
      Menu.prototype.popup = original
      const find = (menu: Electron.Menu): Electron.MenuItem | undefined => {
        for (const candidate of menu.items) {
          if (candidate.label === wanted) return candidate
          const child = candidate.submenu && find(candidate.submenu)
          if (child) return child
        }
      }
      const item = find(this)
      if (!item) throw new Error(`Native menu has no ${wanted}`)
      item.click(item, undefined, { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, triggeredByAccelerator: false })
      options?.callback?.()
    }
  }, label)
}
