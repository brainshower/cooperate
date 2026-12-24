import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { desktopTrashOperations, restoreTrash, returnToTrash } from './trash'
import { readOnce, SourceError } from '../../fileSafety'
import { englishT } from '../../../../shared/i18n'

const runtime = vi.hoisted(() => ({
  platform: 'linux',
  home: '',
  mount: '',
  nativeBin: '',
  failSync: 0,
  synced: [],
  onFlush: null,
  uid: undefined,
  identity: null,
  interceptInfo: null,
  rootOfDevice: null,
  denyLink: false,
}))
vi.mock('node:process', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    default: new Proxy(actual.default, {
      get(target, key) {
        return key === 'platform' ? runtime.platform : Reflect.get(target, key)
      },
    }),
  }
})
vi.mock('node:path', async load => {
  const actual = await load()
  return {...actual, dirname(path) { return path === runtime.rootOfDevice ? path : actual.dirname(path) }}
})
vi.mock('node:os', async (importOriginal) => ({ ...(await importOriginal()), homedir: () => runtime.home }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    linkSync(from, to) {
      if (runtime.denyLink) throw Object.assign(new Error('link denied'), { code: 'EACCES' })
      return actual.linkSync(from, to)
    },
    writeFileSync(path, data, opts) {
      runtime.interceptInfo?.(path, opts)
      return actual.writeFileSync(path, data, opts)
    },
    mkdirSync(path, opts) {
      if (runtime.home && !String(path).startsWith(runtime.home + '/'))
        throw Error('test volume boundary')
      return actual.mkdirSync(path, opts)
    },
    statSync(path, opts) {
      const st = actual.statSync(path, opts)
      if (runtime.mount && (path === runtime.mount || String(path).startsWith(runtime.mount + '/')))
        st.dev = opts?.bigint ? 103n : 103
      runtime.identity?.(path, st, opts)
      return st
    },
    lstatSync(path, opts) {
      const st = actual.lstatSync(path, opts)
      if (runtime.uid !== undefined && String(path).endsWith('/Trash')) st.uid = runtime.uid
      runtime.identity?.(path, st, opts)
      return st
    },
  }
})
vi.mock('../../fileMetadata', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    macTrashDirectory: vi.fn(() => runtime.nativeBin),
    flushFile: vi.fn(() => {}),
    syncPath: (path) => {
      runtime.synced.push(path)
      if (runtime.onFlush) runtime.onFlush(path)
      if (runtime.failSync === runtime.synced.length) throw Error('flush failed')
      actual.syncPath(path)
    },
  }
})
let root, source, fp, api, bin, receipt
const err = {
  code: 'write-failed',
  message: englishT('engines:markdown.trashUnavailable'),
}
const changed = {
  code: 'changed-since',
  message: englishT('engines:markdown.changedAfter'),
}
const digest = (path) => createHash('sha256').update(path).digest('hex').slice(0, 16)
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'desktop-recovery-')))
  runtime.home = root
  source = join(root, 'notes', 'A note.md')
  mkdirSync(join(root, 'notes'))
  writeFileSync(source, 'fiction')
  fp = readOnce(source).fp
  receipt = 'cede1234-40fa-4bd9-bbe1-01234567abcd'
  runtime.platform = 'linux'
  runtime.mount = ''
  runtime.uid = undefined
  runtime.identity = null
  runtime.interceptInfo = null
  runtime.rootOfDevice = null
  runtime.home = root
  runtime.synced = []
  runtime.failSync = 0
  runtime.onFlush = null
  const homeData = join(root, 'home-data')
  mkdirSync(homeData)
  vi.stubEnv('XDG_DATA_HOME', homeData)
  vi.stubEnv('XDG_CURRENT_DESKTOP', 'Example Desktop')
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', '')
  api = desktopTrashOperations()
  bin = join(homeData, 'Trash', 'files')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

