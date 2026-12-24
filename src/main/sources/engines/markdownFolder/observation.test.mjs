import { Buffer } from 'node:buffer'
import {sourceText} from '../../fileSafety'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {lstatSync,mkdirSync,mkdtempSync,realpathSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {observeShownSource,observeSourcePath,readMarkdownFolder} from '../../folderObservation'

const readState=vi.hoisted(()=>({fail:'',relocate:'',order:'',wide:''}))
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal()
  return {
    ...fs,
    readdirSync(path, opts) {
      const entries = fs.readdirSync(path, opts)
      return path === readState.order ? entries.reverse() : entries
    },
    statSync(path, opts) {
      const st = fs.statSync(path, opts)
      if (path === readState.wide && opts?.bigint) {
        return Object.assign(st, { ino: 18446744073709551557n, dev: 9007199254741009n })
      }
      return st
    },
  }
})
vi.mock('../../fileSafety',async(importOriginal)=>{
  const actual=await importOriginal()
  return {...actual,readOnce(path){
    if(path===readState.fail)throw Error('desktop read refused')
    const result=actual.readOnce(path)
    if(path===readState.relocate)return {...result,path:path+'.moved'}
    return result
  }}
})
let root
beforeEach(()=>{root=realpathSync(mkdtempSync(join(tmpdir(),'observe-notes-')));readState.fail='';readState.relocate='';readState.order='';readState.wide=''})
afterEach(()=>rmSync(root,{recursive:true,force:true}))
const sha=s=>createHash('sha256').update(s).digest('hex')
it('hashes each ordered filename and byte fingerprint with unambiguous separators, and ignores subfolders and non-notes',()=>{
  const actual=[['A.MD','one'],['a.md2','ignored suffix'],['B.md','three'],['1md','ignored dot']];for(const [name,text] of actual)writeFileSync(join(root,name),text)
  mkdirSync(join(root,'nested.md'));writeFileSync(join(root,'nested.md','invisible.md'),'ignored inside folder')
  const seen=observeSourcePath(root),st=statSync(root,{bigint:true})
  const files=[{name:'A.MD',path:join(root,'A.MD'),bytes:Buffer.from('one'),fp:sha('one')},{name:'B.md',path:join(root,'B.md'),bytes:Buffer.from('three'),fp:sha('three')}]
  expect(seen).toEqual({path:root,fileId:{device:String(st.dev),inode:String(st.ino)},files,fp:sha(files.map(f=>f.name+'\0'+f.fp+'\0').join(''))})
  expect(observeSourcePath(join(root,'A.MD'))).toMatchObject({path:join(root,'A.MD'),fp:sha('one'),bytes:Buffer.from('one')})
  expect(()=>readMarkdownFolder(join(root,'A.MD'))).toThrow(expect.objectContaining({code:'contract',message:sourceText({key:'sources:formats.chooseFolder'}),ref:{key:'sources:formats.chooseFolder'}}))
})
it('unreadable and nonregular children are distinguished from ordinary files without following them',()=>{
  const good=join(root,'read.md');writeFileSync(good,'plain')
  const link=join(root,'linked.md');symlinkSync(good,link)
  const moved=join(root,'moved.md');writeFileSync(moved,'old');readState.relocate=moved
  const denied=join(root,'denied.md');writeFileSync(denied,'file');readState.fail=denied
  const identity=(p,prefix)=>{const st=lstatSync(p,{bigint:true});return prefix+':'+st.ino+':'+st.ctimeNs}
  expect(readMarkdownFolder(root).files).toEqual([
    {name:'denied.md',path:denied,fp:identity(denied,'unreadable'),issue:sourceText({key:'sources:folder.unreadable',params:{reason:'Error: desktop read refused'}})},
    {name:'linked.md',path:link,fp:identity(link,'link'),issue:sourceText({key:'sources:folder.linkEntry'})},
    {name:'moved.md',path:moved,fp:identity(moved,'unreadable'),issue:sourceText({key:'sources:folder.unreadable',params:{reason:'Error: '+sourceText({key:'sources:folder.becameLink'})}})},
    {name:'read.md',path:good,fp:sha('plain'),bytes:Buffer.from('plain')}
  ])
})

it('retains the full filesystem identity and orders children independently of directory enumeration order', () => {
  readState.order = root
  readState.wide = root
  for (const name of ['three.md','One.md','two.md','É.md','10.md']) writeFileSync(join(root,name),name)
  const seen = readMarkdownFolder(root)
  expect(seen.fileId).toEqual({device:'9007199254741009',inode:'18446744073709551557'})
  expect(seen.files.map(f=>f.name)).toEqual(['10.md','One.md','three.md','two.md','É.md'])
  expect(observeShownSource(root)).toEqual({path:seen.path,fp:seen.fp,fileId:seen.fileId})
})
