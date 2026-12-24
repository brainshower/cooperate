import { expect,it } from 'vitest'
import { latest,rank,type Item } from './rank'
import type { Chat } from '../../../shared/types'

const m:Item={kind:'map',id:'m',name:'Map'}
const b:Item={kind:'board',id:'b',name:'Board'}
const c:Item={kind:'card',id:'c',name:'Card',board:'b',progress:true}
const d:Item={kind:'document',id:'d',name:'Brief',changed:4}
const chats=Array.from({length:100},(_,i)=>({id:String(i),lastMessageAt:i+1,goal:'Research solar'} as Chat))
const chat=latest(chats)
const fixtures: [string,Parameters<typeof rank>[0],string][]=[
  ['empty',{},'map board artifact extension'],
  ['tabs',{items:[m,b]},'map artifact extension map'],
  ['beside',{items:[m,b],near:['b']},'board map artifact extension'],
  ['alone',{items:[d]},'document map board artifact'],
  ['progress',{items:[b,c]},'board map artifact extension'],
  ['archived',{items:[{...m,archived:true}]},'map board artifact extension'],
  ['many chats',{chat},'chat chat map board'],
  ['progress and chat',{chat,items:[b,c]},'chat board map artifact'],
  ['map and card',{items:[m,b,c],near:['m']},'map board artifact extension'],
  ['document first',{items:[m,d]},'document board artifact extension'],
  ['closed board',{items:[b]},'map board artifact extension'],
  ['duplicate',{items:[m],near:['m']},'map board artifact extension'],
]
it.each(fixtures)('T-U-26.1.57 %s',(_,input,kinds)=>{
  expect(rank(input).map(p=>p.kind).join(' ')).toEqual(kinds)
})
