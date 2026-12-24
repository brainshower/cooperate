// Test Plan: agent-ui-redesign §5.2
import React from 'react'
import { expect, test } from 'vitest'
import { render } from '../test-support/overviewFixtures'
import { mediaItems, MediaSection } from './MediaSection'
import type { ToolMessage } from '../codingStore'

const tool=(name:string,result:unknown,createdAt:number):ToolMessage=>({type:'tool',name,id:name,toolCallId:name,args:{},result:JSON.stringify(result),createdAt,status:'success'})

test('T-U-26.1.48 media in transcript order with count and per-item times, omitted for no media',()=>{
  const items=mediaItems([
    {type:'assistant',id:'a',text:'```mermaid\ngraph LR\nA-->B\n```',streaming:false,createdAt:1000},
    tool('pptx_render',{slides:[{slide:2,path:'/slides/two.png'}]},2000),
    tool('media_frame',{frames:[{time:7,timeLabel:'0:07',path:'/clip/frame.png'}]},3000),
    {type:'assistant',id:'b',text:'![Sketch](sketch.png)',streaming:false,createdAt:4000},
  ])
  expect(items.map(item=>item.kind)).toStrictEqual(['diagram','slide','frame','image'])
  expect(items.map(item=>item.at)).toStrictEqual([1000,2000,3000,4000])
  const empty=render(<MediaSection items={[]} chatId="a" workspaceId="w" />)
  expect(empty.host.childElementCount).toBe(0)
  empty.unmount()
})

test('T-U-26.1.49 an invalid diagram still has a label',()=>{
  const items=mediaItems([{type:'assistant',id:'a',text:'```mermaid\nnot valid\n```',streaming:false}])
  expect(items[0]?.label).toBe('Diagram')
})

test('identifies the second frame in a single capture',()=>{
  const items=mediaItems([tool('media_frame',{frames:[7,14].map(time=>({time,timeLabel:String(time),path:'/tmp/'+time+'.png'}))},1)])
  expect(items.map(item=>item.position)).toStrictEqual([0,1])
})
