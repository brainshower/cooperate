// These cases exercise the original connector's published row and error contract.
// referenceResults.json was read from the unmodified kit/json/json-connector.mjs.
const fields = { id:{type:'text'}, name:{type:'text'}, amount:{type:'number'}, flag:{type:'yesno'}, due:{type:'date'}, tags:{type:'list'} }
const base={records:'rows',identifier:'id',fields}
export const probes=[]
function append(name,format,over,text,operation,argument,options){
  probes.push({name:name+' ('+format+')',contract:{...base,format,...over},text,operation,argument,options})
}
for (const format of ['json','yaml']) {
  const input=format==='json'?'{"rows":[{"id":"a","name":"First"},{"id":"b","name":"Second"}]}':'rows:\n  - id: a\n    name: First\n  - id: b\n    name: Second\n'
  const positive=(name,extra,text,operation,argument,options)=>append(name,format,extra,text,operation,argument,options)
  for(const [title,change] of [
    ['absent identifier',{id:'missing'}],['clear identifier',{id:'a',fields:{id:'  '}}],['duplicate identifier',{id:'a',fields:{id:'B'}}],
    ['wrong scalar object',{id:'a',fields:{name:{nested:true}}}],['wrong boolean array',{id:'a',fields:{flag:[]}}],
    ['wrong number object',{id:'a',fields:{amount:{}}}],['nonfinite scalar',{id:'a',fields:{amount:NaN}}],
    ['nonfinite list',{id:'a',fields:{tags:[2,-Infinity]}}],['nested list',{id:'a',fields:{tags:[['nested']]}}],
    ['unknown field',{id:'a',fields:{wrong:5}}],['row and id',{id:'a',row:0,fields:{}}],
    ['no selector',{fields:{}}],['out of range',{row:9}],['named row',{row:'named'}],['negative row',{row:-1}],
    ['fractional row',{row:1.3}],['healthy row',{row:0}],['wrong fields',{id:'a',fields:false}],
  ])positive('plan '+title,{},input,'prepare',[{op:'set',...change}])
  for(const [title,plan] of [
    ['nonlist',false],['null',null],['object',{}],['string','set'],['no operation',[{}]],['string step',['remove']],
    ['null step',[null]],['nested plan',[[1]]],['new with row',[{op:'add',row:1,fields:{}}]],['new without fields',[{op:'add'}]],
    ['new without id',[{op:'add',fields:{name:'third'}}]],['duplicate addition',[{op:'add',fields:{id:' A '}}]],
    ['step numbering',[{op:'remove',id:'b'},{op:'wrong'}]],['second remove',[{op:'remove',id:'a'},{op:'remove',id:'a'}]],
  ])positive('plan '+title,{},input,'prepare',plan)
  positive('invalid today',{},input,'prepare',[{op:'set',id:'a',fields:{name:'A'}}],{today:'2024-02-30'})
  positive('invalid timestamp as today',{},input,'prepare',[{op:'set',id:'a',fields:{name:'A'}}],{today:'2024-02-29T10:20:00Z'})
  for(const [label,text,extra] of [
    ['empty','   \n',{}],['missing list','{}',{}],['expected array','{"rows":{}}',{}],
    ['expected keyed object','{"rows":[]}',{keyedBy:'id'}],['root array where object expected','[]',{}],
    ['top-level list missing','{}',{records:''}],['keyed top-level object missing','[]',{records:'',keyedBy:'id'}],
    ['file version wrong',input,{check:{path:'meta.version',equals:2}}],
    ['two file checks wrong',input,{check:[{path:'version',equals:2},{path:'meta.ready',equals:false}]}],
  ])positive('read '+label,extra,text,'read')
  for(const text of ['{}','false','null','"value"','43','[]','{"foo":false}']){
    positive('not a record '+text,{},'{"rows":['+text+']}','inspect')
  }
  positive('duplicate groups',{},'{"rows":[{"id":"a","name":"one"},{"id":"a","name":"two"},{},{"id":null}]}','inspect')
  positive('field outside file check',{
    fileFields:{modified:{path:'meta.when',type:'date'},count:{path:'count',type:'number'},raw:{path:'version'},version:{path:'version',equals:3}},
    check:{path:'label',equals:'current'},
  },'{"rows":[],"meta":{"when":"yesterday"},"count":true,"version":12,"label":"old"}','check')
  for (const [name,token] of [['too large','99999999999999999999'],['too precise','0.123456789012345678901'],['tiny precision','3.127126765123456789e-35'],['negative large','-9007199254740993']]) {
    const configured={id:{type:'text'},num:{path:'value',type:'number'},text:{path:'value',type:'text'},choice:{path:'value',type:'choice',allowed:['one','two']},date:{path:'value',type:'date'},list:{path:'value',type:'list'},boolean:{path:'value',type:'yesno'},nums:{path:'array',type:'list',of:'number'},strings:{path:'array',type:'list',of:'text'}}
    positive('numeric precision '+name,{fields:configured},'{"rows":[{"id":"source","value":'+token+',"array":['+token+']}]}' ,'inspect')
  }
  const numbers=['-0','0e-2','1e-7','1.5e+26','1.125e-15','-2.718281828459045','0.0005','1.005','1e+21']
  positive('exact exponent and rounding',{fields:{id:{type:'text'},amount:{type:'number',decimals:2}}},'{"rows":['+numbers.map((n,i)=>'{"id":"r'+i+'","amount":'+n+'}').join(',')+']}','inspect')
  const dates=['2024-02-29','2023-02-29','2026-00-20','2026-12-00','2026-12-32','2026-13-01','2026-05-25T12:00:00Z','2026-05-25T12:00:00+03:00','2026-05-25T12:00:00-0300','2026-05-25T12:00:00.123','x2026-01-01','2026-01-01Z']
  positive('calendar and timezone dates',{fields:{id:{type:'text'},day:{type:'date'}}},JSON.stringify({rows:dates.map((day,i)=>({id:'r'+i,day}))}),'inspect')
}
for(const [name,text] of [
  ['forward alias','rows: [*later]\nlate: &later {id: a}'],
  ['recursive alias','rows: &loop [*loop]'],
  ['bad merge map','rows: [{id: a, <<: 3}]'],
  ['two merge maps','v: &v {name: first, amount: 2}\nw: &w {name: second, flag: true}\nrows:\n  - {id: a, <<: [*v, *w]}\n  - {id: b, name: explicit, <<: [*w, *v]}\n'],
  ['exact date timestamps','%YAML 1.1\n---\nrows: [{id: a, due: 2024-02-29}, {id: b, due: 2024-02-29T14:20:00Z}]'],
  ['complex YAML keys','rows: [{id: a, ? [one, two]: name, 9007199254740993123: true}]'],
  ['duplicate paths','rows: [{id: a, nested: [{name: A, name: B}], name: C, name: D}]\nother: [{key: A, key: B}]'],
  ['repeated documents','rows: []\n---\nrows: []\n'],
])append('YAML '+name,'yaml',{},text,'inspect')
export async function capture(engine,probe) {
  try{
    if(probe.operation==='inspect')return {read:engine.read(),problems:engine.check(),snapshot:engine.snapshot()}
    if(probe.operation==='prepare'){
      const normalized=await engine.prepare(probe.argument,probe.options)
      const changed=normalized.changed
      normalized.discard()
      return {changed}
    }
    return engine[probe.operation]()
  } catch(error){return {error:{code:error.code,message:error.message,...(error.details!==undefined?{details:error.details}:{})}}}
}
