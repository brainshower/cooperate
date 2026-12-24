// Prepare a new editable package beside the old one. The normal extension installer owns approval and numbering.
// What the new versions are built from is beside this file: each extension's folder holds its POC 2
// declaration (extension.json), actions, skills, sources and test data, copied from the frozen POC.
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const templates = dirname(fileURLToPath(import.meta.url))
const text = (path) => readFile(path, 'utf8')
const read = async path => JSON.parse(await text(path))
const object = (of, meaning) => ({ type: 'record', of, meaning })
const notes = { type: 'record', in: 'note', required: true, meaning: 'The note on this board' }
function replaceOnce(text, before, after) {
  if (!text.includes(before) || text.indexOf(before) !== text.lastIndexOf(before)) throw Error('The editable panel has changed at '+before.slice(0,50)+'. Preserve its changes before upgrading.')
  return text.replace(before, after)
}
function action(title, description, access, uses, inputs, returns, examples) {
  return { title, description, access, uses: [uses], inputs, returns, examples }
}
const example = (meaning, input, then) => ({meaning, input, then})
async function sticky(folder, manifest, old, original) {
  manifest.actions = original.actions
  manifest.skills = original.skills
  await cp(join(templates,'sticky-board/skills'),join(folder,'skills'),{recursive:true})
  await cp(join(templates,'sticky-board/test-records'), join(folder,'test-records'), {recursive:true})
  const id = 'note_b2c3d4'
  const record = object('note','The note and its content')
  const {color,x,y} = manifest.actions['add-note'].inputs
  manifest.actions['start-note'] = action('Start a blank note','Create a blank draft at the chosen position on the board.','write','note',
    {color,x,y},record,[example('Start a yellow draft',{color:'yellow'},[{added:{color:'yellow'},in:'note'}])])
  manifest.actions['read-note'] = action('Read note','Read the whole note, including its Markdown body.','read','note',{note: notes},record,
    [example('Read a note',{note:id},[{value:{id}}])])
  manifest.actions['change-note'] = action('Change note','Change the contents, colour, placement or size of a note. Clear a size to restore its default.','write','note',
    {note:notes, fields:{type:'object',meaning:'The note fields to change',fields:Object.fromEntries(Object.entries(manifest.data.recordKinds.note.fields).map(([k,v])=>[k,{...v,required:false}]))},
      text:{type:'markdown',meaning:'Updated note text'}},record,[example('Change the note colour',{note:id,fields:{color:'red'}},[{record:id,fields:{color:'red'}}])])
  let actions = await text(join(templates,'sticky-board/actions.mjs'))
  actions = actions.replace('../../kit/actions.mjs','cooperate').replace('export default {',`const boardActions = {
  'start-note'(input, context) { return boardActions['add-note']({...input,text:''},context) },
  'read-note'({note: id}, {note}) { return {result: find(note.read(), id)} },
  'change-note'({note:id,fields={},text}, {note}) {
    find(note.read(),id)
    return {plan:{note:[{op:'set',id,fields,...(text !== undefined && {body:text})}]},result:{id}}
  },`)
  await writeFile(join(folder,'actions.mjs'),actions+'\nexport default boardActions\n')
  await cp(join(templates,'sticky-board/panel-data.js'),join(folder,'data.js'))
  const board = await text(join(old,'Board.jsx'))
  const addNoteControl = '{!locked && (\n          <Button onClick={() => addNote()}'
  const refresh = '<Button onClick={() => window.cooperate.actions.refresh().then(loadAll)} variant="ghost" size="sm">Refresh</Button>'
  await writeFile(join(folder,'Board.jsx'), replaceOnce(board,addNoteControl,refresh + '\n        ' + addNoteControl))
}
async function mermaid(folder,manifest,old) {
  const result = object('chart','The chart')
  const id = 'chart_5d21a7', source = 'flowchart LR\nA --> B'
  manifest.actions = {
    'show-chart':action('Show chart','Read the Mermaid source and the elements the user selected.','read','chart',{},
      {type:'records',of:'chart',meaning:'The chart for this diagram'},[example('Read the diagram',{},[{result:[id]}])]),
    'set-source':action('Set source','Create the chart or replace its source. Each item holds one chart.','write','chart',
      {source:{type:'text',required:true,meaning:'Mermaid source without code fences'}}, result,[example('Update the diagram',{source},[{value:{source}}])]),
    'select-elements':action('Select elements','Highlight Mermaid node IDs or edges. An empty selection clears the highlight.','write','chart',
      {selected:{type:'list',of:'text',required:true,meaning:'Selected elements formatted as id | visible label'}},result,
      [example('Highlight A',{selected:['A | Start']},[{record:id,fields:{selected:['A | Start']}}])]),
  }
  await cp(join(templates,'mermaid-viewer/actions.mjs'),join(folder,'actions.mjs'))
  await cp(join(old,'sample/records'),join(folder,'test-records'),{recursive:true})
  const panel=await text(join(old,'main.jsx'))
  const start=panel.indexOf('  const r = await cate.data[cmd](args)')
  if(start<0)throw Error('Mermaid Viewer has a different data adapter.')
  const mapped=replaceOnce(panel,'  const r = await cate.data[cmd](args)',`  let r
  if(cmd === 'records' || cmd === 'read') {
    r = await cate.actions.call('show-chart')
    if(r.ok) return cmd === 'records' ? {records:r.result} : {record:r.result.find(row=>row.id===args.record)}
  } else r = args.body !== undefined ? await cate.actions.call('set-source',{source:args.body}) : await cate.actions.call('select-elements',{selected:args.set?.selected ?? []})`)
  await writeFile(join(folder,'main.jsx'),replaceOnce(mapped,'render(<Panel />)','render(<div className="flex h-screen flex-col"><Button className="self-end" size="sm" variant="ghost" onClick={() => cate.actions.refresh()}>Refresh</Button><div className="min-h-0 flex-1 overflow-hidden"><Panel /></div></div>)'))
}
async function deck(folder,manifest,old,original) {
  // Keep the old owned deck record and attachment format intact. Give the document a distinct source ID.
  const source='presentation'
  manifest.cateApi=manifest.cateApi.filter(scope => !['workspace.read','files.drop'].includes(scope))
  // Until the user locates the original, an old show's attached deck stands in for it (Matt, 2026-11-26).
  manifest.sources={[source]:{...original.sources.deck,standIn:{record:'deck',file:'pptx',original:'source'}}}
  manifest.actions=JSON.parse(JSON.stringify(original.actions).replaceAll('"deck"', '"presentation"'))
  manifest.actions['present-deck']=action('Present deck','Read the current presentation, including its slides and embedded media.','read',source,{},object(source,'The presentation'),
    [example('Open the presentation',{},[{value:{}}])])
  manifest.howTo='Connect a PowerPoint deck. Use the slide controls to present and Refresh to re-read it.'
  const from=join(templates,'deck-presenter')
  let actions=(await text(join(from,'actions.mjs'))).replace('../../kit/actions.mjs','cooperate').replaceAll('{ deck }','{ presentation: deck }')
  actions=actions.replace('export default {',`export default {
  async 'present-deck'(_, {presentation}) { return {result: await presentation.document()} },`)
  await writeFile(join(folder,'actions.mjs'),actions)
  await cp(join(from,'sources'),join(folder,'sources'),{recursive:true})
  await mkdir(join(folder,'lib'))
  for(const file of ['pptx.js','zip.js']) await cp(join(old,file),join(folder,'lib',file))
  const parser=join(folder,manifest.sources[source].contract)
  await writeFile(parser,(await text(parser)).replace('export const parse = parsePptx',`export async function parse(bytes) {
  const deck = await parsePptx(bytes)
  for (const media of Object.values(deck.media)) media.bytes = Array.from(new Uint8Array(media.bytes))
  return deck
}`))
  await mkdir(join(folder,'test-files'))
  for(const f of ['review.pptx','review-edited.pptx','not-a-deck.pptx']) await cp(join(templates,'deck-presenter/test-files',f),join(folder,'test-files',f))
  await cp(join(templates,'deck-presenter/Show.jsx'),join(folder,'main.jsx'))
}
export async function prepare(old, destination) {
  const manifest=await read(join(old,'manifest.json'))
  const build={'sticky-board':sticky,'mermaid-viewer':mermaid,'deck-presenter':deck}[manifest.id]
  if(!build || !manifest.guide)throw Error('Choose an original Sticky Board, Mermaid Viewer or Deck Presenter package.')
  if(await stat(destination).then(()=>true,err=>{if(err.code!=='ENOENT')throw err;return false}))throw Error('Choose an unused destination folder.')
  const temp=await mkdtemp(join(dirname(destination),'.extension-upgrade-'))
  try {
    await cp(old,temp,{recursive:true})
    const original=manifest.id==='mermaid-viewer'?{}:await read(join(templates,manifest.id,'extension.json'))
    await build(temp,manifest,old,original)
    await rm(join(temp,manifest.guide))
    delete manifest.guide
    manifest.version++
    await writeFile(join(temp,'manifest.json'),JSON.stringify(manifest,null,2)+'\n')
    await rename(temp,destination)
  } finally { await rm(temp,{recursive:true,force:true}) }
}
if(process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [old,destination]=process.argv.slice(2)
  if(!old||!destination)throw Error('Provide the old editable package and a new package folder.')
  await prepare(resolve(old),resolve(destination))
}
