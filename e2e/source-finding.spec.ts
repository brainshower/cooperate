// Locating a renamed spreadsheet from its item panel — Phase 22, Extension Sources (REQ-006).
// Test Plan: extension-sources §4.1.6.
// A real XLSX is renamed, deleted and put back on disk. The extension fixture stubs only the native picker;
// coming back to the hidden window is the window's focus event.

import { expect } from '@playwright/test'
import { createRequire } from 'node:module'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test, answerFileDialogs, installCrm, newSuppliers } from './fixtures/extensionSources'

const xlsx = createRequire(path.resolve('package.json'))('xlsx-populate')

test('T-E-003 a renamed file needs approval, a workbook with the wrong headers leaves the item waiting, and a suggested file that was deleted is refused and suggested again only once it is back', async ({ sourceApp: f }) => {
  await installCrm(f, 'xlsx')
  const contacts = path.join(f.workspace, 'contacts.xlsx'), wrong = path.join(f.workspace, 'wrong.xlsx'), renamed = path.join(f.workspace, 'contacts-2026.xlsx')
  for (const [file, column] of [[contacts, 'Name'], [wrong, 'Initials']]) {
    const book = await xlsx.fromBlankAsync()
    const sheet = book.sheet(0).name('Contacts')
    sheet.cell('A1').value(column); sheet.cell('A2').value('Ada')
    await book.toFileAsync(file)
  }
  await answerFileDialogs(f, [contacts, wrong])
  const { frame } = await newSuppliers(f)
  await frame.getByRole('button', { name: 'Choose file…' }).click()
  await expect(frame.locator('webview')).toHaveCount(1)
  renameSync(contacts, renamed)
  const missing = frame.locator('[data-missing-source]')
  await expect(missing.getByRole('heading', { name: "Contacts sheet can't be found" })).toBeVisible()
  await expect(missing).toContainText('Use contacts-2026.xlsx?')
  await expect(missing).toContainText(contacts)
  await missing.getByRole('button', { name: 'Choose another file…' }).click()
  await expect(missing.getByRole('alert')).toContainText(/Name|header/i)
  await expect(frame.locator('webview')).toHaveCount(0)
  // The suggested file is deleted: Use it is refused and the file is no longer suggested.
  const bytes = readFileSync(renamed)
  rmSync(renamed)
  await missing.getByRole('button', { name: 'Use it' }).click()
  await expect(missing.getByRole('alert')).toHaveText("This file can't be found. Locate it again.")
  await expect(missing.getByRole('button', { name: 'Use it' })).toHaveCount(0)
  // Put back while the user is in another app, it's suggested again as they come back to the window.
  writeFileSync(renamed, bytes)
  await f.page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(missing).toContainText('Use contacts-2026.xlsx?')
  await missing.getByRole('button', { name: 'Use it' }).click()
  await expect(missing).toHaveCount(0)
  await expect(frame.locator('webview')).toHaveCount(1)
})
