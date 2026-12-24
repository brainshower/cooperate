// Agent window — new chats inherit the width from Settings — Phase 26a (REQ-003)
// Test Plan: agent-ui-redesign §4.1.3
// Two real chat windows in the same isolated workspace with a scripted provider.
import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

async function chat(x: number) {
  const {panelId,surface} = await startPiPanel(f,{x,y:80},'Give an example')
  await f.page.evaluate(id => {
    const api = window.__cateE2E!
    api.resizeNode(api.nodeForPanel(id)!,{width:1000,height:620})
  },panelId)
  await expect(surface.locator('[data-pi-transcript]')).toContainText('Sample answer.',{timeout:E2E_TIMEOUT_30000_MS})
  await expect(surface.locator("[data-reading-column]")).toBeVisible()
  return () => surface.locator('[data-reading-column]').evaluate(el => el.clientWidth)
}

test('T-E-26.1.03 choosing Narrow in Settings affects only the next chat', async () => {
  f = await launchBoardFixture()
  await installFauxResponder(f, "() => fauxAssistantMessage('Sample answer.')")

  const first = await test.step('start with Medium', async () => {
    const measure = await chat(400)
    await expect.poll(measure).toBe(576)
    return measure
  })

  await test.step('choose Narrow for future chats', async () => {
    await f.page.evaluate(() => window.__cateE2E!.openSettings({screen:'global',section:'ai'}))
    const narrow = f.page.getByRole('radiogroup',{name:'Width',exact:true}).getByRole('radio',{name:'Narrow'})
    await narrow.click()
    await expect(narrow).toBeChecked()
    await f.page.keyboard.press('Escape')
    await expect(narrow).toBeHidden()
  })

  await test.step('compare the new chat with the original', async () => {
    const second = await chat(1500)
    await expect.poll(second).toBe(480)
    await expect.poll(first).toBe(576)
  })
})