it('creates the private freedesktop layout, path-scoped names and exact metadata, and flushes each affected directory', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2025, 6, 3, 16, 17, 18))
  const name = 'note-' + receipt + '-' + digest(source) + '.md',
    info = join(bin, '..', 'info', name + '.trashinfo')
  api.returnToTrash(receipt, source, fp)
  expect(readdirSync(bin)).toEqual([name])
  expect(statSync(bin).mode & 0o777).toBe(0o700)
  expect(statSync(info).mode & 0o777).toBe(0o600)
  expect(readFileSync(info, 'utf8')).toBe(
    '[Trash Info]\nPath=' + source.replace('A note', 'A%20note') + '\nDeletionDate=2025-07-03T16:17:18\n',
  )
  expect(runtime.synced).toEqual([join(bin, '..', 'info'), bin, join(root, 'notes')])
  api.restoreTrash(receipt, source, fp)
  expect(runtime.synced.slice(3)).toEqual([join(root, 'notes'), bin, join(bin, '..', 'info')])
  expect(readFileSync(source, 'utf8')).toBe('fiction')
  expect(existsSync(info)).toBe(false)
})
it('uses the fallback XDG home, DBus desktop, existing trash and refuses absent desktop facilities', () => {
  vi.stubEnv('XDG_DATA_HOME', '')
  vi.stubEnv('XDG_CURRENT_DESKTOP', '')
  const data = join(root, '.local', 'share')
  mkdirSync(data, { recursive: true })
  expect(() => api.returnToTrash(receipt, source, fp)).toThrow(expect.objectContaining(err))
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:session')
  api.returnToTrash(receipt, source, fp)
  expect(readdirSync(join(data, 'Trash', 'files'))).toHaveLength(1)
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', '')
  api.restoreTrash(receipt, source, fp)
  expect(readFileSync(source, 'utf8')).toBe('fiction')
})
it.each([true, false])('uses the configured top-level trash for an external device, shared=%s', (shared) => {
  const volume = join(root, 'mounted')
  mkdirSync(volume)
  const notes = join(volume, 'notes')
  mkdirSync(notes)
  source = join(notes, 'source.md')
  writeFileSync(source, 'fiction')
  runtime.mount = volume
  const trash = join(volume, '.Trash')
  mkdirSync(trash)
  chmodSync(trash, shared ? 0o1777 : 0o755)
  api.returnToTrash(receipt, source, fp)
  const uid = String(process.getuid())
  const destination = shared ? join(trash, uid) : join(volume, '.Trash-' + uid)
  expect(readdirSync(join(destination, 'files'))).toHaveLength(1)
  const metadata=join(destination,'info',readdirSync(join(destination,'info'))[0])
  expect(readFileSync(metadata,'utf8')).toContain('\nPath=notes/source.md\n')
  api.restoreTrash(receipt, source, fp)
  expect(readFileSync(source, 'utf8')).toBe('fiction')
})
it('refuses insecure and foreign private directories and handles unsupported platforms without touching the note', () => {
  const trash = join(root, 'home-data', 'Trash')
  mkdirSync(trash, { mode: 0o700 })
  chmodSync(trash, 0o722)
  expect(() => api.returnToTrash(receipt, source, fp)).toThrow(expect.objectContaining(err))
  chmodSync(trash, 0o700)
  runtime.uid = process.getuid() + 1
  expect(() => api.returnToTrash(receipt, source, fp)).toThrow(expect.objectContaining(err))
  runtime.uid = undefined
  rmSync(trash, { recursive: true })
  writeFileSync(trash, 'occupied')
  expect(() => api.returnToTrash(receipt, source, fp)).toThrow(expect.objectContaining(err))
  runtime.platform = 'other'
  expect(() => api.returnToTrash(receipt, source, fp)).toThrow(expect.objectContaining(err))
  expect(readFileSync(source, 'utf8')).toBe('fiction')
})
it('delegates to the native macOS directory for this note with its physical parent', async () => {
  runtime.platform = 'darwin'
  runtime.nativeBin = join(root, 'native-trash')
  mkdirSync(runtime.nativeBin)
  api.returnToTrash(receipt, source, fp)
  const { macTrashDirectory } = await import('../../fileMetadata')
  expect(macTrashDirectory).toHaveBeenCalledWith(join(root, 'notes'))
  expect(readdirSync(runtime.nativeBin)).toHaveLength(1)
  api.restoreTrash(receipt, source, fp)
})
it('resumes the two-name hard-link intermediate state, refuses later bytes and keeps existing files on rollback', () => {
  const files = join(root, 'bin')
  mkdirSync(files)
  const mapped = desktopTrashOperations(() => ({ files }))
  const destination = join(files, 'note-' + receipt + '-' + digest(source) + '.md')
  linkSync(source, destination)
  mapped.returnToTrash(receipt, source, fp)
  expect(existsSync(source)).toBe(false)
  mapped.restoreTrash(receipt, source, fp)
  writeFileSync(destination, 'other')
  expect(() => mapped.returnToTrash(receipt, source, fp)).toThrow(expect.objectContaining(changed))
  rmSync(destination)
  symlinkSync(source, destination)
  expect(() => mapped.returnToTrash(receipt, source, fp)).toThrow(expect.objectContaining(err))
  expect(readFileSync(source, 'utf8')).toBe('fiction')
})
it.each([1, 2])('recovers the original at a directory flush failure at step %d', (n) => {
  const files = join(root, 'bin')
  mkdirSync(files)
  runtime.failSync = n
  expect(() => desktopTrashOperations(() => ({ files })).returnToTrash(receipt, source, fp)).toThrow(
    expect.objectContaining(err),
  )
  expect(readFileSync(source, 'utf8')).toBe('fiction')
  expect(readdirSync(files)).toEqual([])
})
it('does not erase a different note that appeared after the transfer began', () => {
  const files = join(root, 'bin')
  mkdirSync(files)
  runtime.onFlush = () => {
    runtime.onFlush = null
    rmSync(source)
    writeFileSync(source, 'replacement')
  }
  expect(() => desktopTrashOperations(() => ({ files })).returnToTrash(receipt, source, fp)).toThrow(
    expect.objectContaining(changed),
  )
  expect(readFileSync(source, 'utf8')).toBe('replacement')
  expect(readFileSync(join(files, readdirSync(files)[0]), 'utf8')).toBe('fiction')
})
it.each([
  'cede1234-40fa-4bd9-bbe1-01234567abc',
  'cede1234-40fa-4bd9-bbe1-01234567abcde',
  'cede1234-40fa-1bd9-bbe1-01234567abcd',
  'cede1234-40fa-4bd9-fbe1-01234567abcd',
  'CEDE1234-40fa-4bd9-bbe1-01234567abcd',
])('refuses malformed receipt %s', (bad) => {
  const files = join(root, 'bin')
  mkdirSync(files)
  expect(() => desktopTrashOperations(() => ({ files })).returnToTrash(bad, source, fp)).toThrow(
    expect.objectContaining({ code: 'write-failed', message: englishT('engines:markdown.badReceipt') }),
  )
  expect(readFileSync(source, 'utf8')).toBe('fiction')
  expect(readdirSync(files)).toEqual([])
})

