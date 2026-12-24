// Starting a CRM without a file — Phase 22, Extension Sources (REQ-050).
// Test Plan: extension-sources §4.11.2.
// The scripted agent asks for a layout and path. Only native dialog answers are stubbed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { expect } from '@playwright/test'
import { test, installCrm } from './fixtures/extensionSources'
import { EXTENSION_AGENT, script, send, toolResult } from './fixtures/extensions'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'

const excel = createRequire(path.resolve('package.json'))('xlsx-populate')

test('T-E-023 agreeing a new CRM layout and choosing an unused filename creates the workbook and writes its first contact', async ({ sourceApp: f }) => {
  const taken = path.join(f.workspace, 'Taken.xlsx')
  const destination = path.join(f.workspace, 'Contacts.xlsx')
  const protectedContent = Buffer.from('Keep these original bytes.')
  writeFileSync(taken, protectedContent)
  await f.app.evaluate(({ dialog }, { taken, destination }) => {
    const paths = [taken, destination]
    const messages: string[] = []
    Object.assign(globalThis, { sourceSaveMessages: messages })
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: paths.shift() })) as typeof dialog.showSaveDialog
    dialog.showMessageBox = (async (_win, options) => {
      messages.push(options.message)
      return { response: 0, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
  }, { taken, destination })
  await installCrm(f, 'xlsx', false, undefined, 'new-file')
  await installFauxResponder(f, EXTENSION_AGENT)
  const file = { title: 'Contacts sheet', extensionTitle: 'CRM', formats: ['xlsx'], changeDescription: 'Adds contacts.', readDescription: 'Lists contacts.' }
  const layout = 'A Contacts sheet with one Name column'
  const chat = await startPiPanel(f, { x: 150, y: 100 }, script([{ name: 'ask_user', args: { questions: [
    { question: 'Where should the new workbook go?', file },
    { question: 'Which layout do you want?', options: [{ label: layout }, { label: 'Choose a different layout' }] },
  ] } }]))

  await test.step('choose a new name and confirm the layout', async () => {
    const questions = f.page.locator('[data-question-slideout]').filter({ hasText: 'Which layout do you want?' })
    await questions.getByRole('button', { name: 'Create new file…' }).click()
    await expect(questions).toContainText(destination)
    await questions.getByText(layout, { exact: true }).click()
    await questions.getByRole('button', { name: 'Send', exact: true }).click()
    await expect.poll(() => toolResult(f.page, chat.chatId, 'ask_user')).toBeTruthy()
    const messages = await f.app.evaluate(() => (globalThis as typeof globalThis & { sourceSaveMessages: string[] }).sourceSaveMessages)
    expect(messages).toContain('A file with that name already exists. Choose another name.')
    expect(readFileSync(taken)).toEqual(protectedContent)
    expect(existsSync(destination)).toBe(false)
  })

  await test.step('create the agreed workbook, then add the first contact', async () => {
    await send(chat.surface, script([{ name: 'data_new', args: { extension: 'source-crm', name: 'New contacts', sources: { contacts: destination } } }]))
    await expect.poll(() => toolResult(f.page, chat.chatId, 'data_new')).toMatchObject({ item: { name: 'New contacts' } })
    const rows = async () => (await excel.fromFileAsync(destination)).sheet('Contacts').range('A1:A2').value()
    expect(await rows()).toEqual([['Name'], [undefined]])
    await send(chat.surface, script([{ name: 'extension_call', args: { extension: 'source-crm', action: 'add-contact', item: 'New contacts', input: { name: 'Robin Vale' } } }]))
    await expect.poll(() => toolResult(f.page, chat.chatId, 'extension_call')).toMatchObject({ ok: true })
    expect(await rows()).toEqual([['Name'], ['Robin Vale']])
    expect(readFileSync(taken)).toEqual(protectedContent)
  })
})
