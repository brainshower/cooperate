// Test Plan: agent-ui-redesign §5.2
import { beforeEach, expect, vi, test } from 'vitest'
import { PROJECT_DIR } from '../shared/brandFolders'
import { emptyTimeline } from '../shared/timeline'
import { answer, fileWith, turns } from '../shared/timeline/fixtures'
import { createScreenServices, type ServedChatDriver } from './serve/chatsServed'
import { cutTimeline, deleteTimeline, loadTimeline, scheduleTimeline, subscribeTimelines } from './chatTimeline'

const files = new Map<string,string>()
const write = vi.fn(async (p:string,s:string) => { files.set(p,s) })
vi.mock('./workspaceFileRuntime', () => ({ workspaceFileRuntime: (path:string) => ({ path, workspaceId:'ws', runtime:{ file:{
  readFile: async (p:string) => files.get(p) ?? '',
  writeFile: write, remove: async (p:string) => files.delete(p),
} } }) }))
vi.mock('./windowRegistry', () => ({ broadcastToAll: vi.fn() }))
const transcript = vi.fn(async () => turns.slice(0,count).map(t => ({ ...t, text:t.user, type:'user', createdAt:t.timestamp })))
vi.mock('../agent/main/sessionFiles', () => ({ loadSessionTranscript: (...args:[]) => transcript(...args) }))
const root = '/scratch'
const path = root+'/'+PROJECT_DIR+'/timelines/chat.json'
let count = 6
let enabled = true
let archived = false
const ask = vi.fn(async (_prompt:string) => answer(24,[1,7,13,19]))
const schedule = () => scheduleTimeline(root,'chat', {
  active: async () => enabled && !archived,
  sessionFile: '/session', ask,
})
const read = () => loadTimeline(root,'chat')

beforeEach(() => {
  files.clear()
  vi.clearAllMocks()
  enabled = true
  archived = false
  count = 6
})

test('T-I-26.1.10 T-I-26.1.11 T-I-26.1.12 T-I-26.1.13 T-I-26.1.14 T-I-26.1.20 reads passively, updates each six through runtime and catches up after restore',async () => {
  await expect(read()).resolves.toStrictEqual(emptyTimeline('chat'))
  for (count=1;count<6;count++) await schedule()
  expect(ask).not.toHaveBeenCalled()
  await schedule()
  expect(transcript).toHaveBeenCalledWith('/session',{scopeId:'ws'})
  expect(JSON.parse(files.get(path)!)).toMatchObject({ sentThrough:6, summaries:{ 6:{summary:'summary 6'} } })
  count=12
  enabled=false
  await schedule()
  enabled=true
  archived=true
  await schedule()
  expect((await read()).sentThrough).toBe(6)
  expect(ask).toHaveBeenCalledTimes(1)
  archived=false
  await schedule()
  expect((await read()).sentThrough).toBe(12)
  files.clear()
  count=20
  ask.mockClear()
  await schedule()
  expect(ask).toHaveBeenCalledTimes(3)
  expect((await read()).sentThrough).toBe(18)
})

test('T-I-26.1.15 T-I-26.1.16 does not block delivery and serializes new arrivals',async () => {
  let resolve!: (s:string)=>void
  ask.mockReturnValueOnce(new Promise(r => { resolve=r }))
  const first=schedule()
  await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1))
  count=12
  const second=schedule()
  expect(ask).toHaveBeenCalledTimes(1)
  resolve(answer(6,[1]))
  await Promise.all([first,second])
  expect(ask).toHaveBeenCalledTimes(2)
  expect((await read()).sentThrough).toBe(12)
})