it.each(['missing','symlink','other inode','edited','new source bytes'])('detects a %s substitution at the hard-link boundary and preserves recovery evidence', (mode) => {
  const files=join(root,'bin')
  mkdirSync(files)
  const dest=join(files,'note-'+receipt+'-'+digest(source)+'.md')
  const other=join(root,'external.md')
  writeFileSync(other,'fiction')
  runtime.onFlush = () => {
    runtime.onFlush = null
    if(mode==='new source bytes') writeFileSync(source,'external edit')
    else {
      rmSync(dest)
      if(mode==='symlink') symlinkSync(other,dest)
      if(mode==='other inode') writeFileSync(dest,'fiction')
      if(mode==='edited') writeFileSync(dest,'changed')
    }
  }
  const mapped=desktopTrashOperations(()=>({files}))
  expect(()=>mapped.returnToTrash(receipt,source,fp)).toThrow(expect.objectContaining({code:mode==='missing'?'write-failed':'changed-since'}))
  expect(readFileSync(source,'utf8')).toBe(mode==='new source bytes'?'external edit':'fiction')
  expect(readFileSync(other,'utf8')).toBe('fiction')
  if(mode!=='missing') expect(existsSync(dest)).toBe(true)
})
it('removes only its own .trashinfo on a declined move and preserves a prior receipt on declined undo',()=>{
  const moved='note-'+receipt+'-'+digest(source)+'.md'
  const info=join(bin,'..','info',moved+'.trashinfo')
  expect(()=>api.returnToTrash(receipt,source,'incorrect')).toThrow(expect.objectContaining(changed))
  expect(existsSync(info)).toBe(false)
  expect(readFileSync(source,'utf8')).toBe('fiction')
  api.returnToTrash(receipt,source,fp)
  const savedInfo=readFileSync(info,'utf8')
  writeFileSync(source,'newer')
  expect(()=>api.restoreTrash(receipt,source,fp)).toThrow(expect.objectContaining(changed))
  expect(readFileSync(info,'utf8')).toBe(savedInfo)
  expect(readFileSync(source,'utf8')).toBe('newer')
})
it('refuses an unsupported desktop with an otherwise usable private trash, and validates the whole receipt',()=>{
  runtime.platform='other'
  expect(()=>api.returnToTrash(receipt,source,fp)).toThrow(expect.objectContaining(err))
  runtime.platform='linux'
  for(const value of ['x'+receipt,receipt+'x']) expect(()=>api.returnToTrash(value,source,fp)).toThrow(expect.objectContaining({code:'write-failed',message:englishT('engines:markdown.badReceipt')}))
})

