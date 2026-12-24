import { expect,it } from 'vitest'
import { discoverRecordFields } from './recordDiscovery'

it('samples uncontracted source keys in observed order, limits distinct values and distinguishes nested, mixed and empty fields',()=>{
  const records=Array.from({length:8},(_,i)=>({number:i, boolean:i===0, nullable:i===0?null:'',
    dates:i===1?'2030-02-01':undefined,list:[1,'x'], nested:{a:1},mixed:i===7?'last':5}))
  expect(discoverRecordFields(records)).toEqual({
    columns:['number','boolean','nullable','dates','list','nested','mixed'],
    types:{number:'number',boolean:'yesno',nullable:'unknown',dates:'date',list:'list',nested:'object',mixed:'mixed'},
    samples:{number:[0,1,2,3,4],boolean:[true,false],nullable:[],dates:['2030-02-01'],list:[[1,'x']],nested:[{a:1}],mixed:[5,'last']},
  })
  expect(discoverRecordFields([])).toEqual({columns:[],types:{},samples:{}})
  const symbol = Symbol('producer tag')
  expect(discoverRecordFields([{value:symbol}])).toEqual({columns:['value'],types:{value:'text'},samples:{value:[symbol]}})
  const special=discoverRecordFields([JSON.parse('{"__proto__":"safe","toString":true,"length":2}')])
  expect(special.columns).toEqual(['__proto__','toString','length']);expect(special.samples.__proto__).toEqual(['safe'])
  for(const text of ['prefix2020-01-01','2020-01-01suffix','1-01-01','2020-1-01','2020-01-1'])
    expect(discoverRecordFields([{day:text}]).types.day).toBe('text')
})
