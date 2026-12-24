// Phase 22, REQ-046/048/051. A real trial agent receives one deterministic model response
// from a local OpenAI-compatible fixture, calls the action, and then reviews its preview.
// Test Plan: extension-sources §4.10 (T-E-022).
import { trialModel } from './fixtures/skillTrialModel'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect } from '@playwright/test'
import { test } from './fixtures/extensionSources'
import { cateRun, installFromTerminal } from './fixtures/extensions'
import { installWriteCrm, writeContacts } from './fixtures/sourceWrites'

test('T-E-022 an approved skill is listed read-only in both settings screens and in its action help',async({sourceApp:f})=>{
  await installWriteCrm(f)
  const folder=path.join(f.workspace,'sales-extension')
  const skillFile=path.join(folder,'skills','follow-ups','SKILL.md')
  mkdirSync(path.dirname(skillFile),{recursive:true})
  writeFileSync(skillFile,'---\nname: follow-ups\ndescription: When adding a contact.\n---\nChange data only through the extension’s actions.')
  mkdirSync(path.join(folder,'test-files'),{recursive:true})
  const file=path.join(folder,'test-files','contacts.xlsx')
  await writeContacts(file,[['Sam']])
  const before=readFileSync(file)
  const manifest=JSON.parse(readFileSync(path.join(folder,'manifest.json'),'utf8'))
  manifest.skills=[{folder:'skills/follow-ups',for:['add-contact'],trials:[{request:'Add June.',expect:['add-contact']}]}]
  writeFileSync(path.join(folder,'manifest.json'),JSON.stringify(manifest))
  const provider=await trialModel(f,'add-contact',{name:'June'})
  const {available}=provider
  try {
    await installFromTerminal(f,folder)
    expect(available.length).toBeGreaterThan(1)
    expect(available.every(t=>t.length===1 && t[0]==='extension_call')).toBe(true)
    expect(readFileSync(file)).toEqual(before)
    for(const cmd of [['source-crm','--help'],['source-crm','add-contact','--help']]){
      const response=await cateRun(f,f.terminal,...cmd)
      expect(response.code,response.output).toBe(0)
      expect(response.output).toContain('follow-ups')
    }
    await f.page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'ai',anchor:'global-skills'}))
    const source=f.page.getByText('From the CRM extension',{exact:true})
    await expect(source).toBeVisible({timeout:20000})
    const row=f.page.locator('[data-skill]').filter({hasText:'follow-ups'})
    await expect(row).toBeVisible()
    await expect(row.locator('.skill-hover-button')).toHaveCount(0)
    await row.click()
    await expect(f.page.locator('pre').filter({hasText:'only through'})).toBeVisible()
    await f.page.evaluate(()=>window.__cateE2E!.openSettings({screen:'workspace',workspaceId:window.__cateE2E!.selectedWorkspaceId(),section:'skills'}))
    await expect(f.page.getByText('From the CRM extension',{exact:true})).toBeVisible({timeout:20000})
    await expect(f.page.locator('[data-skill]').filter({hasText:'follow-ups'}).locator('.skill-hover-button')).toHaveCount(0)
  } finally {
    await provider.close()
  }
})