it('uses the per-user fallback if the shared top-directory reserves this UID with a different entry',()=>{
  const volume=join(root,'mount')
  mkdirSync(volume)
  runtime.mount=volume
  const notes=join(volume,'notes')
  mkdirSync(notes)
  const file=join(notes,'note.md')
  writeFileSync(file,'fiction')
  const shared=join(volume,'.Trash')
  mkdirSync(shared);chmodSync(shared,0o1777)
  writeFileSync(join(shared,String(process.getuid())),'reserved')
  api.returnToTrash(receipt,file,fp)
  expect(readdirSync(join(volume,'.Trash-'+process.getuid(),'files'))).toHaveLength(1)
  expect(readFileSync(join(shared,String(process.getuid())),'utf8')).toBe('reserved')
  api.restoreTrash(receipt,file,fp)
  expect(readFileSync(file,'utf8')).toBe('fiction')
})
it('clears the unused .trashinfo if flushing its directory fails before creating a Trash entry',()=>{
  runtime.failSync=1
  expect(()=>api.returnToTrash(receipt,source,fp)).toThrow(expect.objectContaining(err))
  expect(readFileSync(source,'utf8')).toBe('fiction')
  expect(readdirSync(bin)).toEqual([])
  expect(readdirSync(join(bin,'..','info'))).toEqual([])
})

it.each(['device','inode'])('distinguishes full-width %s identities during replay and after link, even when bytes match',mode=>{
  const files=join(root,'bin')
  mkdirSync(files)
  const destination=join(files,'note-'+receipt+'-'+digest(source)+'.md')
  const mapped=desktopTrashOperations(()=>({files}))
  const impostor=(path,st,opts)=>{
    if(path!==source && path!==destination)return
    const raw=path===source?9007199254740992n:9007199254740993n
    st.dev=mode==='device'?(opts?.bigint?raw:Number(raw)):(opts?.bigint?4n:4)
    st.ino=mode==='inode'?(opts?.bigint?raw:Number(raw)):(opts?.bigint?4n:4)
  }
  writeFileSync(destination,'fiction')
  runtime.identity=impostor
  runtime.failSync=1
  expect(()=>mapped.returnToTrash(receipt,source,fp)).toThrow(expect.objectContaining(changed))
  expect(readFileSync(destination,'utf8')).toBe('fiction')
  expect(readFileSync(source,'utf8')).toBe('fiction')
  rmSync(destination)
  runtime.failSync=0
  expect(()=>mapped.returnToTrash(receipt,source,fp)).toThrow(expect.objectContaining(changed))
  expect(readFileSync(destination,'utf8')).toBe('fiction')
  expect(readFileSync(source,'utf8')).toBe('fiction')
})
it('creates the receipt metadata exclusively and preserves an entry that appears between finding and creating it',()=>{
  runtime.interceptInfo=(path)=>{
    if(!String(path).endsWith('.trashinfo'))return
    runtime.interceptInfo=null
    writeFileSync(path,'a competing receipt')
  }
  expect(()=>api.returnToTrash(receipt,source,fp)).toThrow(expect.objectContaining(err))
  expect(readFileSync(source,'utf8')).toBe('fiction')
  expect(readdirSync(bin)).toEqual([])
  const info=join(bin,'..','info')
  expect(readFileSync(join(info,readdirSync(info)[0]),'utf8')).toBe('a competing receipt')
})

