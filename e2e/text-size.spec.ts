// Interface and tab text size across main and detached windows — Settings Reorg, Phase 17 (REQ-049, REQ-051).
// Test Plan: settings-reorg §4.7.1, §4.7.3
// The Electron fixture uses a fresh profile to measure text and window zoom.
import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './fixtures/electron-app'
import { makeTestTemp } from '../src/test/testTempFolder'

test('T-E-026 interface shortcuts update main and detached windows and persist the setting', async () => {
  const { electronApp, mainWindow: page } = await launchApp({ env:{ PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:'' } })
  try {
    await page.evaluate(async()=>{await window.electronAPI.settingsSet('uiScale',1)})
    const panelId=await page.evaluate(()=>window.__cateE2E!.createDockEditor())
    const opened=electronApp.waitForEvent('window')
    expect(await page.evaluate(id=>window.__cateE2E!.detachPanel(id),panelId)).toBe(true)
    const detached=await opened
    await expect(detached.locator(`[data-panel-host="${panelId}"]`)).toBeVisible()
    const mainWindow=await electronApp.browserWindow(page), dockWindow=await electronApp.browserWindow(detached)
    await page.bringToFront()
    await page.locator('body').click({position:{x:5,y:5}})
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Alt+Equal' : 'Control+Shift+Equal')
    await expect.poll(()=>page.evaluate(()=>window.electronAPI.settingsGet('uiScale'))).toBe(1.1)
    await expect.poll(()=>mainWindow.evaluate(window=>window.webContents.getZoomFactor())).toBeCloseTo(1.1)
    await expect.poll(()=>dockWindow.evaluate(window=>window.webContents.getZoomFactor())).toBeCloseTo(1.1)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Alt+Digit0' : 'Control+Shift+Digit0')
    await expect.poll(()=>page.evaluate(()=>window.electronAPI.settingsGet('uiScale'))).toBe(1)
    await expect.poll(()=>mainWindow.evaluate(window=>window.webContents.getZoomFactor())).toBe(1)
    await expect.poll(()=>dockWindow.evaluate(window=>window.webContents.getZoomFactor())).toBe(1)
  } finally { await closeApp(electronApp) }
})

test('T-E-028 tab text size grows plain chat and inline card text while editor text and the status row stay fixed',async()=>{
  const fs=await import('node:fs/promises')
  const os=await import('node:os')
  const path=await import('node:path')
  const workspace=makeTestTemp('text-size-')
  await fs.writeFile(path.join(workspace,'fixed.txt'),'Fixed editor text.')
  const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
  await page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  // Glyph bounds round to whole pixels. Measure the effective size of the
  // first rendered text node, including zoom from the tab and its parents.
  const fontSize=async(selector:string)=>page.locator(selector).first().evaluate(el=>{
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
    let node:Node|null
    while((node=walker.nextNode()))if(node.textContent?.trim()){
      const range=document.createRange();range.selectNodeContents(node);if(!range.getBoundingClientRect().height) continue
        const parent=node.parentElement!
        return parseFloat(getComputedStyle(parent).fontSize)*parent.currentCSSZoom
    }
    return 0
  })
  try{
    const opening=page.evaluate(root=>window.__cateE2E!.setWorkspaceRoot(root),workspace)
    await page.getByRole('button',{name:'Trust and open',exact:true}).click({timeout:10000}).catch(()=>{})
    expect(await opening).toBe(true)
    const chat=await page.evaluate(()=>window.__cateE2E!.seedCateAgentChat({x:200,y:100},[
      {type:'assistant',id:'plain',text:'A plain chat message.',streaming:false},
      {type:'event',id:'returned',event:{kind:'return',at:new Date(0).toISOString(),actorId:'worker',name:'Worker',outcome:'done',summary:'A completed worker result.'}},
    ]))
    expect(await page.evaluate(id=>window.__cateE2E!.movePanelToZone(id,'center'),chat.panelId)).toBe(true)
    const chatHost=`[data-panel-host="${chat.panelId}"]`
    await expect(page.locator(chatHost).getByText('A plain chat message.',{exact:true})).toBeVisible()
    const plain=await fontSize(`${chatHost} .agent-markdown`)
    const card=await fontSize(`${chatHost} [data-chat-event="return"] > div`)
    const header=await page.locator(`${chatHost} [data-header-line]`).evaluate(el=>el.getBoundingClientRect().height)
    expect(plain).toBeGreaterThan(0);expect(card).toBeGreaterThan(0)
    const editor=await page.evaluate(file=>window.__cateE2E!.openFile(file),path.join(workspace,'fixed.txt'))
    expect(await page.evaluate(id=>window.__cateE2E!.movePanelToZone(id,'center'),editor)).toBe(true)
    const editorText=`[data-panel-host="${editor}"] .view-line`
    await expect(page.locator(editorText).first()).toContainText('Fixed editor text.')
    const beforeEditor=await fontSize(editorText)
    await page.evaluate(()=>window.electronAPI.settingsSet('tabTextScale',1.5))
    await page.locator(`[data-tab-panel-id="${chat.panelId}"]`).click()
    await expect.poll(()=>fontSize(`${chatHost} .agent-markdown`)).toBeCloseTo(plain*1.5,1)
    await expect.poll(()=>fontSize(`${chatHost} [data-chat-event="return"] > div`)).toBeCloseTo(card*1.5,1)
    // Checked once the new size has applied, so an unchanged editor really is unchanged.
    await page.locator(`[data-tab-panel-id="${editor}"]`).click()
    expect(await fontSize(editorText)).toBeCloseTo(beforeEditor,0)
    await page.locator(`[data-tab-panel-id="${chat.panelId}"]`).click()
    await expect.poll(()=>page.locator(`${chatHost} [data-header-line]`).evaluate(el=>el.getBoundingClientRect().height)).toBeCloseTo(header,0)
    await page.evaluate(id=>window.__cateE2E!.focusPanel(id),chat.panelId)
    await page.keyboard.press(process.platform==='darwin'?'Meta+Equal':'Control+Equal')
    await expect(page.locator('.dock-tab-bar button[data-panel-zoom]')).toHaveText('110%')
    await expect.poll(()=>fontSize(`${chatHost} [data-chat-event="return"] > div`)).toBeCloseTo(card*1.65,1)
    await expect.poll(()=>page.locator(`${chatHost} [data-header-line]`).evaluate(el=>el.getBoundingClientRect().height)).toBeCloseTo(header,0)
  }finally{await closeApp(electronApp);await fs.rm(workspace,{recursive:true,force:true})}
})
