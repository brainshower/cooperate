// Test Plan: extension-sources §4.10.1
import { afterEach, expect, vi, test } from 'vitest'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { agentExtensionSkillPaths, installedExtensionSkills } from './extensionSkills'
import { fingerprintFolder } from './extensionVersion'
const app=vi.hoisted(()=>({entries:[] as any[],folder:''}))
vi.mock('./installedExtensions',()=>({installedExtensions:()=>({all:()=>app.entries,ensureCode:async()=>app.folder,name:(entry:any)=>entry.declaration.name})}))
afterEach(async()=>{app.entries=[];if(app.folder)await rm(app.folder,{recursive:true,force:true})})
test('T-U-119 projects approved skill files from the installed code, removes them on uninstall and fingerprints edits as a new version',async()=>{
  app.folder=await mkdtemp(path.join(os.tmpdir(),'extension-skills-'))
  const file=path.join(app.folder,'skills','notes','SKILL.md')
  await mkdir(path.dirname(file),{recursive:true});await writeFile(file,'A skill')
  const entry={id:'crm',state:'ready',version:2,declaration:{name:'CRM',skills:[{name:'notes',folder:'skills/notes',description:'When writing notes.'}]}}
  app.entries=[entry]
  const gated=await installedExtensionSkills()
  expect(gated).toMatchObject([{scope:'extension',filePath:file,extension:{id:'crm',name:'CRM',version:2}}])
  await expect(agentExtensionSkillPaths({id:'local'} as never,'/unused')).resolves.toStrictEqual([file])
  await expect(readdir(app.folder)).resolves.toStrictEqual(['skills'])
  const before=await fingerprintFolder(app.folder)
  await writeFile(file,'Edited skill')
  await expect(fingerprintFolder(app.folder)).resolves.not.toBe(before)
  app.entries=[{...entry,removedAt:'now'}]
  await expect(installedExtensionSkills()).resolves.toStrictEqual([])
})
