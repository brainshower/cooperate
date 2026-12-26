// Keyboard shortcuts — changed defaults and saved overrides — Phase 27A (REQ-001, REQ-002, REQ-003, REQ-004, REQ-008, REQ-009)
// Test Plan: hotkey-review §4.1
// Each hidden copy opens two trusted temporary workspaces in one window.
import { guestEval, sendGuestKeys, type GuestKeyEvent } from './fixtures/context'
import { focusGuest, launchSwitcherFixture } from './fixtures/switcher-app'
import { settleCamera } from './fixtures/camera'
import { test as base, expect } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chooseNativeMenu } from './fixtures/board-test'
import { closeApp, seedTerminal } from './fixtures/electron-app'
import { chooserProfile, launchCopy, seedProfile } from './fixtures/workspace-chooser'

const test = base.extend<{ guest: Awaited<ReturnType<typeof launchSwitcherFixture>>; overrides: boolean; copy: Awaited<ReturnType<typeof launchCopy>> }>({
  // eslint-disable-next-line no-empty-pattern -- The guest fixture owns its isolated workspace.
  guest: async ({}, provide) => {
    const f = await launchSwitcherFixture()
    try {
      await provide(f)
    } finally {
      await f.close()
    }
  },
  overrides: [false, { option: true }],
  copy: async ({ overrides }, provide) => {
    const profile = chooserProfile()
    const roots = [profile.folder('Research'), profile.folder('Design')]
    seedProfile(profile.userDataDir, { trusted: roots })
    if (overrides) {
      const customShortcuts = {
        nextWorkspace: { key: 'j', command: true, shift: true, option: true, control: false },
        newTerminal: { key: 'n', command: true, shift: true, option: false, control: false },
      }
      await writeFile(path.join(profile.userDataDir, 'settings.json'), JSON.stringify({ customShortcuts }))
    }
    const copy = await launchCopy(profile, roots[0])
    try {
      await copy.page.evaluate(async root => {
        const api = window.__cateE2E!
        const first = api.selectedWorkspaceId()
        api.addWorkspace('Design', root)
        await api.selectWorkspace(first)
      }, roots[1])
      await copy.page.getByTestId('workspace-header-toggle').click()
      await provide(copy)
    } finally {
      await closeApp(copy.app)
      profile.remove()
    }
  },
})

const nextWorkspace = process.platform === 'darwin' ? 'Meta+Alt+ArrowRight' : 'Control+Alt+PageDown'
const activity = process.platform === 'darwin' ? 'Control+Meta+r' : 'Control+Alt+r'
const canvasPlusKeys = process.platform === 'darwin' ? ['Meta+Equal', 'Meta+Shift+Equal'] : ['Control+Equal']
const interfacePlusKeys = process.platform === 'darwin'
  ? [{ key: 'Meta+Alt+Equal', scale: 1.1 }, { key: 'Meta+Alt+Shift+Equal', scale: 1.2 }]
  : [{ key: 'Control+Shift+Equal', scale: 1.1 }]
const workspaceSwitcherKey: GuestKeyEvent = process.platform === 'darwin'
  ? { type: 'keyDown', key: '`', modifiers: ['meta', 'control'] }
  : { type: 'keyDown', key: 'W', modifiers: ['control', 'alt'] }

