import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { expect, it } from 'vitest'
import { transformSync } from 'esbuild'
import * as schema from '../../shared/actionSchema'
import * as holds from '../sources/hold'
import * as snapshots from '../sources/snapshots'
import * as safety from '../sources/fileSafety'
import * as safeWrite from '../sources/safeWrite'
import { runAction } from './runner'

// Each text substitution is the corresponding POC engine sabotage. Compile an isolated copy;
// the workspace's runner and every concurrent worker keep the original implementation.
const sabotages = [
  { format: 'all', name: 'the exact-change check ignores unplanned changes', find: 'const unplanned = differ.filter(id => !ids.includes(id))', replace: 'const unplanned = []' },
  { format: 'all', name: 'what landed not compared with what was checked', find: 'if (!st.verified || differ.length) throw', replace: 'if (false) throw' },
  { format: 'all', name: 'inputs not checked', find: "  if (problems.length) throw new ActionError('invalid-input', problems.join('; '))\n", replace: '' },
  { format: 'records', name: 'an add\'s kind not taken from the plan', find: "if (c.spec().kind === 'records') for (const s of steps) if (!s.kind) s.kind = source", replace: '' },
  { format: 'all', name: 'an action that changes a source itself isn\'t caught', find: 'if (behind.length) throw', replace: 'if (false) throw' },
  { format: 'all', name: 'a failure after a swap doesn\'t put back what was already swapped', find: 'try { if (st.restore) { await st.restore(); written(st.source) } else notBack.push(st.source) }', replace: 'try { notBack.push(st.source) }' },
  { format: 'all', name: 'a plan that isn\'t a list of steps is skipped', find: "if (!Array.isArray(steps)) throw new ActionError('invalid-plan'", replace: "if (false) throw new ActionError('invalid-plan'" },
]
const modules = {'../sources/safeWrite':safeWrite,'../../shared/actionSchema':schema, '../sources/hold':holds,
  '../sources/snapshots':snapshots,'../sources/fileSafety':safety}
const original = readFileSync(fileURLToPath(new URL('./runner.ts',import.meta.url)),'utf8')

function engine(mode, kind='spreadsheet') {
  const rows = {a:'before',b:'intact'}
  return {
    rows, spec:()=>({kind,target:mode}),check:()=>[],read:()=>[],snapshot:()=>({...rows}),
    async prepare(steps,{verify}) {
      const after = {...rows,a:'after'}
      if (mode==='extra') after.b='extra'
      if (kind==='records' && steps[0].kind !== 'x') throw Error('a record step lost its kind')
      verify(after,['a'])
      return {discard(){},commit() {
        if (mode==='reject') throw Object.assign(Error('refused'),{code:'changed-since'})
        Object.assign(rows,after)
        if (mode==='land') rows.b='wrong'
        return {changed:['a'], restore(){rows.a='before';rows.b='intact'}}
      }}
    },
  }
}

async function invariant(index, run) {
  const x = engine(index===0 ? 'extra' : index===1 ? 'land':'ok',index===3 ? 'records':'spreadsheet')
  const y = engine('reject')
  const sources = {x,y}
  const step = {op:'set',id:'a',fields:{v:1}}
  const plan = {x:[step],...(index===5 ? {y:[step]}:{})}
  const ext = {schema:{id:'x',actions:{go:{access:'write',uses:['x','y'],inputs:{num:{type:'number'}}}}},
    code:{go:()=>{if(index===4)x.rows.b='sneaky'; return {plan:index===6?{x:{op:'add'}}:plan}}}}
  const codes = ['check-failed','check-failed','invalid-input',null,'changed-outside','changed-since','invalid-plan']
  try {
    await run(ext,'go',{num:index===2?'wrong':1},sources)
    return codes[index]===null
  } catch (error) {
    return codes[index]===error.code && (index!==5 || x.rows.a==='before')
  }
}

for (const [index,sabotage] of sabotages.entries()) {
  it('T-U-093 catches the runner sabotage: '+sabotage.name, async () => {
    expect(await invariant(index,runAction)).toBe(true)
    expect(original.split(sabotage.find)).toHaveLength(2)
    const edited = original.replace(sabotage.find,sabotage.replace)
    const common = transformSync(edited,{loader:'ts',format:'cjs',target:'node22'}).code
    const module = {exports:{}}
    Function('module','require',common)(module,name=>modules[name])
    expect(await invariant(index,module.exports.runAction)).toBe(false)
  })
}
