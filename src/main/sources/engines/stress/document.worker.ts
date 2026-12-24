import assert from 'node:assert/strict'
import {copyFileSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import process from 'node:process'
import {installedDocument} from '../document/installedDocument'
import type {CaseResult,CorpusEntry} from './shared.corpus'

async function exercise({entry,fixture,scratch}:{entry:CorpusEntry;fixture:string;scratch:string}):Promise<CaseResult>{
  const poc=resolve('src/test/fixtures/connector-reference/extensions/deck-presenter')
  const path=join(scratch,entry.name)
  if(fixture)copyFileSync(fixture,path)
  else if(entry.generated==='large')copyFileSync(resolve('src/main/sources/engines/fixtures/document/large.pptx'),path)
  else if(entry.generated==='malformed')writeFileSync(path,Buffer.from([0x50,0x4b,0,12,4]))
  else if(entry.generated==='markdown')writeFileSync(path,'# Fixture\n'+('Synthetic data.\r\n').repeat(12_000))
  else writeFileSync(path,'')
  const before=readFileSync(path)
  let dir=poc,module='sources/deck.mjs'
  if(path.endsWith('.docx')){
    dir=scratch;module='word.mjs'
    copyFileSync(join(poc,'lib/zip.js'),join(scratch,'zip.js'))
    writeFileSync(join(dir,module),`import {readZip} from './zip.js'
    export async function parse(bytes){const z=readZip(bytes),body=await z.text('word/document.xml');if(!body)throw Error('Missing document');return {paragraphs:(body.match(/<w:p[ >]/g)??[]).length}}
    export const contract={format:'docx',summarize:doc=>doc}`)
  } else if(path.endsWith('.md')){
    dir=scratch;module='markdown.mjs'
    writeFileSync(join(dir,module),entry.generated==='loop'?"export function parse(){while(true){}};export const contract={format:'md',summarize:d=>d}":
      "export function parse(bytes){return {characters:new TextDecoder().decode(bytes).length}};export const contract={format:'md',summarize:d=>d}")
  }
  const engine=installedDocument(dir,module,path,entry.generated==='loop'?250:15_000)
  assert.throws(()=>engine.prepare(),{code:'read-only'});assert.throws(()=>engine.write(),{code:'read-only'})
  if(entry.refusal){
    await assert.rejects(engine.read(),{code:'contract'})
    assert.deepEqual(readFileSync(path),before)
    return {status:'refused',reason:'contract'}
  }
  const [row]=await engine.read()
  assert.equal(row.id,entry.name)
  if(path.endsWith('.pptx'))assert.ok(Number(row.fields.slides)>0)
  if(path.endsWith('.docx'))assert.ok(Number(row.fields.paragraphs)>0)
  if(path.endsWith('.md'))assert.equal(row.fields.characters,before.toString().length)
  assert.deepEqual(await engine.discover(),row.fields)
  assert.deepEqual(readFileSync(path),before)
  return {status:'working'}
}
exercise(JSON.parse(readFileSync(0,'utf8'))).then(result=>process.stdout.write(JSON.stringify(result))).catch(error=>{process.stderr.write(String(error));process.exitCode=1})
