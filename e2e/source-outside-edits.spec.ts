// Outside edits to a connected source — Phase 22, Extension Sources (REQ-031, REQ-032).
// Test Plan: extension-sources §4.6, T-E-013 and T-E-014.
// The panel reads real file sources, the agent uses the scripted Pi provider and only the native file chooser is stubbed.
import { join } from 'node:path'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { expect } from '@playwright/test'
import { test, installCrm, newSuppliers, answerFileDialogs } from './fixtures/extensionSources'
import { type ExtensionFixture, cateJson, EXTENSION_AGENT, inPanel, pressInPanel, script, toolResult } from './fixtures/extensions'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'

async function openContacts(f: ExtensionFixture) {
  const file = join(f.workspace, 'contacts.csv')
  writeFileSync(file, 'Name\r\nAda\r\n')
  await installCrm(f, 'csv', false, {
    html: '<!doctype html><button id="add">Add contact</button><p id="selection"></p><ul id="names"></ul><script src="./panel.js"></script>',
    js: `
      const api = window.cooperate
      let selected
      function draw(sources) {
        const names = sources.contacts.rows.map(row => row.fields.name)
        const list = document.querySelector('#names')
        list.replaceChildren()
        if (selected && !names.includes(selected)) {
          document.querySelector('#selection').textContent = selected + ' was removed.'
          selected = undefined
        }
        for (const name of names) {
          const button = document.createElement('button')
          button.textContent = name
          button.onclick = () => { selected = name; document.querySelector('#selection').textContent = 'Viewing ' + name }
          list.append(button)
        }
      }
      async function refresh() { const r = await api.actions.refresh(); if (r.ok) draw(r.result) }
      api.data.onChange(change => { if (change.sources) draw(change.sources); else if (change.action !== 'refresh') void refresh() })
      document.querySelector('#add').onclick = () => api.actions.call('add-contact', {name:'Jane Doe'})
      api.panel.ready()
      void refresh()
    `,
  })
  await answerFileDialogs(f, [file])
  const { frame, panel } = await newSuppliers(f)
  await frame.getByRole('button', {name:'Choose file…'}).click()
  const names = () => inPanel<string[]>(f.app, f.page, panel, "Array.from(document.querySelectorAll('#names button'), b => b.innerText)").catch(() => [])
  const selection = () => inPanel<string>(f.app, f.page, panel, "document.querySelector('#selection')?.innerText")
  await expect.poll(names).toEqual(['Ada'])
  return { file, panel, names, selection, notice: frame.locator('[data-source-change-notice]') }
}

test('T-E-013 an outside save leaves the current view in place, a write keeps it, and edits while closed appear on opening', async ({sourceApp:f}) => {
  const {file,panel,names,notice} = await openContacts(f)
  const changed = file + '.save'
  writeFileSync(changed, 'Name\r\nAda\r\nGrace\r\n')
  renameSync(changed,file)
  await expect(notice).toContainText('Contacts sheet has changed.')
  expect(await names()).toEqual(['Ada'])
  await pressInPanel(f,panel,'#add')
  await expect.poll(names).toEqual(['Ada','Grace','Jane Doe'])
  expect(readFileSync(file,'utf8')).toContain('Grace')
  await expect(notice).toHaveCount(0)
  await f.relaunch(() => writeFileSync(file, 'Name\r\nAda\r\nGrace\r\nJane Doe\r\nLin\r\n'))
  await expect.poll(names).toEqual(['Ada','Grace','Jane Doe','Lin'])
  await expect(f.page.locator('[data-source-change-notice]')).toHaveCount(0)
})

test('T-E-014 CLI and agent refresh keep a selected contact and show the list when it disappears', async ({sourceApp:f}) => {
  await installFauxResponder(f,EXTENSION_AGENT)
  const {file,panel,names,selection,notice} = await openContacts(f)
  await pressInPanel(f,panel,'#names button')
  await expect.poll(selection).toBe('Viewing Ada')
  writeFileSync(file,'Name\r\nAda\r\nGrace\r\n')
  await expect(notice).toBeVisible()
  await cateJson(f,f.terminal,'source-crm','refresh','--item','Suppliers')
  await expect(notice).toHaveCount(0)
  await expect.poll(names).toEqual(['Ada','Grace'])
  expect(await selection()).toBe('Viewing Ada')
  writeFileSync(file,'Name\r\nGrace\r\n')
  await expect(notice).toBeVisible()
  const actor=await startPiPanel(f,{x:60,y:520},script([{name:'extension_call',args:{extension:'source-crm',action:'refresh',item:'Suppliers',input:{}}}]))
  await expect.poll(() => toolResult(f.page,actor.chatId,'extension_call')).toMatchObject({ok:true,action:'refresh'})
  await expect.poll(names).toEqual(['Grace'])
  await expect.poll(selection).toBe('Ada was removed.')
  await expect(notice).toHaveCount(0)
})