test('T-I-26.1.21 T-I-26.1.22 T-I-26.1.23 reads newer files without overwriting, carries extras, preserves prior on interruption and deletes',async () => {
  files.set(path,'{')
  await expect(read()).resolves.toStrictEqual(emptyTimeline('chat'))
  await schedule()
  expect(ask.mock.calls[0][0]).toContain('question 1')
  count=12
  const saved={...await read(),extra:42}
  files.set(path,JSON.stringify({...saved,v:2}))
  await schedule()
  expect((await read()).v).toBe(2)
  files.set(path,JSON.stringify(saved))
  write.mockRejectedValueOnce(new Error('rename failed'))
  await schedule().catch(()=>{})
  await expect(read()).resolves.toStrictEqual(saved)
  await schedule()
  await expect(read()).resolves.toMatchObject({extra:42,sentThrough:12})
  await deleteTimeline(root,'chat')
  expect(files.has(path)).toBe(false)
})

test('T-I-26.1.25 T-I-26.1.26, T-U-26.1.92 waits six after failure, catches up and clears even after failed combine',async () => {
  ask.mockRejectedValueOnce(new Error('No API key for secret')).mockResolvedValueOnce('no json')
  await schedule()
  await expect(read()).resolves.toMatchObject({sentThrough:0,judgedThrough:0,failures:{count:1,reason:'no-key'}})
  count=11
  await schedule()
  expect(ask).toHaveBeenCalledTimes(1)
  count=12
  await schedule()
  expect(ask.mock.calls[1][0]).toContain('question 1')
  await expect(read()).resolves.toMatchObject({failures:{count:2,reason:'no-answer'}})
  expect(files.get(path)).not.toContain('secret')
  count=24
  ask.mockImplementation(async p=>p.includes('question') ? answer(24,[1,7,13,19]) : 'fail')
  await schedule()
  await expect(read()).resolves.toMatchObject({sentThrough:24,combinedThrough:24,failures:{count:0}})
})

test('T-I-26.1.27 T-I-26.1.28 cuts summaries and anchors, then counts six from the cut',async () => {
  files.set(path,JSON.stringify(fileWith(3)))
  await cutTimeline(root,'chat',9)
  await expect(read()).resolves.toMatchObject({sentThrough:9,judgedThrough:9,entries:[{start:1},{start:7,label:'old 7'}]})
  expect((await read()).summaries[10]).toBeUndefined()
  count=14
  await schedule()
  expect(ask).not.toHaveBeenCalled()
  count=15
  await schedule()
  expect((await read()).sentThrough).toBe(15)
  await cutTimeline(root,'chat',2)
  expect((await read()).entries.map(e=>e.startEntryId)).toStrictEqual(['id1'])
})

test('T-I-26.1.18 T-I-26.1.24 serves just the joined folder and notifies on save without updating on read',async () => {
  const screen=createScreenServices({screenId:'one',slot:1,name:'screen',folder:root,kind:'computer'} as Parameters<typeof createScreenServices>[0],{
    chats:{} as ServedChatDriver,workspaceFor:async()=>({id:'ws',rootPath:root}),
    loadTimeline,onTimelineChanged:subscribeTimelines,
  })
  const event=vi.fn()
  await screen.subscribe(event)
  await schedule()
  await expect(screen.call('chat','timeline',['chat'])).resolves.toMatchObject({ok:true,value:{sentThrough:6}})
  expect(event).toHaveBeenCalledWith({channel:'project:timelineChanged',args:['chat']})
  expect(ask).toHaveBeenCalledTimes(1)
  screen.release()
})

test('a late model response cannot restore a removed turn',async()=>{
  files.set(path,JSON.stringify(fileWith(1)))
  count=12
  let resolve!: (s:string)=>void
  ask.mockReturnValueOnce(new Promise(r => { resolve=r }))
  const started=schedule()
  await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce())
  await cutTimeline(root,'chat',2)
  resolve(answer(12,[7]))
  await started
  await expect(read()).resolves.toMatchObject({sentThrough:2,entries:[{start:1,label:'old 1'}]})
})

test('carries unknown nested failure fields and resets known ones after recovery',async()=>{
  const file=emptyTimeline('chat')
  files.set(path,JSON.stringify({...file, failures:{count:1,reason:'no-answer',at:6,extra:17}}))
  count=12
  await schedule()
  expect((await read()).failures).toStrictEqual({count:0,extra:17})
})
