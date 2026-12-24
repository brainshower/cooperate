import { expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchApp, closeApp } from './electron-app'
import { makeTestTemp } from '../../src/test/testTempFolder'
export async function launchSkillsApp() {
 const temp=makeTestTemp('skills-e2e-')
 const workspace=path.join(temp,'workspace');const home=path.join(temp,'home');const userData=path.join(temp,'userData')
 await fs.mkdir(workspace);await fs.mkdir(home);await fs.mkdir(userData)
 let {electronApp:app,mainWindow:page}=await launchApp({userDataDir:userData,env:{CATE_E2E_SKILLS_HOME:home,PI_OFFLINE:'1'}})
 const native=await app.browserWindow(page);await native.evaluate(win=>win.setBounds({width:1440,height:1000}))
 await expect.poll(()=>page.evaluate(()=>window.electronAPI.runtimeLocalStatus()),{timeout:60000}).toMatchObject({phase:'connected'})
 const opened=page.evaluate(root=>window.__cateE2E!.setWorkspaceRoot(root),workspace)
 await page.getByRole('button',{name:'Trust and open',exact:true}).click({timeout:10000}).catch(()=>undefined)
 expect(await opened).toBe(true)
 const scope=await page.evaluate(root=>({scope:'workspace' as const,cwd:root,workspaceId:window.__cateE2E!.selectedWorkspaceId()}),workspace)
 async function skill(folder:string,name:string,description='Useful skill') {
  const file=path.join(folder,name,'SKILL.md');await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,`---\nname: ${name}\n${description?`description: ${description}\n`:''}---\nBody for ${name}\n`);return file
 }
 async function open(){await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'workspace', workspaceId:window.__cateE2E!.selectedWorkspaceId(),section:'skills'}));await expect(page.locator('[data-section-id=skills]')).toBeVisible();await expect(page.getByText('Checking skills…',{exact:true})).toHaveCount(0,{timeout:20000})}
 // Restart means quit: answer any quit question, quit the way a user does and
 // require a clean exit, so what Cate saves on quit runs; then relaunch on the same folders.
 async function restart(){
  const child=app.process()
  const exited=new Promise<number|null>(resolve=>child.once('exit',code=>resolve(code)))
  await app.evaluate(({app:electronApp,dialog})=>{
   dialog.showMessageBox=(async()=>({response:0,checkboxChecked:false})) as typeof dialog.showMessageBox
   setTimeout(()=>electronApp.quit(),0)
  })
  expect(await exited,'Cate must quit cleanly').toBe(0)
  const launched=await launchApp({userDataDir:userData,env:{CATE_E2E_SKILLS_HOME:home,PI_OFFLINE:'1'}})
  app=launched.electronApp;page=launched.mainWindow
  await expect.poll(()=>page.evaluate(()=>window.electronAPI.runtimeLocalStatus()),{timeout:60000}).toMatchObject({phase:'connected'})
 }
 return {get app(){return app},get page(){return page},workspace,home,userData,scope,skill,open,restart,close:async()=>{await closeApp(app);await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100})}}
}
