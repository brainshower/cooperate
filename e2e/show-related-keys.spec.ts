// Agent activity — reaching the mode: the chord, the palette, the menu, the guest forwarding and the toolbar button — Phase 14 (REQ-001–REQ-003)
// Test Plan: window-relations §4
// A-E-22 and A-E-23 keep the Window Relations Update's item 6 (the mode indicator) case IDs, which no Test Plan defines.
import { test, expect } from '@playwright/test'
import { launchSwitcherFixture, focusGuest, type SwitcherFixture } from './fixtures/switcher-app'
import { focusHiddenWindow } from './fixtures/electron-app'
import { pressInGuest, type Chord } from './fixtures/context'
import { relations, openView, relationChord } from './fixtures/show-related'
const mac = process.platform === 'darwin'
const relationModifiers: Chord['modifiers'] = mac ? ['meta', 'control'] : ['control', 'alt']
const relationLabel = mac ? '⌃⌘R' : 'Ctrl+Alt+R'
const relationAccelerator = mac ? 'Cmd+Ctrl+R' : 'Ctrl+Alt+R'
const secondaryModifier = mac ? 'Meta' : 'Alt'
let f: SwitcherFixture

test.afterEach(async () => { if (f) await f.close() })

const inputSelector = (terminal: boolean) => terminal ? '.xterm-helper-textarea' : '.monaco-editor textarea'

async function seed() {
  f = await launchSwitcherFixture()
  const editor = await f.editor({ x: 80, y: 80 })
  await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), editor.panelId)
  return editor
}

test('T-E-001 / A-E-17 the palette entry reads Show Agent Activity and toggles the mode, in five themes', { annotation: { type: 'requirement', description: 'REQ-001: The activity palette command shall display its key and toggle the mode in every theme.' } }, async () => {
  await seed()
  for (const theme of ['dark-warm', 'clay-light', 'dark-cold', 'light-subtle', 'one-light']) {
    await test.step(`in the ${theme} theme`, async () => {
      await f.page.evaluate(theme => window.__cateE2E!.setTheme(theme), theme)
      await f.page.keyboard.press('ControlOrMeta+k')
      // The palette selects its input on opening.
      await f.page.keyboard.type('activity')
      const row = f.page.locator('[data-palette-command="showRelated"]')
      await expect(row.locator('span.flex-1')).toHaveText('Show Agent Activity')
      await expect(row.getByTestId('palette-key')).toHaveText(relationLabel)
      await expect(row.locator('svg')).toHaveAttribute('width', '16')
      await row.click()
      await expect.poll(() => relations(f.page)).not.toBeNull()
      // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe the full negative window for duplicate dispatch or an unintended late pulse; absence has no completion event.
      await f.page.waitForTimeout(300)
      expect(await relations(f.page)).not.toBeNull()
      await f.page.keyboard.press('ControlOrMeta+k')
      await f.page.keyboard.type('activity')
      await f.page.locator('[data-palette-command="showRelated"]').click()
      await expect.poll(() => relations(f.page)).toBeNull()
    })
  }
})

test('T-E-002 / A-E-18 the View menu item reads Show Agent Activity, accepts the activity accelerator and toggles once', { annotation: { type: 'requirement', description: 'REQ-001: The View menu accelerator shall toggle activity once.' } }, async () => {
  await seed()
  await focusHiddenWindow(f.app, f.page)
  await expect.poll(() => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused())).toBe(true)
  const pick = () => f.app.evaluate(({ Menu, BrowserWindow }) => {
    const item = Menu.getApplicationMenu()!.items.find(item => item.label === 'View')!.submenu!.items.find(item => item.label === 'Show Agent Activity')!
    const info = { visible: item.visible, accelerator: item.accelerator, label: item.label }
    item.click(undefined, BrowserWindow.getAllWindows().find(win => !win.isDestroyed()), undefined)
    return info
  })
  expect(await pick()).toEqual({ visible: true, accelerator: relationAccelerator, label: 'Show Agent Activity' })
  await expect.poll(() => relations(f.page)).not.toBeNull()
  await pick()
  await expect.poll(() => relations(f.page)).toBeNull()
})

test('T-E-003 chord works from canvas, terminal and editor without leaking text', { annotation: { type: 'requirement', description: 'REQ-001: The activity shortcut shall work from canvas, terminal and editor without typing text.' } }, async () => {
  const editor = await seed()
  await f.page.keyboard.press('ControlOrMeta+Escape')
  await openView(f.page)
  await expect.poll(() => relations(f.page)).not.toBeNull()
  await openView(f.page)
  await expect.poll(() => relations(f.page)).toBeNull()
  const terminal = await f.terminal({ x: 650, y: 80 })
  for (const [name, item] of [['terminal', terminal], ['editor', editor]] as const) {
    await test.step(`the chord works from the focused ${name} without leaking text`, async () => {
      await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), item.panelId)
      const selector = inputSelector(item === terminal)
      await f.page.locator(`[data-node-id="${item.nodeId}"] ${selector}`).first().focus()
      const text = () => f.page.evaluate(({ id, terminal }) => terminal ? window.__cateE2E!.terminalText(id) : window.__cateE2E!.editorText(id), { id: item === terminal ? item.nodeId : item.panelId, terminal: item === terminal })
      await f.page.keyboard.type('relation-probe')
      await expect.poll(async () => (await text())?.replace(/\s+/g, '')).toContain('relation-probe')
      const before = await text()
      await openView(f.page)
      await expect.poll(() => relations(f.page)).not.toBeNull()
      const secondary = secondaryModifier
      await f.page.keyboard.down(secondary); await f.page.keyboard.down('Control')
      await f.page.keyboard.down('r'); await f.page.keyboard.down('r')
      await f.page.keyboard.up('r'); await f.page.keyboard.up('Control'); await f.page.keyboard.up(secondary)
      await expect.poll(() => relations(f.page)).toBeNull()
      expect(await text()).toBe(before)
    })
  }
})

