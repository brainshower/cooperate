// Settings keyboard — focus cycles, search, confirmations and shortcut conflicts — Phase 17 (REQ-001, REQ-003, REQ-006, REQ-054)
// Test Plan: settings-reorg §4
import {test,expect,type Page} from '@playwright/test'
import {launchApp,closeApp} from './fixtures/electron-app'


async function tabThroughSettings(page: Page): Promise<boolean[]> {
 const content: boolean[] = []
 for (let i=0;i<100;i++) {
  await page.keyboard.press('Tab')
  const focus=await page.evaluate(()=>({close:document.activeElement?.getAttribute('aria-label')==='Close',content:!!document.activeElement?.closest('.settings-content')}))
  if (focus.close) return content
  content.push(focus.content)
 }
 throw new Error('Settings Tab order never reached Close')
}

test('T-I-002 native Tab uses one sidebar stop, arrows then Enter open a section, content follows and Close is last',async()=>{
 const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
 try{
  // No section: a section-only target moves focus to the section title instead.
  await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global'}))
  const search=page.locator('.settings-search input'),nav=page.locator('.settings-nav')
  await expect(search).toBeFocused();await page.keyboard.press('Tab')
  await expect(nav.getByRole('button',{name:'General',exact:true})).toBeFocused()
  await page.keyboard.press('ArrowDown');await expect(nav.getByRole('button',{name:'Connections',exact:true})).toBeFocused()
  await page.keyboard.press('ArrowUp');await expect(nav.getByRole('button',{name:'General',exact:true})).toBeFocused()
  await page.keyboard.press('ArrowDown');await expect(nav.getByRole('button',{name:'Connections',exact:true})).toBeFocused()
  await expect(page.locator('.settings-section-title')).toHaveText('General')
  await page.keyboard.press('Enter');await expect(page.locator('.settings-section-title')).toHaveText('Connections')
  const developer=page.locator('.settings-developer')
  await expect(developer).not.toHaveAttribute('tabindex')
  await expect(developer).not.toHaveAttribute('role','button')
  await page.locator('[data-anchor="ai-models"]').waitFor()
  const contentStops = await tabThroughSettings(page)
  expect(contentStops.length).toBeGreaterThan(3)
  expect(contentStops.every(Boolean), 'all intermediate Tab stops belong to Settings content').toBe(true)
  await expect(page.getByRole('dialog').getByRole('button',{name:'Close',exact:true})).toBeFocused()
  await page.keyboard.press('Tab');await expect(search).toBeFocused()
  await page.keyboard.press('Shift+Tab');await expect(page.getByRole('dialog').getByRole('button',{name:'Close',exact:true})).toBeFocused()
 }finally{await closeApp(electronApp)}
})

test('T-I-009 Down enters the matching row and native Enter opens its key entry control',async()=>{
 const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
 try{
  await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'general'}))
  await page.locator('.settings-search input').fill('Deepgram')
  const row=page.locator('[data-anchor="deepgram"]')
  await expect(row.getByRole('button',{name:'Add key',exact:true})).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await expect(row.getByRole('button',{name:'Add key',exact:true})).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(row.locator('input[type="password"]')).toBeVisible()
  await expect(row.locator('input[type="password"]')).toBeFocused()
 }finally{await closeApp(electronApp)}
})

test('T-I-017 native Enter cancels from default Cancel and confirms only after deliberate focus moves to Reset shortcuts',async()=>{
 const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
 try{
  const custom={toggleMinimap:{key:'',command:false,control:false,option:false,shift:false}}
  await page.evaluate(async custom=>{await window.electronAPI.settingsSet('customShortcuts',custom);window.__cateE2E!.openSettings({screen:'global',section:'keyboard-shortcuts'})},custom)
  const reset=page.getByRole('button',{name:'Reset all to defaults',exact:true})
  await reset.click();const confirm=page.locator('[data-confirm-dialog]')
  await expect(confirm.getByRole('heading')).toHaveText('Reset all keyboard shortcuts?')
  await expect(confirm.getByRole('button',{name:'Cancel',exact:true})).toBeFocused()
  await page.keyboard.press('Enter');await expect(confirm).toHaveCount(0)
  expect(await page.evaluate(()=>window.electronAPI.settingsGet('customShortcuts'))).toEqual(custom)
  await reset.click();await page.keyboard.press('Tab')
  await expect(confirm.getByRole('button',{name:'Reset shortcuts',exact:true})).toBeFocused()
  await page.keyboard.press('Enter');await expect(confirm).toHaveCount(0)
  await expect.poll(()=>page.evaluate(()=>window.electronAPI.settingsGet('customShortcuts'))).toEqual({})
 }finally{await closeApp(electronApp)}
})

