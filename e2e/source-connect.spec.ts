// Connecting a source — Phase 22, Extension Sources (REQ-002, REQ-007, REQ-008).
// Test Plan: extension-sources §§4.1.2 and 4.1.7–8.
// T-E-004 and T-E-029 use the board fixture and scripted Pi; T-E-001 and T-E-005 a real installed CRM.
// Only the OS dialog return values are stubbed.

import { tmpdir } from 'node:os'
import { writeFileSync, existsSync, readFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { expect } from '@playwright/test'
import { test, answerFileDialogs, installCrm, newSuppliers, openSources } from './fixtures/extensionSources'
import { cateRun, inPanel, pressInPanel } from './fixtures/extensions'
import { installWriteCrm, namesIn, writeContacts } from './fixtures/sourceWrites'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'

test('T-E-001 choosing separate files for two CRM items explains and isolates their writes', async ({sourceApp:f}) => {
  await installWriteCrm(f)
  const clients = path.join(f.workspace,'clients.xlsx'), suppliers = path.join(f.workspace,'suppliers.xlsx')
  await writeContacts(clients,[['Client A']])
  await writeContacts(suppliers,[['Supplier B']])
  await answerFileDialogs(f,[clients,suppliers])
  const a = await newSuppliers(f,'Clients')
  await a.frame.getByRole('button',{name:'Choose file…'}).click()
  await expect(f.page.getByRole('status').filter({hasText:'The CRM will read and change clients.xlsx.'})).toBeVisible()
  const b = await newSuppliers(f)
  await b.frame.getByRole('button',{name:'Choose file…'}).click()
  await expect(f.page.getByRole('status').filter({hasText:'The CRM will read and change suppliers.xlsx.'})).toBeVisible()
  await expect.poll(() => inPanel<string>(f.app, f.page, b.panel,
    "document.querySelector('#people')?.textContent ?? ''").catch(() => '')).toContain('Supplier B')
  const ambiguous = await cateRun(f, f.terminal, 'source-crm', 'list')
  expect(ambiguous.code).toBe(1)
  expect(ambiguous.output).toContain('item-required')
  expect(ambiguous.output).toMatch(/Clients \(itm_[^)]+\)/)
  expect(ambiguous.output).toMatch(/Suppliers \(itm_[^)]+\)/)
  await pressInPanel(f,b.panel,'#add')
  await expect.poll(()=>namesIn(suppliers)).toEqual(['Supplier B','Panel contact'])
  expect(await namesIn(clients)).toEqual(['Client A'])
  const r=await cateRun(f,f.terminal,'source-crm','add-contact','--item','Clients','--name','Client C')
  expect(r.code,r.output).toBe(0)
  expect(await namesIn(clients)).toEqual(['Client A','Client C'])
  expect(await namesIn(suppliers)).toEqual(['Supplier B','Panel contact'])
})

test('T-E-004 the agent receives the selected file and access for each source in one answer', async ({ boardFixture: f }) => {
  const contacts = path.join(f.workspace, 'Contacts.csv'), leads = path.join(f.workspace, 'New leads.csv')
  writeFileSync(contacts, 'Name,Email\nAda,ada@example.test\n')
  await f.app.evaluate(({ dialog }, { contacts, leads }) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [contacts] })) as typeof dialog.showOpenDialog
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: leads })) as typeof dialog.showSaveDialog
  }, { contacts, leads })
  const file = { title: 'Contacts sheet', extensionTitle: 'CRM', formats: ['csv'], changeDescription: 'Adds and edits contacts.', readDescription: 'Shows contacts.' }
  const questions = [{ question: 'Which contacts file?', file }, { question: 'Where should leads go?', file: { ...file, title: 'Leads sheet' } }]
  await installFauxResponder(f, `context => {
    const answer = context.messages.find(m => m.role === 'toolResult' && m.toolName === 'ask_user')
    return answer ? fauxAssistantMessage('Files received: ' + answer.content.map(c => c.text.split('\\n').join(' ')).join(' '))
      : fauxAssistantMessage([fauxToolCall('ask_user', { questions: ${JSON.stringify(questions)} }, { id: 'source-files' })])
  }`)
  const { surface } = await startPiPanel(f, { x: 180, y: 100 }, 'Connect the CRM sources.')
  const slideout = f.page.locator('[data-question-slideout]').filter({ hasText: 'Which contacts file?' })
  const question = slideout.locator('[data-question]')
  await question.nth(0).getByRole('button', { name: 'Choose file…' }).click()
  await question.nth(0).getByRole('radio', { name: /Only read it/ }).click()
  await question.nth(1).getByRole('button', { name: 'Create new file…' }).click()
  await expect(question.nth(0)).toContainText('Contacts.csv · only read')
  await expect(question.nth(1)).toContainText('The CRM will read and change this file.')
  await slideout.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(slideout).toHaveCount(0)
  const received = surface.getByText('Files received:', { exact: false }).last()
  await expect(received).toContainText(contacts + ', read, open')
  await expect(received).toContainText(leads + ', read-write, create')
  expect(existsSync(leads)).toBe(false)
})

