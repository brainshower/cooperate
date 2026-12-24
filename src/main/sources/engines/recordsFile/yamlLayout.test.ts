import { describe,expect,it } from 'vitest'
import { parseDocument,YAMLMap,YAMLSeq,Pair,Scalar } from 'yaml'
import { blockPairs,bodyTail,itemBody,itemLead,itemRange,itemTail,lineStart,shiftLines,yamlItemSpans,yamlKeyColumn,yamlNodeAt } from './yamlLayout'

it('maps each original block record to its token, indentation and full lines, keeping adjacent comments with their owners',()=>{
  const text='# File heading\nbooks:\n  # first\n  - id: A\n    # inside A\n  # second\n  - id: B\n\n  - id: C\nend: true\n'
  const collection=parseDocument(text).get('books',true)
  const positions=yamlItemSpans(text,collection)!
  expect(positions).toEqual({
    starts:['  - id: A','  - id: B','  - id: C'].map(l=>text.indexOf(l)),
    col:2,end:text.indexOf('end:'),
    leads:['  # first','  # second','  - id: C'].map(l=>text.indexOf(l)),
    ends:['    # inside A','\n  - id: C','end:'].map(l=>text.indexOf(l)),
  })
  expect(positions.starts.map((_,i)=>itemLead(positions,text,i))).toEqual(['  # first\n','  # second\n',''])
  expect(positions.starts.map((_,i)=>itemBody(positions,text,i))).toEqual(['  - id: A\n    # inside A\n','  - id: B\n\n','  - id: C\n'])
})
it('retains file-leading comments and the physical terminal row with and without a CRLF',()=>{
  for(const ending of ['','\r\n']){
    const text='# file\r\n# another header\r\n- id: first\r\n# b\r\n- id: last'+ending
    const positions=yamlItemSpans(text,parseDocument(text).contents)!
    expect(positions.col).toBe(0)
    expect(positions.end).toBe(text.length)
    expect(itemLead(positions,text,0)).toBe('')
    expect(itemLead(positions,text,1)).toBe('# b\r\n')
    expect(itemBody(positions,text,1)).toBe('- id: last'+ending)
  }
})
it('keeps property keys and values as one byte region, including an implicit mapping value',()=>{
  const text="records:\n  'A':\n    title: First\n  ? unassigned\nend: true\n"
  const entries=parseDocument(text).get('records',true) as YAMLMap<Scalar,Scalar|null>
  const ranges=entries.items.map(item=>itemRange(item)!)
  expect(ranges.map(r=>text.slice(r[0],r[1]))).toEqual(["'A':\n    title: First\n",'unassigned'])
  expect(itemRange(null)).toBeUndefined()
  expect(itemRange(new Pair(new Scalar('no source position'),null))).toBeUndefined()
  const node=parseDocument('42').contents!
  expect(itemRange(node)).toEqual(node.range)
})
it('declines an unpositioned, empty or inline block rather than slicing neighboring syntax',()=>{
  for(const text of ['true','[]','{}','[a, b]','{a: 1}','- - inside']){
    const node=parseDocument(text).contents!
    const target=text==='- - inside'?(node as YAMLSeq).items[0]:node
    expect(yamlItemSpans(text,target)).toBeNull()
  }
  const mapped=new YAMLMap();mapped.items.push(new Pair(new Scalar('key'),new Scalar('value')))
  expect(yamlItemSpans('',mapped)).toBeNull()
  const list=new YAMLSeq();list.items.push(new Scalar('plain'))
  expect(yamlItemSpans('',list)).toBeNull()
})
it('finds line beginnings either side of a newline and shifts only whole indentation levels',()=>{
  expect(lineStart('\n- first',0)).toBe(0)
  const text='a\r\nb\nc'
  expect([0,1,2,3,4,5,6].map(i=>lineStart(text,i))).toEqual([0,0,0,3,3,5,5])
  expect(shiftLines('  a\n\n \n  # b\n',2)).toBe('    a\n\n \n    # b\n')
  expect(shiftLines('  a\n\n \n  # b\n',-2)).toBe('a\n\n\n# b\n')
  expect(shiftLines('  a\n b\n',-2)).toBeNull()
  expect(shiftLines(' \n#x',0)).toBe(' \n#x')
})
it.each([
  ['field: 2\n \t\n # comment\r\n',' \t\n # comment\r\n'],
  ['x\n\n\n','\n\n'],['field # inline\n',''],['# only\n\r\n','# only\n\r\n'],
  ['x\n\n# unterminated','\n# unterminated'],['x # beside',''],['# only','# only'],['x\n  ',''],['x\n# before\nend\n',''],['x\t\r\n',''],
])('retains complete comment and blank lines at the end of a record only', (source,expected)=>{
  expect(bodyTail(source)).toBe(expected)
})