test('T-E-004 guest chord is consumed', { annotation: { type: 'requirement', description: 'REQ-001: The guest shall consume the activity key.' } }, async () => {
  await seed()
  const url = f.pageUrl('Relations guest')
  const browser = await f.browser(url, { x: 600, y: 80 })
  await focusGuest(f, url, browser.panelId)
  expect(await pressInGuest(f.app, url, { key: 'r', modifiers: relationModifiers })).toBe(true)
  await expect.poll(() => relations(f.page)).not.toBeNull()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe the full negative window for duplicate dispatch or an unintended late pulse; absence has no completion event.
  await f.page.waitForTimeout(300)
  expect(await relations(f.page)).not.toBeNull()
  const received = await f.app.evaluate(async ({ webContents }, url) => webContents.getAllWebContents().find(c => c.getURL() === url)!.executeJavaScript('window.__keys'), url)
  expect(received).toEqual([])
  await pressInGuest(f.app, url, { key: 'r', modifiers: relationModifiers })
  await expect.poll(() => relations(f.page)).toBeNull()
})

test('T-E-005 host and guest do not double-dispatch', { annotation: { type: 'requirement', description: 'REQ-001: The activity key shall toggle once per press from host and guest.' } }, async () => {
  await seed()
  const url = f.pageUrl('Relations single dispatch')
  const browser = await f.browser(url, { x: 600, y: 80 })
  await focusGuest(f, url, browser.panelId)
  await pressInGuest(f.app, url, { key: 'r', modifiers: relationModifiers })
  await expect.poll(() => relations(f.page)).not.toBeNull()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe the full negative window for duplicate dispatch or an unintended late pulse; absence has no completion event.
  await f.page.waitForTimeout(300)
  expect(await relations(f.page)).not.toBeNull()
  await pressInGuest(f.app, url, { key: 'r', modifiers: relationModifiers })
  await expect.poll(() => relations(f.page)).toBeNull()
  await f.page.keyboard.press('ControlOrMeta+Escape')
  await f.page.keyboard.press(relationChord)
  await expect.poll(() => relations(f.page)).not.toBeNull()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe the full negative window for duplicate dispatch or an unintended late pulse; absence has no completion event.
  await f.page.waitForTimeout(300)
  expect(await relations(f.page)).not.toBeNull()
})

const toggleButton = () => f.page.locator('[data-toolbar-card] [data-activity-toggle]')
const activityNotice = () => f.page.locator('[data-activity-notice]')

// eslint-disable-next-line e2e/case-id -- Preserve the immutable acceptance ID from Window Relations Update.md during portability triage.
test('A-E-22 the toolbar button is unpressed, the chord presses it, and a click turns the mode off and on again with no message', async () => {
  await seed()
  await expect(toggleButton()).toHaveAttribute('aria-pressed', 'false')
  await f.page.keyboard.press(relationChord)
  await expect(toggleButton()).toHaveAttribute('aria-pressed', 'true')
  await expect(activityNotice()).toHaveCount(0, { timeout: 2500 })
  await toggleButton().click()
  await expect.poll(() => relations(f.page)).toBeNull()
  await expect(toggleButton()).toHaveAttribute('aria-pressed', 'false')
  await toggleButton().click()
  await expect.poll(() => relations(f.page)).not.toBeNull()
  await expect(toggleButton()).toHaveAttribute('aria-pressed', 'true')
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that direct toolbar toggles never schedule a shortcut notice; absence has no completion event.
  await f.page.waitForTimeout(400)
  await expect(activityNotice()).toHaveCount(0)
})

// eslint-disable-next-line e2e/case-id -- Preserve the immutable acceptance ID from Window Relations Update.md during portability triage.
test('A-E-23 the chord shows the message centred above the toolbar, gone within 2 s; the pressed icon takes the theme accent in a light and a dark theme', async () => {
  await seed()
  for (const theme of ['clay-light', 'dark-warm']) {
    await test.step(`in the ${theme} theme`, async () => {
      await f.page.evaluate(theme => window.__cateE2E!.setTheme(theme), theme)
      const shown = await f.page.evaluate(() => performance.now())
      await f.page.keyboard.press(relationChord)
      await expect(activityNotice()).toHaveText('Agent activity on')
      const note = (await activityNotice().boundingBox())!, bar = (await f.page.locator('[data-toolbar-card]').boundingBox())!
      expect(Math.abs(note.x + note.width / 2 - (bar.x + bar.width / 2))).toBeLessThan(2)
      expect(note.y + note.height).toBeLessThan(bar.y)
      const colors = await toggleButton().evaluate(el => {
        const probe = document.createElement('span'); document.body.append(probe)
        probe.style.color = 'var(--focus-blue)'; const accent = getComputedStyle(probe).color; probe.remove()
        return { icon: getComputedStyle(el).color, accent }
      })
      expect(colors.icon).toBe(colors.accent)
      await expect(activityNotice()).toHaveCount(0, { timeout: 2500 })
      expect(await f.page.evaluate(() => performance.now()) - shown).toBeLessThan(2500)
      await f.page.keyboard.press(relationChord)
      await expect(activityNotice()).toHaveText('Agent activity off')
      await expect(toggleButton()).toHaveAttribute('aria-pressed', 'false')
      await expect(activityNotice()).toHaveCount(0, { timeout: 2500 })
    })
  }
})
