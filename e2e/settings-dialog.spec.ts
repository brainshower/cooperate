// Settings dialogs — viewport bounds, window routing, deep links, synchronization and search; the Toolbar position row — Phase 17 (REQ-001, REQ-003, REQ-004, REQ-005); Toolbar and Sidebar Phase 2 (REQ-009, REQ-010)
// Test Plans: settings-reorg §4, toolbar-and-sidebar §4.2.2
import {test,expect,type ElectronApplication,type Page} from '@playwright/test'
import {focusHiddenWindow,launchApp,closeApp} from './fixtures/electron-app'

test('T-E-001 small window at 150 percent keeps search and Close pinned above scrolling sections',{annotation:{type:'plan',description:'settings-reorg'}},async()=>{
  const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
  try{
    const native=await electronApp.browserWindow(page)
    await native.evaluate(win=>win.setBounds({width:760,height:540}))
    await page.evaluate(async()=>{await window.electronAPI.settingsSet('uiScale',1.5);window.__cateE2E!.openSettings({screen:'global',section:'connections'})})
    const search=page.locator('.settings-search input'),close=page.getByRole('dialog').getByRole('button',{name:'Close',exact:true})
    await expect(search).toBeVisible()
    // Wait for the 150 % zoom to apply: the 760 px window is then about 507 CSS px wide.
    await expect.poll(()=>page.evaluate(()=>innerWidth)).toBeLessThan(560)
    const viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight}))
    for(const element of [search,close]){const box=(await element.boundingBox())!;expect(box.x).toBeGreaterThanOrEqual(0);expect(box.y).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(viewport.width);expect(box.y+box.height).toBeLessThanOrEqual(viewport.height)}
    const top=(await search.boundingBox())!.y
    const scroll=page.locator('.settings-content')
    await scroll.evaluate(el=>el.scrollTop=el.scrollHeight)
    expect(await scroll.evaluate(el=>el.scrollTop)).toBeGreaterThan(0)
    expect((await search.boundingBox())!.y).toBe(top)
    await expect(close).toBeVisible()
    const list=page.locator('.settings-nav')
    await list.evaluate(el=>el.scrollTop=el.scrollHeight)
    expect(await list.evaluate(el=>el.scrollTop)).toBeGreaterThan(0)
    expect((await search.boundingBox())!.y).toBe(top)
  }finally{await closeApp(electronApp)}
})

// Playwright's windows are hidden and can't take native OS focus. focusHiddenWindow
// simulates the focus the app menu reads, then click the real "Global Settings…" item
// (Cmd+,) so main routes it to the focused window.
async function pressMenuSettingsIn(electronApp:ElectronApplication,target:Page){
  await focusHiddenWindow(electronApp,target)
  await electronApp.evaluate(({Menu})=>{
    const items=Menu.getApplicationMenu()!.items.flatMap(item=>item.submenu?.items??[])
    items.find(item=>item.label==='Global Settings…')!.click()
  })
}

async function openDock(electronApp:ElectronApplication,page:Page){
  const id=await page.evaluate(()=>window.__cateE2E!.createDockEditor())
  const opening=electronApp.waitForEvent('window')
  expect(await page.evaluate(id=>window.__cateE2E!.detachPanel(id),id)).toBe(true)
  const dock=await opening
  await expect(dock.locator(`[data-panel-host="${id}"]`)).toBeVisible()
  return dock
}

test('T-E-002 Cmd+, in a focused detached window opens Global Settings there and main still takes clicks',{annotation:{type:'plan',description:'settings-reorg'}},async()=>{
  const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
  try{
    const dock=await openDock(electronApp,page)
    await pressMenuSettingsIn(electronApp,dock)
    await expect(dock.locator('[data-settings-dialog]')).toHaveAttribute('data-settings-screen','global')
    await expect(page.locator('[data-settings-dialog]')).toHaveCount(0)
    // The main window still takes clicks while the detached window shows Settings.
    await page.locator('[data-nav-settings-menu]').click()
    await page.getByRole('menuitem',{name:/^Global Settings…/}).click()
    await expect(page.locator('[data-settings-dialog]')).toHaveAttribute('data-settings-screen','global')
    await expect(dock.locator('[data-settings-dialog]')).toBeVisible()
    // Cmd+, again in the focused detached window closes only its own Global Settings.
    await pressMenuSettingsIn(electronApp,dock)
    await expect(dock.locator('[data-settings-dialog]')).toHaveCount(0)
    await expect(page.locator('[data-settings-dialog]')).toBeVisible()
  }finally{await closeApp(electronApp)}
})