it('reads the actual owning key column in nested maps, even when another key at a different indent uses the same name',()=>{
  const text='books: []\nouter:\n  before: 1\n  shelf:\n     42:\n       books:\n       - id: A\n'
  const doc=parseDocument(text),path=['outer','shelf']
  expect(yamlNodeAt(doc,[])).toBe(doc.contents)
  expect(yamlKeyColumn(text,doc,['books'])).toBe(0)
  expect(yamlKeyColumn(text,doc,path)).toBe(2)
  expect(yamlKeyColumn(text,doc,[...path,'42'])).toBe(5)
  expect(yamlKeyColumn(text,doc,[...path,'missing'])).toBe(0)
  expect(yamlKeyColumn(text,doc,['books','row'])).toBe(0)
})

it('declines missing collection tokens and safely tests the final implicit key bounds', () => {
  const source='- first\n- second'
  const list=parseDocument(source).contents as YAMLSeq<Scalar|null>
  const first=list.items[0]!
  expect(yamlItemSpans(source.replace('-',' '),list)).toBeNull()
  list.items[0]=null
  expect(yamlItemSpans(source,list)).toBeNull()
  list.items[0]=first
  const missing = new Scalar('missing')
  const key=new Scalar('key')
  key.range=[0,3,3]
  expect(itemRange(new Pair(key,missing))).toEqual([0,undefined])
  const map=new YAMLMap<Scalar,Scalar>()
  map.items.push(new Pair(key,missing))
  expect(yamlItemSpans('key: missing',map)).toBeNull()
  expect(yamlKeyColumn(source,parseDocument(source),['0','id'])).toBe(0)
  const built=parseDocument('outer: {}')
  ;(built.get('outer',true) as YAMLMap).set('new child',2)
  expect(yamlKeyColumn('',built,['outer','new child'])).toBe(0)
})

it('stops the final record at its physical line when a following line belongs to another key',()=>{
  const text='books:\n  - first  # note\nother: end\n'
  const doc=parseDocument(text)
  const node=doc.get('books',true) as import('yaml').YAMLSeq<import('yaml').Scalar>
  // A programmatically constructed scalar can end at its token before the line comment.
  node.items[0].range![2]=text.indexOf('  # note')
  expect(yamlItemSpans(text,node)?.end).toBe(text.indexOf('other:'))
})
it('refuses a collection token on a line whose first non-space character is not a dash',()=>{
  const text='- x\n'
  const seq=parseDocument(text).contents
  expect(yamlItemSpans(text.replace('-','!'),seq)).toBeNull()
})
it('has column zero for a generated mapping key without concrete source ranges',()=>{
  const doc=parseDocument('outer: {}\n')
  const outer=doc.get('outer',true) as YAMLMap
  outer.items.push(new Pair(new Scalar('books'),new YAMLSeq()))
  expect(yamlKeyColumn('',doc,['outer','books'])).toBe(0)
})