test('T-E-27A.1.01 the defaults create a canvas, switch workspaces, fit a section and show activity while Shift+Cmd+X leaves Files open', {
  annotation: [
    { type: 'requirement', description: 'REQ-001: When the user presses Shift+Cmd+N, the app shall open a new canvas.' },
    { type: 'requirement', description: 'REQ-001: When the user presses Option+Cmd+Right, the window shall switch to the next workspace.' },
    { type: 'requirement', description: 'REQ-001: When the user presses Cmd+4 or Ctrl+4, the selected section shall fit its contents.' },
    { type: 'requirement', description: 'REQ-001: When the user presses Shift+Cmd+X, the Files section shall stay open.' },
    { type: 'requirement', description: 'REQ-001: When the user presses Control+Cmd+R, the canvas shall show agent activity.' },
  ],
}, async ({ copy: { app, page } }) => {
  const workspace = page.getByTestId('workspace-header-toggle')
  await expect(workspace).toContainText('Research')

  await test.step('Create a second canvas', async () => {
    const canvases = () => page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
    expect(await canvases()).toHaveLength(1)
    await page.keyboard.press('ControlOrMeta+Shift+n')
    await expect.poll(canvases).toHaveLength(2)
    await expect(page.getByTestId('dock-tab-title').filter({ hasText: 'Canvas' })).toHaveCount(2)
  })

  await test.step('Move to Design in the same window', async () => {
    await page.keyboard.press(nextWorkspace)
    await expect(workspace).toContainText('Design')
  })

  await test.step('Fit a section after its only window gets smaller', async () => {
    const node = await seedTerminal(page, { x: 120, y: 220 })
    await page.evaluate(id => {
      const api = window.__cateE2E!
      api.resizeNode(id, { width: 580, height: 390 })
      api.resetViewport()
      api.setZoom(0.8, true)
      api.selectRelationWindows([id])
    }, node)
    await chooseNativeMenu({ app }, 'Create Section…')
    await page.getByTestId('canvas-container').filter({ visible: true }).click({ button: 'right', position: { x: 50, y: 95 } })
    await page.getByTestId('section-name').press('Enter')
    const frame = page.getByTestId('section-frame')
    await expect(frame).toBeVisible()
    const original = (await frame.boundingBox())!
    await page.evaluate(id => window.__cateE2E!.resizeNode(id, { width: 420, height: 270 }), node)
    await page.getByTestId('section-heading').click()
    expect(await frame.boundingBox()).toStrictEqual(original)
    await page.keyboard.press('ControlOrMeta+Shift+g')
    expect(await frame.boundingBox()).toStrictEqual(original)
    await page.keyboard.press('ControlOrMeta+4')
    await expect.poll(async () => (await frame.boundingBox())!.height).toBeLessThan(original.height - 100 * 0.8)
  })

  await test.step('Try the former Files shortcut, then turn on activity', async () => {
    await page.evaluate(() => window.__cateE2E!.showNavSection('files'))
    const files = page.getByTestId('nav-section-body-files')
    const toggle = page.getByTestId('activity-toggle').filter({ visible: true })
    await expect(files).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await page.keyboard.press('ControlOrMeta+Shift+x')
    await page.keyboard.press(activity)
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(files).toBeVisible()
  })
})

