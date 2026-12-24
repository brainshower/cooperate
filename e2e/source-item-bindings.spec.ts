// Item source bindings and the CLI's refusals — Phase 22, Extension Sources (REQ-005, REQ-045).
// Test Plan: extension-sources §§4.1 and 4.9.
// T-E-002 and T-E-021 use real items, native-picker responses and terminal calls. Engine lane
// (`npm run test:engines:e2e`); T-E-001 is in source-connect.spec.ts, in the everyday run.
import { readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { test, newSuppliers, openSources, answerFileDialogs } from './fixtures/extensionSources'
import { cateRun } from './fixtures/extensions'
import { installWriteCrm, writeContacts } from './fixtures/sourceWrites'

test('T-E-002 reopening the workspace after an app restart replays the external file grant',async ({sourceApp:f})=>{
  const file=join(f.home,'external.xlsx')
  await writeContacts(file,[['Outside before']])
  // A read with no workspace scope requires this window's exact-file grant, even in tmpdir.
  const grantedBytes = () => f.page.evaluate(async path => (await window.electronAPI.fsReadBinary(path)).byteLength, file)
  await expect(grantedBytes()).rejects.toThrow(/outside|allow|access|denied/i)
  await installWriteCrm(f)
  await answerFileDialogs(f,[file])
  const {frame}=await newSuppliers(f)
  await frame.getByRole('button',{name:'Choose file…'}).click()
  const list=()=>cateRun(f,f.terminal,'source-crm','list','--item','Suppliers','--json')
  const before=await list()
  expect(before.code,before.output).toBe(0)
  expect(before.output).toContain('Outside before')
  await f.relaunch()
  await writeContacts(file,[['Outside after']])
  await expect.poll(grantedBytes).toBe(readFileSync(file).byteLength)
  const after=await list()
  expect(after.code,after.output).toBe(0)
  expect(after.output).toContain('Outside after')
  expect(after.output).not.toContain('Outside before')
})

test('T-E-021 CLI refuses invalid input, read-only and missing sources with the prescribed exit codes', async ({sourceApp:f})=>{
  const file=join(f.workspace,'suppliers.xlsx')
  await writeContacts(file,[['Original']])
  const original=readFileSync(file)
  await installWriteCrm(f)
  await answerFileDialogs(f,[file])
  const {frame,panel}=await newSuppliers(f)
  await frame.getByRole('button',{name:'Choose file…'}).click()
  await expect(frame.locator('webview')).toHaveCount(1)
  const call=(...args:string[])=>cateRun(f,f.terminal,'source-crm','add-contact','--item','Suppliers',...args)
  const incomplete=await call()
  expect(incomplete.code,incomplete.output).toBe(2)
  expect(incomplete.output).toMatch(/name.*required/i)
  const dialog=await openSources(f,panel)
  await dialog.getByRole('radio',{name:'Only read'}).click()
  await expect(dialog.getByRole('radio',{name:'Only read'})).toHaveAttribute('aria-checked','true')
  await dialog.getByRole('button',{name:'Done'}).click()
  const readOnly=await call('--name','Wrong write')
  expect(readOnly.code,readOnly.output).toBe(1)
  expect(readOnly.output).toMatch(/read-only.*Data sources/s)
  renameSync(file,file+'.missing')
  await expect(frame.locator('[data-missing-source]')).toBeVisible()
  const missing=await call('--name','Another write')
  expect(missing.code,missing.output).toBe(1)
  expect(missing.output).toMatch(/source-missing.*Locate/is)
  expect(readFileSync(file+'.missing')).toEqual(original)
})
