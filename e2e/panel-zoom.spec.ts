// Settings Reorg — panel zoom in tabs, and Cmd + on the canvas — Phase 17b (REQ-050)
// Test Plan: settings-reorg §4.7.2
// One app with its own profile and workspace folder. The workspace is made tabs-only by
// closing its canvas; the zoom is pressed first with focus in the PDF (REQ-050 c1), then with
// the Navigator focused (c1, last clause). The restart quits the way a user does (the quit
// question answered, exit code 0) and relaunches with the same profile.
import { test, expect } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchApp, closeApp } from './fixtures/electron-app'
import { makeTestTemp, testTempFolder } from '../src/test/testTempFolder'

let running: ElectronApplication | undefined
const zoomIn = process.platform === 'darwin' ? 'Meta+Equal' : 'Control+Equal'
const folders: string[] = []

test.afterEach(async () => {
  if (running) await closeApp(running)
  running = undefined
  for (const folder of folders.splice(0)) await fs.rm(folder, { recursive: true, force: true })
})

async function quitCleanly(app: ElectronApplication): Promise<void> {
  await test.step('quit Cate the way a user does', async () => {
    const child = app.process()
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
    await app.evaluate(({ app: electronApp, dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      setTimeout(() => electronApp.quit(), 0)
    })
    expect(await exited, 'Cate must quit cleanly').toBe(0)
  }, { box: true })
}

test('T-E-027 tabs-only document zoom survives a cold restart while canvas shortcuts zoom the canvas',async()=>{
  const workspace=makeTestTemp('panel-zoom-')
  folders.push(workspace)
  await fs.copyFile(path.resolve('src/runtime/extract/fixtures/workspace-two-pages.pdf'),path.join(workspace,'report.pdf'))
  await fs.copyFile(path.join(workspace,'report.pdf'),path.join(workspace,'other.pdf'))
  const userData=await fs.mkdtemp(path.join(testTempFolder(),'panel-zoom-profile-'))
  folders.push(userData)
  const env={PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}
  let {electronApp,mainWindow:page}=await launchApp({userDataDir:userData,env})
  running=electronApp
  await expect.poll(()=>page.evaluate(()=>window.electronAPI.runtimeLocalStatus()),{timeout:60000}).toMatchObject({phase:'connected'})
  const opening=page.evaluate(root=>window.__cateE2E!.setWorkspaceRoot(root),workspace)
  await page.getByRole('button',{name:'Trust and open',exact:true}).click({timeout:10000}).catch(()=>{})
  expect(await opening).toBe(true)
  const canvasId=await page.evaluate(()=>window.__cateE2E!.activeCanvasPanelId())
  const panel=await page.evaluate(file=>window.__cateE2E!.openFile(file),path.join(workspace,'report.pdf'))
  expect(await page.evaluate(id=>window.__cateE2E!.movePanelToZone(id,'center'),panel)).toBe(true)
  await page.evaluate(id=>window.__cateE2E!.closePanel(id!),canvasId)
  expect(await page.evaluate(()=>window.__cateE2E!.activeCanvasPanelId())).toBeNull()
  let host=page.locator(`[data-panel-host="${panel}"]`)
  await expect(host.locator('[data-pdf-controls-overlay]')).toHaveCount(1)
  const pdfCanvas=host.locator('[data-pdf-viewer] canvas')
  const pageHeight=()=>pdfCanvas.evaluate(el=>el.getBoundingClientRect().height)
  await expect(pdfCanvas).toBeVisible()
  await expect(pdfCanvas).toHaveAttribute('style', /height: [\d.]+px/)
  // Use a fixed PDF scale so Fit page cannot counteract the tab's zoom.
  const fittedHeight=await pageHeight()
  await host.locator('[data-pdf-controls-trigger]').hover()
  await host.getByRole('group',{name:'PDF zoom'}).getByRole('button',{name:'Zoom in',exact:true}).click()
  await expect.poll(pageHeight).toBeGreaterThan(fittedHeight)
  const beforeHeight=await pageHeight()

  await test.step('after a click in the PDF, Cmd + grows its text to 110%',async()=>{
    // Clicking the page focuses the PDF viewer in the active tab.
    await pdfCanvas.click()
    await page.keyboard.press(zoomIn)
    await expect(host.locator('button[data-panel-zoom]')).toHaveText('110%')
    await expect.poll(()=>host.locator('[data-panel-content]').evaluate(el=>(el as HTMLElement).style.zoom)).toBe('1.1')
    await expect.poll(pageHeight).toBeGreaterThan(beforeHeight)
  })

  await test.step('with the Navigator focused, Cmd + applies to the active tab: 120%',async()=>{
    await page.locator('[data-nav-settings-menu]').focus()
    await page.keyboard.press(zoomIn)
    await expect(host.locator('button[data-panel-zoom]')).toHaveText('120%')
    await expect.poll(()=>host.locator('[data-panel-content]').evaluate(el=>(el as HTMLElement).style.zoom)).toBe('1.2')
  })

  // Wait until the zoom is saved in the workspace's session file, not for a fixed time.
  await expect.poll(async()=>(await fs.readFile(path.join(workspace,'.cooperate/session.json'),'utf8').catch(()=>'')).includes('"zoom": 1.2')).toBe(true)
  await quitCleanly(electronApp)
  running=undefined
  ;({electronApp,mainWindow:page}=await launchApp({userDataDir:userData,env,firstPaint:`[data-panel-host="${panel}"]`}))
  running=electronApp
  host=page.locator(`[data-panel-host="${panel}"]`)
  await expect(host.locator('button[data-panel-zoom]')).toHaveText('120%')
  await expect.poll(()=>host.locator('[data-panel-content]').evaluate(el=>(el as HTMLElement).style.zoom)).toBe('1.2')
  const newCanvasId=await page.evaluate(()=>window.__cateE2E!.createCanvasPanel({x:0,y:0}))
  await page.evaluate(id=>window.__cateE2E!.focusPanel(id),newCanvasId)
  const canvasPanel=await page.evaluate(file=>window.__cateE2E!.openFile(file,{x:300,y:200}),path.join(workspace,'other.pdf'))
  await page.evaluate(id=>window.__cateE2E!.focusPanel(id),canvasPanel)
  const before=await page.evaluate(()=>window.__cateE2E!.zoom())
  await page.keyboard.press(zoomIn)
  await expect.poll(()=>page.evaluate(()=>window.__cateE2E!.zoom())).toBeGreaterThan(before)
})
