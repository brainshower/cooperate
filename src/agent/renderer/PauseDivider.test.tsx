// @vitest-environment jsdom
// Test Plan: agent-ui-redesign §5.2
import React from 'react'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { ChatThread } from './ChatThread'
import { render, type Rendered } from './test-support/overviewFixtures'
import { pauseLabel } from './pauseLabel'
import { t } from '../../shared/i18n'

let mounted: Rendered | undefined
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
})
afterEach(() => { mounted?.unmount(); mounted = undefined; vi.unstubAllGlobals() })
const hour = 3600000
function thread(details: 'hidden' | 'shown', gap: number) {
  mounted = render(<ChatThread details={details} messages={[
    {type:'user',id:'first',text:'First',createdAt:hour},
    {type:'assistant',id:'reply',text:'Answer',streaming:false,createdAt:3*hour},
    {type:'user',id:'next',text:'Next',createdAt:3*hour+gap},
  ]} running={false} scrollKey="pause" />)
  return mounted.host
}

test.each(['hidden','shown'] as const)('T-U-26.1.35 a pause separates turns with details %s', details => {
  const host = thread(details,3*hour)
  const separator = host.querySelector('[role="separator"]')!
  expect(separator.className.split(' ')).toStrictEqual(expect.arrayContaining(['!mt-0', '!mb-[18px]']))
  expect(separator?.getAttribute('aria-label')).toBe('3 hr later')
  expect(separator.textContent).toBe('3 hr later')
  expect(separator.children).toHaveLength(2)
  expect(separator.previousElementSibling?.textContent).toContain('Answer')
  expect(separator.nextElementSibling?.textContent).toContain('Next')
})

test('T-U-26.1.36 whole minutes until a day, then rounded days', () => {
  expect([59,60,202,1439,1440,3540,3660].map(minutes => pauseLabel(minutes*60000,t))).toStrictEqual([
    null,'1 hr later','3 hr 22 min later','23 hr 59 min later','1 day later','2 days later','3 days later',
  ])
})

test('T-U-26.1.37 a slow reply never adds a divider before the answer', () => {
  const host = thread('shown', 0)
  expect(host.textContent).toContain('Answer')
  expect(host.querySelector('[role="separator"]')).toBeNull()
})

test('leaves the divider and its subtle rules outside timeline tinting',async()=>{
  const {TimelineContext}=await import('./timeline/TimelineShading')
  const {fileWith}=await import('../../shared/timeline/fixtures')
  mounted=render(<TimelineContext.Provider value={{data:fileWith(2,1),active:0,onActive:vi.fn()}}>
    <ChatThread details="hidden" messages={[
      {type:'user',id:'first',text:'First',createdAt:hour},
      {type:'assistant',id:'reply',text:'Answer',streaming:false,createdAt:3*hour},
      {type:'user',id:'next',text:'Next',createdAt:4*hour},
    ]} running={false} scrollKey="pause"/>
  </TimelineContext.Provider>)
  const divider=mounted.host.querySelector('[role="separator"]')!
  expect.soft(divider.closest('[data-timeline-part]')).toBeNull()
  expect(divider.firstElementChild?.className).toContain('bg-[var(--border-subtle)]')
})
