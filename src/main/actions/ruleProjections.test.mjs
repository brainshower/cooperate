import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evaluateRules, installedRules, withRuleChecks } from '../sources/engines/rules'
import { englishT } from '../../shared/i18n'

const row = (id, fields = {}, row = 1) => ({ id, fields, row })
function connector(rows, identifier) {
  return {
    spec: () => ({ identifier }),
    read: () => rows,
    check: () => [],
    prepare: async (_, { verify }) => {
      await verify({}, [], { rows })
      return { commit() {}, discard() {} }
    },
  }
}

describe('rule projections across connected sources', () => {
  it('judges the verifying source from the copy, and other sources from all ordered steps', async () => {
    const original = [row(' aBc  ', {keep: 1}, 3), row('x', {}, 5), row('x', {}, 6), row(null, {}, 7)]
    const run = vi.fn(() => [])
    const wrapped = withRuleChecks({ a: connector([row('kept')]), b: connector(original, 'key'), c: connector([]) }, run)
    await wrapped.a.prepare([], { plan: {
      a: [{ op: 'remove', id: 'kept' }], undeclared: [],
      b: [{ op: 'set', id: '  ABc', fields: { next: 2 } }, {op:'remove', row:5, id:'ignored'},
        {op:'set', fields:{blank:true}}, {op:'add', fields:{key:123}}, {op:'add', id:'explicit', fields:{key:'ignore'}},
        {op:'add'}, {op:'add', fields:{key:true}}],
      c: [{op:'add', fields:{whatever:1}}],
    } })
    expect(run.mock.calls[1][0]).toEqual({
      a:[row('kept')], b:[row(' aBc  ', {keep:1,next:2},3),row('x',{},6),row(null,{blank:true},7),
        {id:123,fields:{key:123}},{id:'explicit',fields:{key:'ignore'}},{id:'(new)',fields:{}},{id:'true',fields:{key:true}}],
      c:[{id:'(new)',fields:{whatever:1}}],
    })
    expect(original[0].fields).toEqual({keep:1})
  })

  const old = { source:'a', id:'x', field:'n', problem:'too large' }
  it.each([
    [[], []], [[old],[]], [[old,old],[old,old]], [[old],[old,old]],
    ...['source','id','field','problem'].map(k => [[old],[{...old,[k]:'different'}]]),
  ])('compares existing rule failures as a multiset %#', async (before, after) => {
    const run = vi.fn().mockReturnValueOnce(before).mockReturnValueOnce(after)
    const call = withRuleChecks({ a:connector([]) },run).a.prepare([])
    const expected = after.slice(before.filter(p => JSON.stringify(p) === JSON.stringify(after[0])).length)
    if (expected.length) await expect(call).rejects.toMatchObject({code:'contract',message:englishT('engines:rules.breaksRules'),details:expected})
    else await expect(call).resolves.toHaveProperty('commit')
  })

  it('T-U-058 returns precise problems for every non-true verdict, including an async or throwing rule', () => {
    const rules = [true, false, null, {}, {then(){}}].map((result, i) => ({problem:'test '+i,test:()=>result}))
    for (const e of [new Error('text'), 'literal']) rules.push({problem:'threw',field:'amount',test(){throw e}})
    expect(evaluateRules('a',rules,{a:[row('x')]})).toEqual([
      ...['test 1','test 2','test 3',englishT('engines:rules.async', { problem: 'test 4' })].map(problem=>({source:'a',id:'x',problem})),
      ...['text','literal'].map(reason=>({source:'a',id:'x',field:'amount',problem:englishT('engines:rules.failed', { problem: 'threw', detail: reason })})),
    ])
  })

  it('loads only the selected installed rule module', async () => {
    const folder=mkdtempSync(join(tmpdir(),'source-rule-select-'))
    try {
      expect(installedRules(folder,['a'])).toBeUndefined()
      mkdirSync(join(folder,'sources'))
      for(const id of ['a','b']) writeFileSync(join(folder,'sources',id+'.rules.mjs'),'export default [{problem:"bad",test:()=>false}]')
      const check=installedRules(folder,['a','b','absent'])
      const rows={a:[row(1)],b:[row(2)]}
      expect(await check(rows,'b')).toEqual([{source:'b',id:2,problem:'bad'}])
      expect(await check(rows)).toHaveLength(2)
    } finally {rmSync(folder,{recursive:true,force:true})}
  })
})

it('handles an absent source, a truthy non-boolean and every excess occurrence of a duplicate rule failure', async()=>{
  const rule={problem:'boolean expected',test:()=>'not a verdict'}
  expect(evaluateRules('a',[rule],{})).toEqual([])
  expect(evaluateRules('a',[rule],{a:[row('a')]})).toEqual([{source:'a',id:'a',problem:'boolean expected'}])
  const duplicate={source:'x',id:'dup',problem:'required'}
  const run=vi.fn().mockReturnValueOnce([duplicate]).mockReturnValueOnce([duplicate,duplicate,duplicate])
  const checked=withRuleChecks({x:connector([])},run)
  await expect(checked.x.prepare([])).rejects.toMatchObject({code:'contract',details:[duplicate,duplicate]})
})

it('runs a native record kind’s rule only on rows belonging to that kind in the verified file',async()=>{
  const own={...row('client'),kind:'people'}
  const another={...row('job'),kind:'projects'}
  const run=vi.fn(()=>[])
  const source={...connector([own]),spec:()=>({kind:'records'}),prepare:async(_,{verify})=>{
    await verify({},[],{rows:[own,another]})
    return {commit(){},discard(){}}
  }}
  await withRuleChecks({people:source},run).people.prepare([])
  expect(run.mock.calls.map(([rows])=>rows.people)).toEqual([[own],[own]])
})


it('T-U-058 refuses even a caught attempt to change read-only data from an installed rule before a write', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'source-rule-write-'))
  try {
    mkdirSync(join(folder, 'sources'))
    const path = join(folder, 'source.json')
    const original = JSON.stringify([row('x', {amount: 7})])
    writeFileSync(path, original)
    const source = {
      ...connector([]),
      read: () => JSON.parse(readFileSync(path, 'utf8')),
      prepare: () => ({commit: () => writeFileSync(path, 'unexpected'), discard() {}}),
    }
    for (const statement of [
      'row.fields.amount = 42', 'delete row.id', 'ctx.rows.a.push(row)',
      'Object.defineProperty(row.fields, "other", {value: 0})',
      'Object.setPrototypeOf(row, null)', 'Object.preventExtensions(ctx.rows.a)',
    ]) {
      writeFileSync(join(folder, 'sources/a.rules.mjs'),
        'export default [{problem:"unchanged", test(row,ctx) { try {' + statement + '} catch {} return true }}]')
      const wrapped = withRuleChecks({a:source}, installedRules(folder, ['a']))
      const refusal = {code:'changed-outside', message:englishT('sources:sandbox.ruleWrote')}
      await expect(wrapped.a.check()).rejects.toMatchObject(refusal)
      await expect(wrapped.a.write([{op:'set', id:'x', fields:{amount:8}}])).rejects.toMatchObject(refusal)
      expect(readFileSync(path, 'utf8')).toBe(original)
    }
  } finally { rmSync(folder, {recursive:true, force:true}) }
})
