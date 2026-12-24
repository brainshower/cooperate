// @vitest-environment jsdom
// Test Plan: agent-ui-redesign §5.2
import React, { act } from 'react'
import { afterEach, expect, vi, test } from 'vitest'
import { click, key, render, type Rendered } from '../test-support/overviewFixtures'
import { ViewMenu } from './ViewMenu'

let mounted: Rendered
afterEach(() => mounted?.unmount())
const trigger = () => document.querySelector<HTMLButtonElement>('[aria-label="View: details and width"]')!
const menu = () => document.querySelector('[role="dialog"][aria-label="View"]')!
const change = vi.fn()
const element = (available: number) => <ViewMenu available={available} fontSize={16} view={{details:'hidden', width:'wide'}} onChange={change} />

test('T-U-26.1.05 opens on the saved details choice, picks by keyboard and restores focus', () => {
  mounted = render(element(1000))
  expect(trigger()).toBeTruthy()
  key(trigger(),'Enter')
  expect(menu().textContent).toContain('Steps, timings, model and usage for this chat.')
  expect(menu().textContent).toContain('How wide the text runs in this chat.')
  expect(menu().textContent).toContain('New chats start with your default from Global Settings.')
  expect(document.activeElement?.textContent).toBe('Hidden')
  key(document.activeElement!, 'ArrowRight')
  expect(change).toHaveBeenCalledWith({details:'shown',width:'wide'})
  expect(document.activeElement?.textContent).toBe('Shown')
  key(document.activeElement!, 'Escape')
  expect(menu()).toBeNull()
  expect(document.activeElement).toBe(trigger())
})

test('T-U-26.1.06 disabling widths explains why and preserves Wide until the window grows', () => {
  change.mockClear()
  mounted = render(element(1000))
  click(trigger())
  for (const [size, disabled, help] of [
    [650,1,'Wide needs a wider window. Until then, the text fills the window.'],
    [520,3,'This window is too narrow for a width choice. The text fills the window.'],
    [1000,0,'How wide the text runs in this chat.'],
  ] as const) {
    act(() => mounted.root.render(element(size)))
    expect(menu().textContent).toContain(help)
    expect(menu().querySelectorAll('[role="radio"][aria-disabled="true"]')).toHaveLength(disabled)
    expect([...menu().querySelectorAll('[aria-checked="true"]')].map(el => el.textContent)).toStrictEqual(['Hidden','Wide'])
  }
  expect(change).not.toHaveBeenCalled()
})
