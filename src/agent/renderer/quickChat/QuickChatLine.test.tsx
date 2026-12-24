// @vitest-environment jsdom
// Test Plan: agent-ui-redesign §5.2
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { QuickChatLine } from './QuickChatLine'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT:true })
const host = document.createElement('div')
const root = createRoot(host)
function draw(ends:number[],working=false,reduced=false) {
  act(()=>root.render(<svg>{ends.map(x=><QuickChatLine key={x} x={20} y={10} left={x} top={50} working={working} reduced={reduced}/>)}</svg>))
  return [...host.querySelectorAll('[data-quick-line]')]
}
test('T-U-26.2.03 connects each header to the button',()=>{
  expect(draw([100,200]).map(e=>e.getAttribute('d'))).toStrictEqual(['M20 10 C60 10 60 73 100 73','M20 10 C110 10 110 73 200 73'])
})
test('T-U-26.2.04 pulses only during work and thickens under reduced motion',()=>{
  draw([100],true)
  expect(host.querySelector('animateMotion')).toBeTruthy()
  const motion = host.querySelector('animateMotion')!
  expect(motion.getAttribute('dur')).toBe('1.35s')
  expect(Number(motion.getAttribute('keyTimes')!.split(';')[1]) * 1350).toBeCloseTo(900)
  const landing = host.querySelector('animate[attributeName="r"]')!
  expect(landing.getAttribute('begin')).toBe('0.9s')
  expect(Number(landing.getAttribute('keyTimes')!.split(';')[1]) * 1350).toBeCloseTo(700)
  expect(draw([100],true,true)[0].getAttribute('stroke-width')).toBe('3')
  expect(host.querySelector('animateMotion')).toBeNull()
  draw([100])
  expect(host.querySelector('animateMotion')).toBeNull()
})
test('T-U-26.2.05 removes just the closed connection',()=>{
  draw([100,200])
  expect(draw([200])).toHaveLength(1)
  expect(draw([])).toHaveLength(0)
})
