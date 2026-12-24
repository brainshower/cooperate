// Quick chat — Three independent conversations survive restart — Phase 26 (REQ-033)
// Test Plan: agent-ui-redesign §4.7
// A scratch document and a scripted provider run in a fresh profile shared across both launches.
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { launchApp, closeApp } from './fixtures/electron-app'
import { quitCleanly } from './fixtures/workspace-chooser'
import { installFauxResponder } from './fixtures/faux-pi'

let app: ElectronApplication, page: Page, base: string, workspace: string, userData: string
async function launch() {
  ;({ electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData, start: workspace }))
}

test.beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'orbit-quick-')))
  workspace = path.join(base, 'notes')
  userData = path.join(base, 'profile')
  await mkdir(workspace)
  await mkdir(path.join(workspace,'.cooperate'))
  await writeFile(path.join(workspace,'.cooperate/chats.json'),JSON.stringify({ version:1, chats:[{ id:'visible',title:'Visible chat',createdAt:1,updatedAt:1 }] }))
  const note = path.join(workspace,'orbit.md')
  await writeFile(note, '# Violet orbit')
  await launch()
  await installFauxResponder({ workspace,userData,app,page }, "ctx => fauxAssistantMessage('Answer ' + JSON.stringify(ctx.messages.at(-1)).match(/orbit-[123]/)[0])")
  await page.evaluate(file => window.__cateE2E!.openFile(file, {x:150,y:120}), note)
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  await rm(base, { recursive:true, force:true })
})

test('T-E-26.2.01 three chats answer independently and survive restart', async () => {
  await page.evaluate(()=>{
    window.__cateE2E!.setZoom(0.6,true)
    window.__cateE2E!.setViewport({x:-60,y:0})
  })
  const chats = page.locator('[data-attached-chat]')
  for (const i of [1,2,3]) {
    await test.step(`Ask in chat ${i}`, async () => {
      const button=page.locator('[data-attach-chat]')
      const rect=(await button.boundingBox())!
      await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2)
      await button.click()
      await expect(chats).toHaveCount(i)
      await chats.last().locator('textarea').first().fill(`orbit-${i}`)
      await chats.last().getByRole('button',{ name:'Send', exact:true }).click()
      await expect(chats.last().getByText(`Answer orbit-${i}`)).toBeVisible({timeout:45000})
      await expect(chats.last()).not.toContainText('<cate-context')
    })
  }

  await test.step('The bottom chat stays above the canvas controls',async()=>{
    const bottom = chats.last()
    await expect.soft(bottom.locator('header button')).toHaveCSS('border-radius','8px')
    // Each floating panel is a child of the shared layer in the canvas area.
    const layer = await bottom.evaluate(el=>Number(getComputedStyle(el.parentElement!).zIndex))
    const controls = await page.locator('[data-toolbar-card], [data-testid=minimap-toggle]').evaluateAll(items=>items.map(item=>{
      let z = 0
      for(let node:Element|null=item; node && !node.hasAttribute('data-canvas-area'); node=node.parentElement)
        z = Number(getComputedStyle(node).zIndex) || z
      return z
    }))
    expect(controls.length).toBeGreaterThan(0)
    expect(layer).toBeGreaterThan(Math.max(...controls))
  })

  await quitCleanly(app)
  await launch()
  const restored = page.locator('[data-attached-chat]')
  await expect(restored).toHaveCount(3)
  await expect(restored).toContainText(['Answer orbit-1','Answer orbit-2','Answer orbit-3'])
})