test('T-E-029 a recommended answer and a suggested file are confirmed without the file dialog, and one that goes cannot be sent', async ({ boardFixture: f }) => {
  // Beside the workspace, not in it: only Send may approve it.
  const folder = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'suggested-files-')))
  const orders = path.join(folder, 'orders-2026.csv'), products = path.join(folder, 'products.csv')
  writeFileSync(orders, 'Name\nAda\n'); writeFileSync(products, 'Name\nTea\n')
  const granted = () => f.app.evaluate(async ({ app }) => {
    const fs = process.getBuiltinModule('node:fs'), at = process.getBuiltinModule('node:path').join(app.getPath('userData'), 'granted-paths.json')
    return fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : ''
  })
  const file = { title: 'Orders sheet', extensionTitle: 'Orders', formats: ['csv'], changeDescription: 'Adds and edits orders.', readDescription: 'Shows orders.' }
  const questions = [
    { question: 'How should an order be matched?', options: [{ label: 'By name', description: 'Four names repeat.' }, { label: 'By email', description: 'No two are the same.', recommended: true }] },
    { question: 'Is this the spreadsheet with your orders?', file: { ...file, suggestions: [orders] } },
    { question: 'Is this the spreadsheet with your products?', file: { ...file, title: 'Products sheet', suggestions: [products, path.join(folder, 'missing.csv')] } },
  ]
  await installFauxResponder(f, `context => {
    const answer = context.messages.find(m => m.role === 'toolResult' && m.toolName === 'ask_user')
    return answer ? fauxAssistantMessage('Received: ' + answer.content.map(c => c.text.split('\\n').join(' ')).join(' '))
      : fauxAssistantMessage([fauxToolCall('ask_user', { questions: ${JSON.stringify(questions)} }, { id: 'suggested-files' })])
  }`)
  const { surface } = await startPiPanel(f, { x: 180, y: 100 }, 'Connect my orders.')
  const slideout = f.page.locator('[data-question-slideout]').filter({ hasText: 'How should an order be matched?' })
  const question = slideout.locator('[data-question]')
  const choices = question.nth(0).getByRole('radio')
  await expect(choices.nth(0)).toHaveText(/By email.*Recommended.*No two are the same\./)
  await expect(choices.nth(1)).toHaveText(/By name.*Four names repeat\./)
  await expect(slideout.locator('[aria-checked=true]')).toHaveCount(0)
  await choices.nth(0).click()
  await expect(question.nth(1)).toContainText(orders)
  await question.nth(1).getByRole('radio', { name: /Only read it/ }).click()
  await expect(question.nth(2)).toContainText(products)
  await question.nth(2).getByRole('radio', { name: /Only read it/ }).click()
  expect(await granted()).not.toContain(folder)
  rmSync(products)
  await expect(question.nth(2).getByRole('alert')).toHaveText("products.csv can't be found.")
  await expect(question.nth(2).getByRole('button', { name: 'Choose file…' })).toBeVisible()
  await slideout.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(slideout).toHaveCount(0)
  const received = surface.getByText('Received:', { exact: false }).last()
  await expect(received).toContainText('By email')
  await expect(received).toContainText(orders + ', read, open')
  await expect(received).not.toContainText(products)
  expect(await granted()).toContain(orders)
  expect(await granted()).not.toContain(products)
  rmSync(folder, { recursive: true, force: true })
})

test('T-E-005 choosing every file opens the new item and changing source access applies to the next action', async ({ sourceApp: f }) => {
  await installCrm(f, 'csv', true)
  const contacts = path.join(f.workspace, 'contacts.csv'), leads = path.join(f.workspace, 'leads.csv')
  writeFileSync(contacts, 'Name\nAda\n'); writeFileSync(leads, 'Name\nSam\n')
  await answerFileDialogs(f, [contacts, leads])
  const { panel, frame } = await newSuppliers(f)
  await expect(frame.getByRole('heading', { name: 'Choose the files for Suppliers' })).toBeVisible()
  await frame.getByRole('region', { name: 'Contacts sheet' }).getByRole('button', { name: 'Choose file…' }).click()
  await expect(frame.locator('webview')).toHaveCount(0)
  await frame.getByRole('region', { name: 'Leads sheet' }).getByRole('button', { name: 'Choose file…' }).click()
  await expect(frame.locator('webview')).toHaveCount(1)
  const item = await f.page.evaluate(async () => (await window.electronAPI.extensionItems(window.__cateE2E!.selectedWorkspaceId()!, 'source-crm'))[0].id)
  const call = (name: string) => cateRun(f, f.terminal, 'extension', 'call', 'source-crm', 'add-contact', '--name', name, '--item', item)
  const written = await call('Grace')
  expect(written.code, written.output).toBe(0)
  expect(readFileSync(contacts, 'utf8')).toContain('Grace')
  const dialog = await openSources(f, panel)
  await expect(dialog.getByRole('heading', { name: 'Data sources · Suppliers' })).toBeVisible()
  const row = dialog.getByRole('region', { name: 'Contacts sheet' })
  await row.getByRole('radio', { name: 'Only read' }).click()
  await expect(row.getByRole('radio', { name: 'Only read' })).toHaveAttribute('aria-checked', 'true')
  await dialog.getByRole('button', { name: 'Done' }).click()
  const refused = await call('Read-only contact')
  expect(refused.code).not.toBe(0)
  expect(refused.output).toMatch(/read-only/i)
  expect(readFileSync(contacts, 'utf8')).not.toContain('Read-only contact')
})