it('stops at the filesystem root even if the root and its logical parent have the same device identifier',()=>{
  const volume=join(root,'volume')
  mkdirSync(volume)
  const notes=join(volume,'folder')
  mkdirSync(notes)
  const file=join(notes,'note.md')
  writeFileSync(file,'fiction')
  runtime.mount=volume
  runtime.rootOfDevice=volume
  let observed=0
  runtime.identity=path=>{ if(path===volume && ++observed>5)throw Error('ascended above filesystem root') }
  api.returnToTrash(receipt,file,fp)
  expect(existsSync(file)).toBe(false)
  expect(readdirSync(join(volume,'.Trash-'+process.getuid(),'files'))).toHaveLength(1)
})
it('refuses a headless Linux session with a Trash directory but no valid info directory',()=>{
  mkdirSync(join(root,'home-data','Trash'))
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS','')
  vi.stubEnv('XDG_CURRENT_DESKTOP','')
  expect(()=>api.returnToTrash(receipt,source,fp)).toThrow(expect.objectContaining(err))
  expect(readFileSync(source,'utf8')).toBe('fiction')
})
it('reports the original link error instead of consulting the destination if linking was denied',()=>{
  const files=join(root,'absent')
  expect(()=>desktopTrashOperations(()=>({files})).returnToTrash(receipt,source,fp)).toThrow(expect.objectContaining(err))
  expect(readFileSync(source,'utf8')).toBe('fiction')
})
it.each(['source','destination'])('refuses if a fresh lstat sees a nonregular %s during the transfer',which=>{
  const files=join(root,'bin')
  mkdirSync(files)
  const dest=join(files,'note-'+receipt+'-'+digest(source)+'.md')
  const watched=which==='source'?source:dest
  runtime.onFlush=()=>{
    runtime.onFlush=null
    runtime.identity=(path,st,opts)=>{
      if(path!==watched||!opts?.bigint)return
      st.isFile=()=>false
      runtime.identity=null
    }
  }
  expect(()=>desktopTrashOperations(()=>({files})).returnToTrash(receipt,source,fp)).toThrow(expect.objectContaining(changed))
  expect(readFileSync(source,'utf8')).toBe('fiction')
  expect(existsSync(dest)).toBe(false)
})
it('retains a later occupant of the restore path even if its Trash item vanished before recovery',()=>{
  const moved='note-'+receipt+'-'+digest(source)+'.md'
  api.returnToTrash(receipt,source,fp)
  const info=join(bin,'..','info',moved+'.trashinfo')
  const original=readFileSync(info,'utf8')
  rmSync(join(bin,moved))
  expect(()=>api.restoreTrash(receipt,source,fp)).toThrow(expect.objectContaining(err))
  expect(readFileSync(info,'utf8')).toBe(original)
})

it('leaves both names alone when a replayed hard link is denied access', () => {
  const destination = join(bin, 'note-'+receipt+'-'+digest(source)+'.md')
  mkdirSync(bin,{recursive:true})
  linkSync(source,destination)
  runtime.denyLink = true
  try {
    expect(()=>desktopTrashOperations(()=>({files:bin})).returnToTrash(receipt,source,fp)).toThrow(expect.objectContaining(err))
    expect(readFileSync(source,'utf8')).toBe('fiction')
    expect(readFileSync(destination,'utf8')).toBe('fiction')
  } finally { runtime.denyLink = false }
})

it('retains a transfer error when another desktop process removes its provisional link during flush', () => {
  const files=join(root,'bin')
  mkdirSync(files)
  const to=join(files,'note-'+receipt+'-'+digest(source)+'.md')
  const original=new SourceError('changed-since','Another desktop process removed the destination.')
  runtime.onFlush=()=>{
    rmSync(to)
    throw original
  }
  expect(()=>desktopTrashOperations(()=>({files})).returnToTrash(receipt,source,fp)).toThrow(original)
  expect(readFileSync(source,'utf8')).toBe('fiction')
  expect(existsSync(to)).toBe(false)
})

it('the exported journal replay APIs remove and restore a note in the native desktop Trash',()=>{
  runtime.platform='darwin'
  runtime.nativeBin=join(root,'mac-trash')
  mkdirSync(runtime.nativeBin)
  returnToTrash(receipt,source,fp)
  expect(existsSync(source)).toBe(false)
  expect(readdirSync(runtime.nativeBin)).toHaveLength(1)
  restoreTrash(receipt,source,fp)
  expect(readFileSync(source,'utf8')).toBe('fiction')
  expect(readdirSync(runtime.nativeBin)).toEqual([])
})