test('T-I-018 native Enter in a two-step pair follows focus and default Cancel performs no clear',async()=>{
 const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
 try{
  await electronApp.evaluate(({ipcMain})=>{(globalThis as any).phase17Clears=0;ipcMain.removeHandler('browser:clearResearchData');ipcMain.handle('browser:clearResearchData',()=>{(globalThis as any).phase17Clears++})})
  await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'browser'}))
  const row=page.locator('[data-anchor="clear-agent-jar"]')
  await row.getByRole('button').click();const pair=row.locator('[data-settings-confirm]')
  await expect(pair.getByRole('button',{name:'Cancel',exact:true})).toBeFocused()
  await page.keyboard.press('Enter');await expect(pair).toHaveCount(0)
  expect(await electronApp.evaluate(()=> (globalThis as any).phase17Clears)).toBe(0)
  await row.getByRole('button').click();await page.keyboard.press('Tab');await page.keyboard.press('Enter')
  await expect(pair).toHaveCount(0)
  await expect.poll(()=>electronApp.evaluate(()=> (globalThis as any).phase17Clears)).toBe(1)
 }finally{await closeApp(electronApp)}
})

test('T-I-169 native conflict Cancel keeps recording, Use for moves the binding and its note survives navigation until Settings closes',async()=>{
 const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
 try{
  await page.evaluate(async()=>{await window.electronAPI.settingsSet('customShortcuts',{});window.__cateE2E!.openSettings({screen:'global',section:'keyboard-shortcuts'})})
  const browser=page.locator('[data-shortcut-action="newBrowser"]'),terminal=page.locator('[data-shortcut-action="newTerminal"]')
  const recorder=browser.locator('[data-shortcut-recorder]'),conflict=browser.locator('.settings-shortcut-conflict')
  const chord='ControlOrMeta+t'
  await recorder.click();await page.keyboard.press(chord)
  await expect(conflict).toBeVisible();await expect(conflict.getByRole('button',{name:'Cancel',exact:true})).toBeFocused()
  await expect(recorder).not.toHaveText('Press keys…')
  await page.keyboard.press('Enter');await expect(conflict).toHaveCount(0);await expect(recorder).toHaveText('Press keys…')
  await expect(recorder).toBeFocused();await page.keyboard.press('Escape')
  await expect(recorder).not.toHaveText('Press keys…');await expect(page.locator('[data-settings-dialog]')).toBeVisible()
  await recorder.click();await page.keyboard.press(chord);await expect(conflict).toBeVisible()
  await page.keyboard.press('Tab');await expect(conflict.getByRole('button',{name:/^Use for/})).toBeFocused();await page.keyboard.press('Enter')
  await expect(conflict).toHaveCount(0);await expect(recorder).toBeFocused()
  await expect(terminal.locator('[data-shortcut-recorder]')).toHaveText('None');await expect(terminal).toContainText('moved to')
  await page.locator('.settings-nav').getByRole('button',{name:'Appearance',exact:true}).click()
  await page.locator('.settings-nav').getByRole('button',{name:'Keyboard shortcuts',exact:true}).click();await expect(terminal).toContainText('moved to')
  await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click()
  await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'keyboard-shortcuts'}))
  await expect(terminal).not.toContainText('moved to')
 }finally{await closeApp(electronApp)}
})