describe('the pairs of a block map', () => {
  const pairs=(text:string,path:(string|number)[]=[])=>blockPairs(text,parseDocument(text).getIn(path,true))
  const shown=(text:string,path:(string|number)[]=[])=>pairs(text,path)!.map(p=>({col:p.col,lead:text.slice(p.lead,p.key),text:text.slice(p.key,p.end)}))
  it('T-U-050 each pair has its key, its column and its own text, to the end of its last line of content', () => {
    expect(shown('a: 1 # one\nb:\n  - x\n  - y\n\n# tail\n')).toEqual([{col:0,lead:'',text:'a: 1 # one'},{col:0,lead:'',text:'b:\n  - x\n  - y'}])
    expect(shown('- a: |\n    one\n\n    two\n  b:\r\n  c: "x"\r\n',[0])).toEqual([{col:2,lead:'',text:'a: |\n    one\n\n    two'},{col:2,lead:'  ',text:'b:'},{col:2,lead:'  ',text:'c: "x"'}])
    expect(shown('a: |+\n  one\n\n\nb: 2')).toEqual([{col:0,lead:'',text:'a: |+\n  one\n\n'},{col:0,lead:'',text:'b: 2'}])
    expect(shown('- - - a: 1\n      b: 2\n',[0,0,0])).toEqual([{col:6,lead:'',text:'a: 1'},{col:6,lead:'      ',text:'b: 2'}])
    expect(shown('-   a: 1\n    b: 2\n',[0]).map(p=>p.col)).toEqual([4,4])
  })
  it('T-U-050 the comment lines above a pair are its own, unless they are further in, after a blank line, or the first pair\'s', () => {
    expect(shown('# top\na: 1\n# one\n# two\nb: 2\n  # in\nc: 3\n# far\n\nd: 4\n').map(p=>p.lead)).toEqual(['','# one\n# two\n','',''])
    expect(shown('x:\n  # top\n  a: 1\n  \t# tab\n  b: 2\n # out\n  # at\n   # in\n  # last\n  c: 3 # beside\n  d: 4\n',['x']).map(p=>p.lead)).toEqual(['  ','  ','  # last\n  ','  '])
    // A line is a comment only when its first mark is #.
    expect(shown('a: "#"\nb: x # y\nc: 3\n').map(p=>p.lead)).toEqual(['','',''])
    expect(shown('a:\n  - 1 #\nb: 2\n').map(p=>p.lead)).toEqual(['',''])
    expect(shown('x:\n  a:\n    - 1 # in\n  b: 2\n',['x']).map(p=>p.lead)).toEqual(['  ','  '])
  })
  it('T-U-050 anything but a block map with its plain keys in one column has no pairs', () => {
    for(const [text,...path] of [['[a]'],['- a'],['{a: 1}'],['{}'],['1'],['? a\n: 1\n'],['? a\n'],['&k a: 1\n'],['!!str a: 1\n'],['a: 1\n? b\n: 2\n'],['a: 1\n&k b: 2\n'],['? [a]\n: 1\n'],['*x : 1'],['- &r a: 1\n',0],['x:\n  &k a: 1\n','x']] as [string,...(string|number)[]][]) expect(pairs(text,path),text).toBeNull()
    expect(blockPairs('',null)).toBeNull()
    expect(blockPairs('',new YAMLMap())).toBeNull()
  })
  it('T-U-050 keys or values with no place in the text, a tab before a key, or keys out of line have no pairs', () => {
    const at=(key:[number,number,number]|undefined,value?:[number,number,number])=>{const k=new Scalar('k'),v=new Scalar('v');k.range=key;v.range=value;return new Pair(k,v)}
    const map=(...items:Pair<Scalar,Scalar>[])=>{const m=new YAMLMap<Scalar,Scalar>();m.items.push(...items);return m}
    expect(blockPairs('k: v\n',map(at([0,1,1],[3,4,5])))).toEqual([{key:0,col:0,lead:0,end:4}])
    expect(blockPairs('k: v\n',map(at(undefined,[3,4,5])))).toBeNull()
    expect(blockPairs('k: v\n',map(at([0,1,1])))).toBeNull()
    expect(blockPairs('\tk: v\n',map(at([1,2,2],[4,5,6])))).toBeNull()
    expect(blockPairs('- \tk: v\n',map(at([3,4,4],[6,7,8])))).toBeNull()
    expect(blockPairs('k: v\n  k: v\n',map(at([0,1,1],[3,4,5]),at([7,8,8],[10,11,12])))).toBeNull()
    expect(blockPairs('k: v\n  k: v\nk: v\n',map(at([0,1,1],[3,4,5]),at([7,8,8],[10,11,12]),at([12,13,13],[15,16,17])))).toBeNull()
    // Only the first key may follow dashes, and only dashes.
    expect(blockPairs('- k: v\n- k: v\n',map(at([2,3,3],[5,6,7]),at([9,10,10],[12,13,14])))).toBeNull()
    expect(blockPairs('-x- k: v\n',map(at([4,5,5],[7,8,9])))).toBeNull()
    expect(blockPairs('-- k: v\n',map(at([3,4,4],[6,7,8])))).toBeNull()
    expect(blockPairs('- -k: v\n',map(at([3,4,4],[6,7,8])))).toBeNull()
    const complex=new Pair(new YAMLSeq(),new Scalar(1)) as unknown as Pair<Scalar,Scalar>
    ;(complex.key as unknown as YAMLSeq).range=[0,1,1]
    expect(blockPairs('k: v\n',map(complex))).toBeNull()
  })
  it('T-U-050 the first key at the very start of the text', () => {
    expect(pairs('a: 1')).toEqual([{key:0,col:0,lead:0,end:4}])
    expect(pairs('\na: 1\n#c\nb: 2\n')).toEqual([{key:1,col:0,lead:1,end:5},{key:9,col:0,lead:6,end:13}])
  })
})

