// Test Plan: agent-ui-redesign §5.2
import { expect, test } from 'vitest'
import type { Chat } from '../../../shared/types'
import { cut, latest, rank, type Item } from './rank'

const date = new Date(2026,10,6,12).getTime()
const chat = { id:'previous', lastMessageAt:date, goal:'Fix menus' } as Chat
const map: Item = { kind:'map', id:'m', name:'Ideas', changed:1 }
const board: Item = { kind:'board', id:'b', name:'Launch' }
const card: Item = { kind:'card', id:'c', name:'Prices', board:'b', progress:true }
const line = (goal:string) => rank({ chat:{...chat,goal} }).map(p=>p.text)
const examples = [
  'Research how open-source projects choose a license, and put what you find on a map',
  'Plan a product launch as a to-do board, one card per task',
  'Gather the AI news from the past week into an artifact, one section per story with its source',
  'Build an extension: a timer for focus sessions',
]

test('T-U-26.1.53 uses only two available sources in priority order',()=>{
  const items=[map,board,card]
  expect(rank({items,chat,near:['m']}).map(p=>p.text)).toStrictEqual(['Keep working on the map Ideas','Continue fixing menus',...examples.slice(2)])
  expect(rank({items}).slice(0,2).map(p=>p.text)).toStrictEqual(['Finish Prices on Launch','Keep working on the map Ideas'])
})
test('T-U-26.1.54 prefers writes, skips stale targets and falls back to the last changed document',()=>{
  const items: Item[]=[map,board,{...card,progress:false,done:true},{kind:'document',id:'d',changed:2,name:'Brief'}]
  const read={ref:'m',wrote:false}
  const stale=[{ref:'gone',wrote:true},{ref:'c',wrote:true}]
  expect(rank({items,touched:[{ref:'b',wrote:true},read,...stale]})[0].target).toBe('Launch')
  expect(rank({items,touched:[read,...stale]})[0].target).toBe('Ideas')
  expect(rank({items,touched:stale})[0].target).toBe('Brief')
})
test('T-U-26.1.55 filters archived and absent windows and deduplicates work',()=>{
  expect(rank({items:[map,{...board,archived:true},card],near:['self','gone','b','m'],touched:[{ref:'m',wrote:true}]}).map(p=>p.target).filter(Boolean)).toStrictEqual(['Ideas'])
})
test('T-U-26.1.56 excludes the new chat, helpers, voice, quick and archived chats',()=>{
  const other=[{archivedAt:1},{workerManaged:true},{voice:{}},{quick:true},{}].map((flags,i)=>({...chat,id:String(i),lastMessageAt:date+i+1,...flags})) as Chat[]
  expect(latest([...other,chat],'4')).toStrictEqual(chat)
})
test('T-U-26.1.58 chooses wording from the first word',()=>{
  expect(line('Research apps')[0]).toBe('Continue doing research on apps')
  expect(line('Fix menus')[0]).toBe('Continue fixing menus')
  expect(line('Plan menus and build windows')[0]).toBe('Follow up on the chat “Plan menus”')
})
test('T-U-26.1.59 cuts at task boundaries only',()=>{
  for(const split of [' → ','->',': ',' — ',' – ',' - ','(',' and fix ',' and identify ']) expect(cut('android'+split+'more')).toBe('android')
  expect(cut('android and ios')).toBe('android and ios')
})
test('T-U-26.1.60 retains short cuts and skips missing goals',()=>{
  expect(cut('ab: more')).toBe('ab: more')
  expect(line('')).toStrictEqual(examples)
})
test('T-U-26.1.61 matches the frozen goalTopic outputs on shared breaks',()=>{
  expect(['solar → costs','apps and identify winners','errors: logs','maps — options','android and ios'].map(cut)).toStrictEqual(['solar','apps','errors','maps','android and ios'])
})
test('T-U-26.1.62 dates research questions from the last message',()=>{
  expect(line('Research licence choices for small projects')[1]).toBe("What's new on licence choices for small projects since 6 November?")
})
test('T-U-26.1.63 skips short, long and non-research questions',()=>{
  for(const goal of ['Review ab','Audit one two three four five six seven eight nine','Build apps']) expect(line(goal)[1]).toBe(examples[0])
})
test('T-U-26.1.64 keeps all examples in order',()=>expect(rank({}).map(p=>p.text)).toStrictEqual(examples))
test('T-U-26.1.65 prefers missing kinds, counting archived ones',()=>{
  const artifact:Item={kind:'artifact',id:'a',name:'Brief'}
  expect(rank({items:[map,artifact],chat}).slice(2).map(p=>p.kind)).toStrictEqual(['board','extension'])
  expect(rank({items:[map,artifact,{...board,archived:true}],chat}).slice(2).map(p=>p.kind)).toStrictEqual(['extension','map'])
})

test('reads of changes stay reads and creations use the returned ID',async()=>{
  const {touches}=await import('./touches')
  const rows=['board_create','map_changes'].map(name=>({
    id:name,type:'tool' as const,name,toolCallId:name,status:'success' as const,
    args:{name:'Example',...(name==='map_changes'?{map:'m'}:{})},
    result:JSON.stringify({board:{id:'b'}}),
  }))
  expect(touches(rows)).toStrictEqual([{ref:'b',wrote:true},{ref:'m',wrote:false}])
})
