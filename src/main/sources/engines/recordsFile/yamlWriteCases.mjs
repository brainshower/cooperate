// The checked-in record and file preimages exercise both block and flow YAML. Compare
// the production writer with the original POC's exact bytes and rejection details.
const fields = {id:{type:'text',required:true}, name:{type:'text'}, tags:{type:'list',of:'text'}, authors:{type:'list',of:'text',path:'credits[].person'}, day:{type:'date'}, amount:{type:'number'}, flag:{type:'yesno',values:['yes','no']}}
export const yamlWriteCases=[]
function add(name,text,plan,over={}) {
  yamlWriteCases.push({name,text,plan,contract:{format:'yaml',records:'books',identifier:'id',fields,...over}})
}
const set=(id,fields)=>[{op:'set',id,fields}]
const remove=(id)=>[{op:'remove',id}]
const insert=fields=>[{op:'add',fields}]
const block='meta:\n  updated: "2020-05-01" # timestamp\nbooks:\n    # About the first\n    - id: a\n      name: First # inline\n      tags: [one, two, one]\n      credits:\n        - person: Vera\n          part: cover\n        - person: Maya\n          part: editor\n        - person: Vera\n          part: text\n      day: 2024-01-01\n      flag: yes\n      amount: 1.20\n\n    # About the second\n    - id: b\n      name: Second\n      tags: []\nend: unchanged\n'
for(const [label,plan] of [
  ['remove first',remove('a')],['remove last',remove('b')],['remove all',[...remove('a'),...remove('b')]],
  ['append record',insert({id:'added',name:'001',tags:['yes','no'],authors:['Vera']})],
  ['rename id',set('b',{id:'éé'})],['change list order',set('a',{tags:['one','one','new','two']})],
  ['edit list of records',set('a',{authors:['Vera','Vera','Ari','Maya']})],['clear list',set('a',{authors:[]})],
  ['delete named fields',set('a',{name:null,authors:null})],['precision and word forms',set('a',{flag:false,amount:3.5,day:'2026-01-02'})],
  ['multiline body',set('a',{name:'next\nline\n'})],['multiple changes',[...set('a',{name:'A'}),...remove('b'),...insert({id:'c',name:'C'}),...set('c',{name:'Changed C'})]],
  ['no field changes',set('a',{})],
]){
  add('block: '+label,block,plan)
  add('crlf and implicit date: '+label,'\uFEFF'+block.replace(/\n/g,'\r\n'),plan,{fileFields:{updated:{path:'meta.updated',onWrite:'today',type:'date'}}})
}
for(const [label,input] of [
  ['inline','books: [{id: a, name: First}, {id: b, name: Second}] # packaged\n'],
  ['flow compact','books: [{id: a,name: First},{id: b,name: Second}]\n'],
  ['aligned','books:\n- id: a\n  name: First\n- id: b\n  name: Second'],
  ['inside root flow','{books: [{id: a, name: First},{id: b, name: Second}]}\n'],
  ['indented scalars','books:\n   - id: a\n     name: |\n       First\n   - id: b\n     name: >\n       Second\n'],
  ['typed timestamp','%YAML 1.1\n---\nbooks:\n  - id: a\n    day: !!timestamp 2024-05-06\n    name: "yes"\n  - id: b\n    name: b\n'],
]) {
  for(const [op,plan] of [['set',set('a',{name:'new value'})],['remove',remove('a')],['add',insert({id:'new',name:'TRUE'})],['date',set('a',{day:'2026-04-02'})]])add(label+' '+op,input,plan)
}
const keyed='books:\n  # a begins\n  a:\n    name: First\n    tags: [a, b]\n  # b begins\n  b:\n    name: Second\n'
for(const [label,plan] of [['rename',set('a',{id:'z'})],['edit',set('b',{name:'done'})],['remove',remove('a')],['add',insert({id:'No',name:'Off'})],['missing keyed id',set('a',{id:null})]])add('keyed '+label,keyed,plan,{keyedBy:'id'})
const merged='other: &data\n  name: Other\n  tags: [one, two]\nbooks:\n  - id: a\n    <<: *data\n  - id: b\n    name: original\n'
for(const [label,plan] of [['override',set('a',{name:'own'})],['preserve inherited',set('a',{name:'Other'})],['remove inherited',set('a',{name:null})],['override array',set('a',{tags:['three']})],['remove',remove('a')]])add('merge '+label,merged,plan)
for(const [label,text,plan] of [
 ['forward use','books:\n  - id: a\n    name: &name hello\n  - id: b\n    name: *name\n',set('a',{name:'new'})],
 ['alias value','books:\n  - id: a\n    name: &name hello\n  - id: b\n    name: *name\n',set('b',{name:'new'})],
 ['aliased container','src: &s [{id: a, name: A}]\nbooks: *s\n',set('a',{name:'new'})],
 ['aliased row','books: [&row {id: a, name: A}]\nexternal: *row\n',remove('a')],
 ['unused anchor','books: [&row {id: a, name: A}]\n',set('a',{name:'new'})],
 ['alias in list','books: [{id: a, tags: [&t red, blue]}, {id: b, name: *t}]\n',set('a',{tags:['blue']})],
])add(label,text,plan)

