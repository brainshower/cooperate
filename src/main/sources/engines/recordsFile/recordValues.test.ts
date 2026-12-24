import { expect, it } from 'vitest'
import { parseDocument, Scalar } from 'yaml'
import { clone, deepEqual, Exact, exactOut, hasOwn, holdsExactly, isObj, isPlain, matchItems, misreadAs, put, round, toYaml } from './recordValues'
import { englishT } from '../../../../shared/i18n'

it('retains the exact numeric spelling through comparison, snapshots and YAML conversion',()=>{
  for(const digits of ['9007199254740993','-9007199254740993','1','-7']){
    const number=new Exact(digits)
    expect(Object.isFrozen(number)).toBe(true)
    expect(deepEqual(number,new Exact(digits))).toBe(true)
    expect(deepEqual(number,digits)).toBe(false)
    expect(deepEqual(digits,number)).toBe(false)
    expect(deepEqual(number,new Exact('42'))).toBe(false)
    expect(JSON.stringify({a:[number,'text']},exactOut)).toBe('{"a":['+digits+',"text"]}')
    expect(toYaml({a:[number,null]})).toEqual({a:[BigInt(digits),null]})
    expect(clone(number)).toBe(number)
  }
  expect(deepEqual(new Exact('7'), {text:'7'})).toBe(false)
  expect(deepEqual({text:'7'}, new Exact('7'))).toBe(false)
  expect(deepEqual(new Exact('7'), null)).toBe(false)
  expect(deepEqual(null, new Exact('7'))).toBe(false)
  for(const spelling of ['2.15','5.00000000000000001','42e+10','x300','300.0junk']){
    expect(()=>toYaml(new Exact(spelling))).toThrow(expect.objectContaining({code:'contract',message:englishT('engines:records.inexactNumber', { number: spelling })}))
  }
})
it('differentiates precision loss from harmless exponent, fractional spelling and YAML separators',()=>{
  for(const [lexeme,value,expected] of [
    ['1.000',1,true],['2_048.5',2048.5,true],['3e+07',3e7,true],
    ['9_007_199_254_740_993',9007199254740992,false],['2.1000000000000001',2.1,false],
    ['9__007_199_254_740_993',9007199254740992,false],['6e-1000',0,false],['1e309',Infinity,false],['.inf',Infinity,true],
  ] as const)expect(holdsExactly(lexeme,value)).toBe(expected)
  for(const [value,places,result] of [[1.005,2,1.01],[-1.005,2,-1],[0.004,2,0],[-0.004,2,0],[0,0,0],[1000,0,1000],[0.5,0,1],[-1.5,0,-1],[1e308,0,1e308],[0.0000015,6,0.000002],[2.12,2,2.12],[2.12,2000,2.12],[2.12,1e12,2.12]]){
    expect(round(value,places)).toBe(result)
  }
})
it('compares records recursively without mistaking inherited or reordered properties, missing items or mismatched scalars for equal values',()=>{
  const origin=JSON.parse('{"__proto__":{"x":1},"values":[null,1,"1"]}')
  const copy=clone(origin) as typeof origin
  expect(copy).toEqual(origin)
  expect(copy).not.toBe(origin)
  expect(copy.values).not.toBe(origin.values)
  expect(Object.getPrototypeOf(copy)).toBe(Object.prototype)
  expect(hasOwn(copy,'__proto__')).toBe(true)
  expect(hasOwn(copy,'toString')).toBe(false)
  const inserted={}
  put(inserted,'__proto__',42)
  expect(Object.getOwnPropertyDescriptor(inserted,'__proto__')).toEqual({value:42,enumerable:true,writable:true,configurable:true})
  for(const v of [null,undefined,1,'item',true,[],new Exact('55')])expect(isObj(v)).toBe(false)
  expect(isObj({})).toBe(true)
  expect(deepEqual({a:1,b:2},{b:2,a:1})).toBe(true)
  expect(deepEqual(NaN,NaN)).toBe(true)
  for(const [a,b] of [[{a:1},{b:1}],[{a:1,b:2},{a:1}],[{a:1},null],[{a:1},[]],[[1,2],[1]],[[2,3],[2,4]],[[1],{'0':1}],[NaN,0],[0,NaN]])expect(deepEqual(a,b)).toBe(false)
  expect(matchItems([{id:1},{id:2},{id:1}],[{id:1},{id:1},{id:8},{id:2},{id:1}])).toEqual([0,2,-1,1,-1])
})
it('identifies the parser distinctions that determine whether a new scalar must be quoted',()=>{
  for(const [result,values] of [
    ['bool',['Y','No','TRUE','on','Off','n','YES']],
    ['date',['2000-1-1','2026-12-20','2026-01-01T12:00:00Z','2026-1-1 1:00']],
    ['other',['<<','=','+.NaN','-.NaN','.inf','-.inf','+.'+'INF','0007','3:40','~','null','[one]','{ bad']],
    [null,[true,0,null,undefined,'','line\nline','Tina','almost2026-01-01','.infix','a.nan','2024-01-01suffix']],
  ] as const)for(const value of values)expect(misreadAs(value)).toBe(result)
  expect(isPlain(new Scalar('unformatted'))).toBe(true)
  expect(isPlain(parseDocument('plain').contents as Scalar)).toBe(true)
  expect(isPlain(parseDocument('"abc"').contents as Scalar)).toBe(false)
  expect(isPlain(parseDocument("'abc'").contents as Scalar)).toBe(false)
})

it('distinguishes false from other coercions and requires the whole signed special number token',()=>{
  expect(misreadAs('false')).toBe('bool')
  expect(misreadAs('xtrue')).toBeNull()
  expect(misreadAs('falsex')).toBeNull()
  expect(misreadAs('prefix-.inf')).toBeNull()
  expect(misreadAs('+.NaN suffix')).toBeNull()
})

it('a number kept as its text equals only a number kept as the same text', () => {
  expect(deepEqual(new Exact('9007199254740993'), new Exact('9007199254740993'))).toBe(true)
  for (const other of [new Exact('9007199254740994'), { text: '9007199254740993' }, '9007199254740993', null, 9007199254740992]) {
    expect(deepEqual(new Exact('9007199254740993'), other)).toBe(false)
    expect(deepEqual(other, new Exact('9007199254740993'))).toBe(false)
  }
})
