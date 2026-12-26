// NO-TRACE: Regression coverage for the requested default height of new canvas chats.
import { expect, test } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { closeApp, launchApp } from './fixtures/electron-app'

let app: ElectronApplication

test.afterEach(async () => { await closeApp(app) })

test('AUX-agent-canvas-size a new chat opens at 760 by 720 on the canvas', {
  annotation: { type: 'requirement', description: 'REQ-CanvasChatSize: When a user creates a chat on the canvas, the chat window shall open at 760 by 720 canvas units.' },
}, async () => {
  const { electronApp, mainWindow: page } = await launchApp()
  app = electronApp
  const nodeId = await page.evaluate(() => {
    const api = window.__cateE2E!
    return api.nodeForPanel(api.createCateAgentPanel({ x: 40, y: 40 }))
  })
  const chat = page.getByTestId(`canvas-node-${nodeId}`)
  await expect(chat).toBeVisible()
  await expect(chat).toHaveCSS('width', '760px')
  await expect(chat).toHaveCSS('height', '720px')
})
