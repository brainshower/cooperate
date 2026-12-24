import { expect, it } from 'vitest'
import { discoverColumns } from './discovery'

it('T-U-038 reports distinct representative values and apparent types in order, including reserved property names', () => {
  const headers = ['Name', 'Quantity','Day','Enabled','Mixed','Empty','__proto__','']
  const rows = [
    ['Ada',0,'2026-11-26',false,1,undefined,'a','ignored'],
    ['Ada',1,'2026-11-27',true,'1',null,'b','ignored'],
    ['Alicia',2,'2026-12-01',true,0,'','c'],
    ['Bela',3,'2027-01-01',true,2,'','d'],
    ['Chen',4,'2027-01-02',true,3,'','e'],
    ['Dani',5,'2027-01-03',true,4,'','f'],
    ['Ema',6,'2027-01-04',true,5,'','g'],
  ]
  const {types,samples}=discoverColumns(headers,rows)
  expect({...types}).toEqual({Name:'text',Quantity:'number',Day:'date',Enabled:'yesno',Mixed:'mixed',Empty:'unknown',['__proto__']:'text'})
  expect({...samples}).toEqual({Name:['Ada','Alicia','Bela','Chen','Dani'],Quantity:[0,1,2,3,4],Day:['2026-11-26','2026-11-27','2026-12-01','2027-01-01','2027-01-02'],
    Enabled:[false,true],Mixed:[1,'1',0,2,3],Empty:[],['__proto__']:['a','b','c','d','e']})
  expect(discoverColumns(['Code'], [[{ toString: () => '2026-11-26' }]]).types.Code).toBe('text')
  expect(discoverColumns(['Day'],[['xx2026-11-26'],['2026-11-26T01:00:00Z']]).types.Day).toBe('text')
})

it('discovers the Excel sheet names, real date samples, and an unrepresentable Excel day from the provided bytes',async()=>{
  const { readFileSync }=await import('node:fs')
  const { join }=await import('node:path')
  const { default: JSZip }=await import('jszip')
  const { spreadsheetConnector }=await import('./spreadsheet/spreadsheetConnector')
  const fixture=join(__dirname,'fixtures')
  const file=join(fixture,'samples/inventory/stock.xlsx')
  const contract=JSON.parse(readFileSync(join(fixture,'extensions/inventory/sources/stock.contract.json'),'utf8'))
  const source=spreadsheetConnector(file,contract)
  const live=await source.discover()
  expect(live).toMatchObject({sheets:['Stock','Locations'],tables:[],columns:{SKU:'A','Last counted':'F'},
    types:{SKU:'text',Quantity:'number','Last counted':'date'}})
  expect(live.samples['Last counted'][0]).toBe('2026-11-03')
  const zip=await JSZip.loadAsync(readFileSync(file))
  const part='xl/worksheets/sheet1.xml'
  zip.file(part,(await zip.file(part)!.async('string')).replace('<c r="F3" s="2"><v>46329</v>','<c r="F3" s="2"><v>60</v>'))
  const modified=await source.discoverBytes(await zip.generateAsync({type:'nodebuffer'}))
  expect(modified.samples['Last counted'][0]).toBe(60)
  expect(modified.types['Last counted']).toBe('mixed')
})

it('lists both real named tables independently of the table selected by the contract', async () => {
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { spreadsheetConnector } = await import('./spreadsheet/spreadsheetConnector')
  const fixture = join(__dirname, 'fixtures')
  const contract = JSON.parse(readFileSync(join(fixture, 'extensions/projects/sources/projects.contract.json'), 'utf8'))
  const source = spreadsheetConnector(join(fixture, 'samples/projects/projects.xlsx'), contract)
  const discovery = await source.discover()
  expect(discovery.sheets).toEqual(['Board', 'Summary'])
  expect([...discovery.tables].sort()).toEqual(['Milestones', 'Projects'])
  expect(discovery.types).toMatchObject({ Code: 'text', Due: 'date' })
})
