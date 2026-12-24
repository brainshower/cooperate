// Port of the POC's checks.test.mjs. Corrupt the prepared copy before the real checker
// reads it, and compare the file with its original bytes after every refusal.
import { afterEach, expect, it } from 'vitest'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import JSZip from 'jszip'
import { spreadsheetConnector, type SheetContract } from './spreadsheet/spreadsheetConnector'
import { csvConnector, type CsvContract } from './csv/csvConnector'
import { runAction, type ActionSource, type RunnableExtension } from '../../actions/runner'

const fixtures = join(__dirname, 'fixtures')
const folders: string[] = []
function copyFixture(from:string, filename:string) {
  const folder = mkdtempSync(join(tmpdir(),'engine-check-'))
  folders.push(folder)
  const file = join(folder, filename)
  cpSync(join(fixtures,from),file)
  return {file, folder, original:readFileSync(file)}
}
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, {recursive:true,force:true}) })

it.each([
  ['a formula outside the list', /(<c r="H3"[^>]*><f>)SUM\(D:D\)(<\/f>)/, '$1SUM(D:D)+1$2'],
  ["another record's value", /(<c r="D4"[^>]*><v>)\d+(<\/v>)/, '$199$2'],
] as const)('T-U-041 refuses a checked workbook whose copy changed %s', async (_name, match, replacement) => {
  const {file,folder,original} = copyFixture('extensions/inventory/test-files/stock-total-beside.xlsx','stock.xlsx')
  const contract: SheetContract = JSON.parse(readFileSync(join(fixtures,'extensions/inventory/sources/stock.contract.json'),'utf8'))
  const engine = spreadsheetConnector(file, contract)
  await engine.read()
  await expect(engine.write([{op:'set',id:'PAP-A4',fields:{quantity:3}}],{
    async tamper(copy) {
      const zip = await JSZip.loadAsync(readFileSync(copy))
      const part='xl/worksheets/sheet1.xml'
      const xml=await zip.file(part)!.async('string')
      const changed=xml.replace(match,replacement)
      expect(changed).not.toBe(xml)
      zip.file(part,changed)
      writeFileSync(copy,await zip.generateAsync({type:'nodebuffer'}))
    },
  })).rejects.toMatchObject({code:'check-failed'})
  expect(readFileSync(file).equals(original)).toBe(true)
  expect(readdirSync(folder)).toEqual(['stock.xlsx'])
})

it('T-U-045 refuses a CSV copy with another person’s name changed',async()=>{
  const {file,folder,original}=copyFixture('samples/people-csv/people.csv','people.csv')
  const contract: CsvContract=JSON.parse(readFileSync(join(fixtures,'extensions/people-csv/sources/people.contract.json'),'utf8'))
  const engine=csvConnector(file,contract)
  engine.read()
  await expect(engine.write([{op:'set',id:'avery@northwind.example',fields:{status:'Won'}}],{
    tamper(copy) {
      const text=readFileSync(copy,'utf8'), changed=text.replace('Blake Moreno','Blake Morena')
      expect(changed).not.toBe(text)
      writeFileSync(copy,changed)
    },
  })).rejects.toMatchObject({code:'check-failed'})
  expect(readFileSync(file).equals(original)).toBe(true)
  expect(readdirSync(folder)).toEqual(['people.csv'])
})

const extension:RunnableExtension={
  schema:{id:'test',actions:{touch:{title:'Touch',description:'Change one value',access:'write',uses:['s'],returns:{type:'nothing',meaning:'No result'}}}},
  code:{touch:()=>({plan:{s:[{op:'set',id:'a',fields:{v:2}}]}})},
}
it.each(['copy corruption','post-check corruption','skip check','correct write'])('T-U-040 runs the independent action check for %s',async scenario=>{
  let stored={a:'{"v":1}',b:'{"v":1}'}
  const source:ActionSource={
    spec:()=>({kind:'spreadsheet'}),read:()=>[],check:()=>[],snapshot:()=>({...stored}),
    async write(_plan,{verify}) {
      const after={...stored,a:'{"v":2}'}
      if(scenario==='copy corruption') after.b='{"v":9}'
      if(scenario!=='skip check') await verify(after,['a'])
      stored=after
      if(scenario==='post-check corruption') stored.b='{"v":9}'
      return {changed:['a']}
    },
  }
  const run=runAction(extension,'touch',{}, {s:source})
  if(scenario==='correct write') expect((await run).changed).toEqual(['s:a'])
  else await expect(run).rejects.toMatchObject({code:'check-failed'})
})

it('T-U-039 detects an engine that changed a second record in prepare and restores its original snapshot', async () => {
  const initial = { a: '{"v":1}', b: '{"v":1}' }
  let stored = { ...initial }
  const source: ActionSource = {
    spec: () => ({ kind: 'spreadsheet' }), read: () => [], check: () => [], snapshot: () => ({ ...stored }),
    async prepare(_steps, { verify }) {
      const copy = { ...stored, a: '{"v":2}' }
      verify(copy, ['a'])
      stored.b = '{"v":9}'
      return {
        changed: ['a'], discard() {},
        commit() {
          stored.a = copy.a
          return { changed: ['a'], restore() { stored = { ...initial } } }
        },
      }
    },
  }
  await expect(runAction(extension, 'touch', {}, { s: source })).rejects.toMatchObject({
    code: 'check-failed', message: 's: what was written differs from what was checked (b) Everything already written was put back.',
  })
  expect(stored).toEqual(initial)
})