// YAML readers disagree over implicit types. Retain a producer's own scalar style
// when it already uses that style for the same kind, and avoid ambiguous new text.
for(const [style,original] of [
  ['plain word','Tea'], ['quoted word','"Tea"'], ['plain yes','yes'], ['quoted yes',"'yes'"],
  ['plain date','2024-02-29'], ['quoted date','"2024-02-29"'], ['numeric field','42'],
]){
  for(const value of ['YES','Off','other','2026-01-01','0017','3:30','<<','=','.nan','3e+05','not\none'])
    add('scalar '+style+' to '+JSON.stringify(value),'books:\n  - id: a\n    name: '+original+'\n  - id: z\n    name: End\n',set('a',{name:value}))
}
for(const [style,first] of [['plain yes','yes'],['plain date','2024-01-01'],['plain text','first'],['quoted date','"2024-01-01"']]){
  add('new scalar honors '+style,'books:\n  - id: a\n    name: '+first+'\n',insert({id:'b',name:style.includes('date')?'2026-01-01':'no'}))
}
for(const [label,src,plan,over] of [
  ['alias path replacement','books: [{id: a, tags: &tags [x,y]},{id: b, tags: *tags}]\n',set('b',{tags:['p','q']}),{}],
  ['guard an anchored key','books:\n  &n alpha: {name: First}\n  beta: {name: *n}\n',set('alpha',{id:'other'}),{keyedBy:'id'}],
  ['scalar date in file metadata','%YAML 1.1\n---\nwhen: 2024-01-02\nbooks:\n  - id: a\n    name: First\n',set('a',{name:'B'}),{fileFields:{day:{path:'when',type:'date',onWrite:'today'}}}],
  ['replace a nested absent metadata map','meta: {}\nbooks:\n- id: a\n  name: First',set('a',{name:'B'}),{fileFields:{day:{path:'meta.time.day',type:'date',onWrite:'today'}}}],
  ['a nonobject in the nested path','books: [{id: a, address: 98}]\n',set('a',{city:'A'}),{fields:{...fields,city:{type:'text',path:'address.city'}}}],
  ['delete an explicit merge override','base: &defaults {name: Default}\nbooks: [{id: a, <<: *defaults, name: Override}]\n',set('a',{name:null}),{}],
  ['outside alias invalid after reordering','books: [{id: a, tags: [&x red, blue]}]\nlater: *x\n',set('a',{tags:['blue']}),{}],
  ['add nested keys to a null block','books:\n- id: a\n  address:\n',set('a',{city:'Added'}),{fields:{...fields,city:{type:'text',path:'address.city'}}}],
  ['whole YAML mapping with newline-separated rows','books:\n  a: null\n  b: { name: B }\n',remove('a'),{keyedBy:'id'}],
])add(label,src,plan,over)
const sharedContainer='books: &rows\n  - id: a\n    name: First\n  - id: b\n    name: Second\narchive: *rows\n'
for(const [name,plan] of [
  ['remove',remove('a')],['insert',insert({id:'z',name:'Z'})],['edit second',set('b',{name:'B'})],
  ['same size remove and append',[...remove('a'),...insert({id:'c',name:'Added'})]],['identical update',set('b',{name:'Second'})]
])add('whole container anchor '+name,sharedContainer,plan)
const references='books:\n  - id: a\n    tags: [&a red, blue, &b green]\n  - id: b\n    name: *a\nnotes: [*b]\n'
for(const [name,tags] of [
  ['different first',['new','blue','green']],['remove last',['red','blue']],['new middle',['red','indigo','green']],['reorder matched tags',['green','blue','red']],
  ['repeat only unshared tag',['red','blue','blue','green']],['only new tags',['new']]
])add('anchored list '+name,references,set('a',{tags}))
const precision='books:\n  - id: a\n    credits:\n      - person: A\n        isbn: 9007199254740993\n      - person: B\n        cost: 1.9000000000000000001\n  - id: b\n    name: End\n'
add('nested huge values keep original lexemes when a mapped list is reordered',precision,set('a',{authors:['B','New','A']}))
for(const input of [
  'meta: &day 2024-01-01\nbooks: [{id: a, name: First}]\nlater: *day\n',
  '%YAML 1.1\n---\nbooks: [{id: a, name: First}]\nmeta: 2024-01-01\n',
  'before: keep\nbooks: [{id: a, name: First}]\nmeta: "old"\n',
  'books:\n  - id: a\n    name: First\nmeta: 2020-01-01\n'
])add('metadata '+JSON.stringify(input),input,set('a',{name:'updated'}),{fileFields:{stamp:{path:'meta',type:'date',onWrite:'today'}}})

