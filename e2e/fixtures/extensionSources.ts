// Shared real-app setup for Extension Sources §4.1.6–8. A local CRM installs
// through the agent CLI, with a contact-writing action tested against its files.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test as base, expect } from './board-test'
import { answerNativeMenus, pickNextMenuItem } from './nativeMenu'
import { focusPanel } from './faux-pi'
import { installFromTerminal, launchExtensionFixture, newPanel, extensionPanels, type ExtensionFixture } from './extensions'

export const test = base.extend<{ sourceApp: ExtensionFixture }>({
  // Playwright requires an object pattern for a fixture without dependencies.
  // eslint-disable-next-line no-empty-pattern
  sourceApp: async ({}, runFixture) => {
    const f = await launchExtensionFixture()
    try { await answerNativeMenus(f.app); await runFixture(f) } finally { await f.close() }
  },
})

export async function installCrm(f: ExtensionFixture, format: 'csv' | 'xlsx', several = false, panel?: {html: string; js: string}, starts?: 'new-file') {
  const folder = path.join(f.workspace, 'crm-source')
  mkdirSync(folder)
  const contacts = { title: 'Contacts sheet', meaning: 'its contacts', kind: 'spreadsheet', formats: [format], contract: 'contract.json', access: 'read-write', starts }
  const action = { title: 'Adding contacts', description: 'Adds a contact.', inputs: { name: { type: 'text', required: true, meaning: 'Contact name' } }, access: 'write', uses: ['contacts'],
    returns: { type: 'record', of: 'contacts', meaning: 'The new contact' }, examples: [{ meaning: 'Adds a contact', input: { name: 'Example contact' }, then: [{ added: { name: 'Example contact' }, in: 'contacts' }] }] }
  writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ id: 'source-crm', name: 'CRM', icon: 'users', whenToUse: 'Keep a list of contacts.',
    panels: [{ id: 'contacts', label: 'Contacts' }], sources: { contacts, ...(several ? { leads: { ...contacts, title: 'Leads sheet', meaning: 'its leads' } } : {}) }, actions: { 'add-contact': action } }))
  writeFileSync(path.join(folder, 'actions.mjs'), 'export default { "add-contact": ({name}) => ({plan:{contacts:[{op:"add",fields:{name}}]},result:{name}}) }')
  writeFileSync(path.join(folder, 'index.html'), '<!doctype html><title>CRM</title><h1>Connected contacts</h1><button id="add">Add contact</button><script src="./panel.js"></script>')
  writeFileSync(path.join(folder,'panel.js'), `window.cooperate.panel.ready(); document.querySelector('#add').onclick=()=>window.cooperate.actions.call('add-contact',{name:'Jane Doe'})`)
  writeFileSync(path.join(folder, 'contract.json'), JSON.stringify({ format, headerRow: 1, identifier: 'name',
    ...(format === 'csv' ? { delimiter: ',' } : { sheet: 'Contacts' }), fields: { name: { column: 'Name', type: 'text', required: true } } }))
  if (panel) {
    writeFileSync(path.join(folder, 'index.html'), panel.html)
    writeFileSync(path.join(folder, 'panel.js'), panel.js)
  }
  await installFromTerminal(f, folder)
}

export async function newSuppliers(f: ExtensionFixture, name = 'Suppliers') {
  const existing = await extensionPanels(f.page)
  // The installation CLI can leave the terminal owning Ctrl+K on Linux.
  await f.page.keyboard.press('ControlOrMeta+Escape')
  await f.page.keyboard.press('ControlOrMeta+k')
  await f.page.getByTestId('palette-input').fill('CRM:')
  await f.page.getByTestId('palette-command').filter({ hasText: /^CRM: New / }).click()
  const dialog = f.page.locator('[data-extension-new-dialog]')
  await dialog.locator('[data-extension-new-field]').fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  const panel = await newPanel(f.page, existing)
  const location = () => f.page.evaluate(id => window.__cateE2E!.panelLocation(id)?.kind, panel)
  const pick = f.page.getByText('Pick a spot', { exact: false })
  await expect.poll(async () => await location() === 'canvas' || await pick.isVisible()).toBe(true)
  if (await location() !== 'canvas') await f.page.keyboard.press('1')
  await focusPanel(f, panel)
  return { panel, frame: f.page.locator(`[data-extension-frame="${panel}"]`) }
}

export async function answerFileDialogs(f: ExtensionFixture, paths: string[]) {
  await f.app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = (async () => {
      const next = paths.shift()
      return { canceled: !next, filePaths: next ? [next] : [] }
    }) as typeof dialog.showOpenDialog
  }, paths)
}
export async function openSources(f: ExtensionFixture, panel: string) {
  await focusPanel(f, panel)
  await pickNextMenuItem(f.app, 'data-sources')
  await f.page.locator(`[data-panel-more="${panel}"]`).click()
  return f.page.locator('[data-source-dialog]')
}