describe('the blank and comment lines after an item', () => {
  const tails=(text:string)=>{const spans=yamlItemSpans(text,parseDocument(text,{keepSourceTokens:true}).contents)!;return spans.starts.map((_,i)=>itemTail(spans,text,i))}
  it.each([
    ['- a: 1 # beside\n  # after\n\n- a: 2\n',['  # after\n\n','']],
    ['- a: |\n    x\n    # y\n\n# c\n- b: 2 # z\n',['\n','']],
    ['- a: |+\n    x\n\n- b\n',['','']],
    ["- 'x\n\n  # y'\n  # c\n- [p,\n  # in\n  q] # at\n  # d\n- z",['  # c\n','  # d\n','']],
    ['- a:\n  # c\n- b: 1\n  c:\n  # d\n- e\n',['  # c\n','  # d\n','']],
    ['- - x\n  -\n  # c\n-\n  # d\n- {} # e\n  # f\n- y\n',['  # c\n','  # d\n','  # f\n','']],
    ['a:\n  b: |\n    x\n    # y\n  # c\nd: {e: 1}\n  # f\ng: 1\n',['  # c\n','  # f\n','']],
    ['- ? |\n    a\n    # b\n  # c\n- d\n',['  # c\n','']],
  ])('T-U-050 %j', (text, expected) => expect(tails(text)).toEqual(expected))
  it('T-U-050 a value with no place in the text: everything after the item\'s first line that is blank or a comment', () => {
    const text='- a: 1\n  # c\n- b\n', doc=parseDocument(text,{keepSourceTokens:true}), list=doc.contents as YAMLSeq<YAMLMap>
    list.items[0].items.push(doc.createPair('z',2))
    const spans=yamlItemSpans(text,list)!
    expect(spans.ends).toEqual([text.indexOf('  # c'),text.length])
    expect(itemTail(spans,text,0)).toBe('  # c\n')
  })
  it('T-U-050 an alias is its own text', () => expect(tails('- &a x\n  # c\n- *a # d\n  # e\n- y\n')).toEqual(['  # c\n','  # e\n','']))
})