// REQ-018 preserves compact separators the earlier Document serializer expanded.
// These exact expectations start from fixture bytes and change the user's selected region.
export const surgicalExpectations = new Map()
for(const {name,text} of yamlWriteCases) {
  if(name==='block: remove all' || name==='crlf and implicit date: remove all') {
    const eol=text.includes('\r\n')?'\r\n':'\n'
    const updated=name.startsWith('crlf')?text.replace('2020-05-01','2026-11-26'):text
    surgicalExpectations.set(name,updated.slice(0,updated.indexOf('    - id: a'))+'    []'+eol+updated.slice(updated.indexOf('end: unchanged')))
  }
  // A block scalar the plan doesn't change keeps the file's indentation for it.
  if(name==='indented scalars date')surgicalExpectations.set(name,text.replace('       First\n','       First\n     day: "2026-04-02"\n'))
  if(name==='alias path replacement')surgicalExpectations.set(name,text.replace('tags: *tags','tags: [p, q]'))
  if(!name.startsWith('flow compact ')&&!name.startsWith('inside root flow '))continue
  const first=name.startsWith('flow compact ')?'{id: a,name: First}':'{id: a, name: First}'
  const second=name.startsWith('flow compact ')?'{id: b,name: Second}':'{id: b, name: Second}'
  const comma=first.includes(', ')?', ':','
  if(name.endsWith(' set'))surgicalExpectations.set(name,text.replace('First','new value'))
  if(name.endsWith(' remove'))surgicalExpectations.set(name,text.replace(first+',',''))
  if(name.endsWith(' date'))surgicalExpectations.set(name,text.replace(first,first.slice(0,-1)+comma+'day: "2026-04-02"}'))
  if(name.endsWith(' add'))surgicalExpectations.set(name,text.replace(second,second+',{id: new, name: "TRUE"}'))
}
