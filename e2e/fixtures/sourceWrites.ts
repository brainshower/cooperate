// A source-backed CRM test extension and real Excel workbook, used for the source-write gate.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { expect } from '@playwright/test'
import { answerFileDialogs, newSuppliers } from './extensionSources'
import { inPanel, installFromTerminal, type ExtensionFixture } from './extensions'

const xlsx = createRequire(path.resolve('package.json'))('xlsx-populate')

export async function writeContacts(file: string, rows: string[][], headers = ['Name', 'Due']) {
  const book = await xlsx.fromBlankAsync()
  const sheet = book.sheet(0).name('Contacts')
  for (const [r, row] of [headers, ...rows].entries()) for (const [c, value] of row.entries()) sheet.cell(r + 1, c + 1).value(value)
  await book.toFileAsync(file)
}
export async function namesIn(file: string): Promise<string[]> {
  const sheet = (await xlsx.fromFileAsync(file)).sheet('Contacts')
  const rows = sheet.usedRange().value() as unknown[][]
  return rows.slice(1).map(row => String(row[0]))
}

const actions = {
  'add-contact': { title: 'Adding contacts', description: 'Adds a contact.', access: 'write', uses: ['contacts'],
    inputs: { name: { type: 'text', meaning: 'Contact name', required: true } }, returns: { type: 'record', of: 'contacts', meaning: 'New contact' },
    examples: [{ meaning: 'An example contact is added', input: { name: 'Example' }, then: [{ added: { name: 'Example' }, in: 'contacts' }] }] },
  list: { title: 'List contacts', description: 'Shows contacts and their problems.', access: 'read', uses: ['contacts'],
    returns: { type: 'records', of: 'contacts', meaning: 'Contacts' }, examples: [] },
}

const implementation = `export default {
  async list(_, {contacts}) {
    const problems = await contacts.check();
    return {result: (await contacts.read()).map(row => ({...row, problems: problems.filter(p => p.row === row.row || p.id === row.id)}))}
  },
  async 'add-contact'({name}, {contacts}) {
    const rows = await contacts.read()
    if (name === 'Long-running import' && !rows.some(row => row.id === 'Added in Excel')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4200)
    return {plan:{contacts:[{op:'add',fields:{name}}]},result:{name}}
  }
}`

export async function installWriteCrm(f: ExtensionFixture, brokenExample = false, privateNotes = false) {
  const folder = path.join(f.workspace, 'sales-extension')
  mkdirSync(folder, { recursive: true })
  const add = structuredClone(actions['add-contact'])
  if (brokenExample) add.examples[0].then[0].added.name = 'Expected a different contact'
  writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ id: 'source-crm', name: 'CRM', icon: 'users', whenToUse: 'Track contacts and due dates.',
    panels: [{ id: 'contacts', label: 'Contacts' }], sources: { contacts: { title: 'Contacts sheet', meaning: 'its contacts', kind: 'spreadsheet', formats: ['xlsx'], contract: 'contacts.json', access: 'read-write' } },
    actions: { list: actions.list, 'add-contact': add, ...(privateNotes ? { 'save-note': { title:'Save note',description:'Save a contact note.',access:'write',uses:['contacts'], inputs:{id:{type:'text',meaning:'Contact identifier',required:true},note:{type:'text',meaning:'Contact note',required:true}}, returns:{type:'nothing',meaning:'Saved'},examples:[{meaning:'Saves an item-owned contact note',input:{id:'Ada',note:'Private note'},then:[{record:'Ada',fields:{note:'Private note'}}]}] } } : {}) } }))
  writeFileSync(path.join(folder, 'contacts.json'), JSON.stringify({format:'xlsx',sheet:'Contacts', headerRow:1, identifier:'name',
    fields:{name:{column:'Name',type:'text',required:true},due:{column:'Due',type:'date'}}}))
  writeFileSync(path.join(folder, 'actions.mjs'),privateNotes ? implementation.replace('async list', "'save-note':({id,note})=>({plan:{contacts:[{op:'set',id,fields:{note}}]}}), async list") : implementation)
  writeFileSync(path.join(folder, 'index.html'), '<!doctype html><title>CRM</title><button id="reload">Refresh contacts</button><button id="add">Add contact</button><button id="import">Import contacts</button><output id="last"></output><ul id="people"></ul><script src="./panel.js"></script>')
  writeFileSync(path.join(folder, 'panel.js'), `
    const people=document.querySelector('#people'), last=document.querySelector('#last')
    async function load(){
      const r=await cooperate.actions.call('list')
      if(!r.ok) return
      people.replaceChildren(...r.result.map(p=>{const li=document.createElement('li');li.textContent=p.id+' '+p.problems.map(x=>x.field+' '+x.problem).join('; ');
        for(const problem of p.problems){
          const fix=document.createElement('button');fix.dataset.fixRow=p.id;fix.textContent='Ask the agent to fix';
          fix.onclick=async()=>{const reply=await cooperate.actions.askToFix('contacts',p.id,problem.problem);last.textContent=reply.ok?'Fix requested':reply.message};
          li.append(fix)
        }return li}))
    }
    async function add(name){
      last.textContent='Saving '+name
      const r=await cooperate.actions.call('add-contact',{name})
      last.textContent=r.ok?'Saved '+name:r.message
      if(r.ok) await load()
    }
    document.querySelector('#reload').onclick=load
    document.querySelector('#add').onclick=()=>add('Panel contact')
    document.querySelector('#import').onclick=()=>add('Long-running import')
    cooperate.panel.ready();load()
  `)
  await installFromTerminal(f,folder)
  return folder
}

export async function connectWriteCrm(f: ExtensionFixture, file: string) {
  const {frame,panel}=await newSuppliers(f)
  await answerFileDialogs(f,[file])
  await frame.getByRole('button',{name:'Choose file…'}).click()
  await expect(frame.locator('webview')).toHaveCount(1)
  return {frame,panel, text:(selector:string) => inPanel<string>(f.app,f.page,panel,`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`).catch(() => '')}
}