test.describe('Saved shortcuts', () => {
  test.use({ overrides: true })

  test('T-E-27A.4.01 Shift+Cmd+N opens a terminal without adding a canvas and the saved key switches workspaces', {
    annotation: [
      { type: 'requirement', description: 'REQ-004: When a saved New Terminal shortcut owns Shift+Cmd+N, the app shall open only a terminal on that key.' },
      { type: 'requirement', description: 'REQ-004: When the user presses a saved untagged Next Workspace shortcut, the window shall switch to the next workspace.' },
    ],
  }, async ({ copy: { page } }) => {
    const workspace = page.getByTestId('workspace-header-toggle')
    await expect(workspace).toContainText('Research')

    await test.step('Use the saved New Terminal key', async () => {
      const canvases = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
      await expect(page.getByTestId(/^canvas-node-/)).toHaveCount(0)
      await page.keyboard.press('ControlOrMeta+Shift+n')
      await expect(page.getByTestId(/^canvas-node-/)).toBeVisible()
      expect(await page.evaluate(() => window.__cateE2E!.panelIdsOfType('terminal'))).toHaveLength(1)
      expect(await page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toStrictEqual(canvases)
    })

    await test.step('Use the untagged Next Workspace key', async () => {
      await page.keyboard.press('ControlOrMeta+Shift+Alt+j')
      await expect(workspace).toContainText('Design')
    })
  })
})

test('T-E-27A.2.01 Markdown preview and outline toggle in the document and preview leaves a focused terminal alone', {
  annotation: [
    { type: 'requirement', description: 'REQ-002: When pressed in Markdown, the preview shortcut shall switch between preview and editing.' },
    { type: 'requirement', description: 'REQ-002: When pressed in the editor, the outline shortcut shall show or hide the outline.' },
    { type: 'requirement', description: 'REQ-002: While a terminal has focus, the preview shortcut shall leave the document and focus unchanged.' },
  ],
}, async ({ copy: { page } }) => {
  const root = await page.evaluate(() => window.__cateE2E!.workspaceList().find(ws => ws.id === window.__cateE2E!.selectedWorkspaceId())!.rootPath)
  const file = path.join(root, 'notes.md')
  await writeFile(file, '# Meeting notes')
  const panel = await page.evaluate(file => {
    const api = window.__cateE2E!
    const id = api.openFile(file, { x: 100, y: 120 })
    api.setMarkdownPreview(id, false)
    return id
  }, file)
  const source = page.getByTestId('editor-source')
  const preview = page.getByTestId('markdown-preview')
  const outline = () => page.evaluate(id => window.__cateE2E!.outlineForEditor(id), panel)

  await test.step('Preview the file and switch back to editing', async () => {
    await expect(source).toContainText('Meeting notes')
    await source.click()
    await page.keyboard.press('ControlOrMeta+Shift+v')
    await expect(preview).toContainText('Meeting notes')
    await expect(source).toBeHidden()
    await page.keyboard.press('ControlOrMeta+Shift+v')
    await expect(source).toBeVisible()
    await expect(preview).toBeHidden()
  })

  await test.step('Show and hide the outline from the code editor', async () => {
    await source.click()
    expect(await outline()).toBeNull()
    await page.keyboard.press('ControlOrMeta+Shift+o')
    await expect.poll(outline).toBe(panel)
    await page.keyboard.press('ControlOrMeta+Shift+o')
    await expect.poll(outline).toBeNull()
  })

  await test.step('Press the same preview key with the terminal focused', async () => {
    const node = await seedTerminal(page)
    await page.getByTestId(`canvas-node-${node}`).click()
    const focus = () => page.evaluate(() => document.activeElement?.className)
    await expect.poll(focus).toContain('xterm-helper-textarea')
    await page.keyboard.press('ControlOrMeta+Shift+v')
    expect(await focus()).toContain('xterm-helper-textarea')
    await expect(preview).toBeHidden()
    await expect(source).toBeVisible()
  })
})

test('T-E-27A.3.01 the workspace shortcut opens configuration for the selected workspace', {
  annotation: { type: 'requirement', description: 'REQ-003: When the workspace configuration key is pressed, the app shall open Settings for the selected workspace.' },
}, async ({ copy: { page } }) => {
  await expect(page.getByTestId('workspace-header-toggle')).toContainText('Research')
  await page.keyboard.press('ControlOrMeta+Alt+,')
  const settings = page.getByTestId('settings-dialog')
  await expect(settings).toHaveAttribute('data-settings-screen', 'workspace')
  await expect(page.getByTestId('workspace-configuration-title')).toContainText('Research')
})

test('T-E-27A.9.01 both plus gestures zoom only their own surface', {
  annotation: [
    { type: 'requirement', description: 'REQ-009: When the user presses the canvas plus shortcut, the canvas shall zoom without changing the interface scale.' },
    { type: 'requirement', description: 'REQ-009: When the user presses the interface plus shortcut, the interface shall get bigger without changing the canvas zoom.' },
  ],
}, async ({ copy: { page } }) => {
  const zoom = () => page.evaluate(() => window.__cateE2E!.viewport().zoom)
  const scale = () => page.evaluate(() => window.electronAPI.settingsGet('uiScale'))
  await page.evaluate(() => window.__cateE2E!.setZoom(0.5, true))

  const initialScale = await scale()

  for (const key of canvasPlusKeys) {
    await test.step(`Zoom the canvas with ${key}`, async () => {
      const before = await zoom()
      await page.keyboard.press(key)
      await expect.poll(zoom).toBeGreaterThan(before)
      await settleCamera(page)
      expect(await scale()).toBe(initialScale)
    })
  }

  const canvasZoom = await zoom()
  for (const { key, scale: expectedScale } of interfacePlusKeys) {
    await test.step(`Make the interface bigger with ${key}`, async () => {
      await page.keyboard.press(key)
      await expect.poll(scale).toBe(expectedScale)
    })
  }
  expect(await zoom()).toBeCloseTo(canvasZoom, 4)
})

test('T-E-27A.8.01 the workspace switcher consumes its shortcut from a local browser page', {
  annotation: { type: 'requirement', description: 'REQ-008: When a page has focus, the switcher shortcut shall open the picker without reaching the page.' },
},
  async ({ guest: f }) => {
    const url = f.pageUrl('Shortcut')

    await test.step('Focus the local page and record keyboard events', async () => {
      const browser = await f.browser(url, { x: 120, y: 100 })
      await focusGuest(f, url, browser.panelId)
      await guestEval(f.app, url, "window.presses = 0; window.addEventListener('keydown', () => window.presses++)")
    })

    await test.step('Hold the switcher key in the guest', async () => {
      expect(await sendGuestKeys(f.app, url, [workspaceSwitcherKey])).toBe(true)
      await expect(f.page.getByTestId('workspace-window-switcher')).toBeVisible()
      expect(await guestEval(f.app, url, 'window.presses')).toBe(0)
    })
  },
)
