// Test Plan: agent-ui-redesign §5.2
import React from 'react'
import { expect, vi, test } from 'vitest'
import { render } from '../../agent/renderer/test-support/overviewFixtures'
import { ReadingContext } from '../../agent/renderer/readingContext'
import { ChatComposer } from './ChatComposer'

function check(hasMessages:boolean,details:'hidden'|'shown') {
  const mounted=render(<ReadingContext.Provider value={{details,width:'medium'}}>
    <ChatComposer hasMessages={hasMessages} draft="" onChange={vi.fn()} onSubmit={vi.fn()} onStop={vi.fn()}
      disabled={false} running={false} onPickModel={vi.fn()} modelTitle="Choose a model"/>
  </ReadingContext.Provider>)
  try {
    const button=mounted.host.querySelector<HTMLButtonElement>('button[data-testid="composer-model"]')!
    expect(button.tabIndex).toBe(0)
    expect(button.classList.contains('opacity-0')).toBe(hasMessages)
    expect(button.classList.contains('group-hover/composer:opacity-100')).toBe(hasMessages)
    expect(button.classList.contains('group-focus-within/composer:opacity-100')).toBe(hasMessages)
  } finally { mounted.unmount() }
}
test('T-U-26.1.38 picker stays tabbable and only fades after a message',()=>{check(false,'hidden');check(true,'hidden')})
test('T-U-26.1.39 both detail choices reveal the picker on hover and focus',()=>{check(true,'shown');check(true,'hidden')})