test('T-E-005 with Global Settings open in two windows a toggle in one updates the other live',{annotation:{type:'plan',description:'settings-reorg'}},async()=>{
  const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
  try{
    const dock=await openDock(electronApp,page)
    await pressMenuSettingsIn(electronApp,dock)
    await expect(dock.locator('[data-settings-dialog]')).toBeVisible()
    await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'general'}))
    const switchIn=(window:Page)=>window.locator('[data-anchor="warn-before-quit"] [role="switch"]')
    const old=await switchIn(page).getAttribute('aria-checked')
    await switchIn(page).click()
    await expect(switchIn(dock)).toHaveAttribute('aria-checked',old==='true'?'false':'true')
    await switchIn(dock).click()
    await expect(switchIn(page)).toHaveAttribute('aria-checked',old==='true'?'true':'false')
  }finally{await closeApp(electronApp)}
})

test('T-E-004 typed arrival highlights a known anchor and ignores an unknown anchor',{annotation:{type:'plan',description:'settings-reorg'}},async()=>{
  const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
  try{
    await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'connections',anchor:'voice'}))
    await expect(page.locator('[data-anchor="voice"]')).toHaveAttribute('data-settings-highlight','')
    await page.evaluate(()=>{window.__cateE2E!.closeSettings();window.__cateE2E!.openSettings({screen:'global',section:'connections',anchor:'unknown-anchor'})})
    await expect(page.locator('[data-section-id="connections"]')).toBeVisible()
    await expect(page.locator('[data-settings-highlight]')).toHaveCount(0)
  }finally{await closeApp(electronApp)}
})


test('T-E-003 cross-screen search opens the workspace voice-log row highlighted in the same dialog',{annotation:{type:'plan',description:'settings-reorg'}},async()=>{
  const {mkdtemp,rm}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const folder=await mkdtemp(join(tmpdir(),'phase17-settings-arrival-'))
  const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
  try{
    await expect.poll(()=>page.evaluate(()=>window.electronAPI.runtimeLocalStatus()),{timeout:60000}).toMatchObject({phase:'connected'})
    const opening=page.evaluate(folder=>window.__cateE2E!.setWorkspaceRoot(folder),folder)
    await page.getByRole('button',{name:'Trust and open',exact:true}).click({timeout:10000}).catch(()=>{})
    expect(await opening).toBe(true)
    const workspaceId=await page.evaluate(()=>window.__cateE2E!.selectedWorkspaceId())
    await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global'}))
    await page.locator('[role="dialog"]').evaluate(el=>el.setAttribute('data-original-frame','true'))
    await page.locator('.settings-search input').fill('voice log')
    await page.locator('[data-other-screen] .settings-other-item').filter({hasText:'Keep a voice log'}).getByRole('button',{name:'Open',exact:true}).click()
    await expect(page.locator('[data-settings-dialog]')).toHaveAttribute('data-settings-screen','workspace')
    await expect(page.locator('[role="dialog"]')).toHaveAttribute('data-original-frame','true')
    await expect(page.locator('[data-anchor="keep-a-voice-log"]')).toHaveAttribute('data-settings-highlight','')
    expect(await page.evaluate(()=>window.__cateE2E!.selectedWorkspaceId())).toBe(workspaceId)
  }finally{await closeApp(electronApp);await rm(folder,{recursive:true,force:true})}
})

test('T-E-006 searching "toolbar" finds Toolbar position, and choosing Right sidebar or Bottom of canvas moves the toolbar at once',{annotation:{type:'plan',description:'toolbar-and-sidebar'}},async()=>{
  const {electronApp,mainWindow:page}=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:''}})
  try{
    const native=await electronApp.browserWindow(page)
    await native.evaluate(win=>win.setBounds({width:1600,height:900}))
    await native.dispose()
    const bar=page.locator('[data-toolbar-card]'),rail=page.locator('[data-sidebar-side="right"] [data-toolbar-layout="rail"]')
    await expect(bar).toBeVisible()
    await expect(rail).toHaveCount(0)
    await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'general'}))
    await page.locator('.settings-search input').fill('toolbar')
    const row=page.locator('[data-anchor="toolbar-position"]')
    await expect(row).toBeVisible()
    await expect(row).toContainText('Toolbar position')
    const position=row.getByRole('radiogroup',{name:'Toolbar position'})
    await expect(position.getByRole('radio',{name:'Bottom of canvas'})).toHaveAttribute('aria-checked','true')
    await position.getByRole('radio',{name:'Right sidebar'}).click()
    await expect(bar).toHaveCount(0)
    await expect(rail).toBeVisible()
    await expect(rail.locator('[data-toolbar-voice]')).toHaveCount(1)
    await expect(page.locator('[data-testid="minimap-toggle"]')).toBeVisible()
    await position.getByRole('radio',{name:'Bottom of canvas'}).click()
    await expect(bar).toBeVisible()
    await expect(rail).toHaveCount(0)
  }finally{await closeApp(electronApp)}
})
