// Test Plan: voice-interface §4.1.8
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { useUIStore } from '../stores/uiStore'
import { VoiceModelMenu } from './VoiceModelMenu'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
test('T-U-037 shows POC models first, disables unavailable models and portals the menu', () => {
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host)
  act(() => root.render(<VoiceModelMenu models={[
    { provider: 'test', id: 'slow', label: 'Slow brain', reasoning: true, contextWindow: 0, thinkingLevels: ['medium'] },
  ]} selected={null} onSelect={vi.fn()} />))
  act(() => host.querySelector('button')!.click())
  const menu = document.querySelector('[role="menu"]')!
  expect(menu).not.toBeNull(); expect(host.contains(menu)).toBe(false)
  expect(menu.textContent).toContain('Gemini 3.6 Flash')
  expect(menu.textContent).toContain('1.0 s')
  expect(menu.textContent).toContain("can't turn thinking down")
  expect(menu.textContent).toContain('Connect a provider…')
  expect(menu.querySelectorAll('button:disabled')).toHaveLength(4)
  act(() => root.unmount()); host.remove()
})
test('T-U-037 orders the POC group with medians and connected state, then other connected models, then Connect', () => {
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host)
  act(() => root.render(<VoiceModelMenu models={[
    { provider: 'test', id: 'fast', label: 'Fast brain', reasoning: false, contextWindow: 0 },
    { provider: 'google', id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', reasoning: false, contextWindow: 0 },
  ]} selected={null} onSelect={vi.fn()} />))
  act(() => host.querySelector('button')!.click())
  const menu = document.querySelector('[role="menu"]')!
  const text = (node: Element, selector: string) => node.querySelector(selector)?.textContent ?? null
  expect([...menu.children].filter((n) => !n.matches('.voice-model-separator')).map((n) => n.matches('[role="menuitem"]')
    ? [text(n, '.voice-model-name') ?? n.textContent, text(n, '.voice-model-provider'), text(n, '.font-mono'), (n as HTMLButtonElement).disabled]
    : n.textContent)).toStrictEqual([
    'Tested in the voice POC · voice→action median',
    ['Gemini 3.6 Flash', 'Google', '1.0 s', false],
    ['Claude Sonnet 4.6', 'Anthropic · not connected', '2.0 s', true],
    ['Qwen3.8-27B', 'Groq · not connected', '1.9 s', true],
    'Other connected models',
    ['Fast brain', 'test', null, false],
    ['Connect a provider…', null, null, false],
  ])
  expect([...menu.querySelectorAll('.voice-recommended')].map((n) => n.parentElement!.querySelector('.voice-model-name')!.textContent)).toStrictEqual(['Gemini 3.6 Flash'])
  act(() => root.unmount()); host.remove()
})

test('phase17 T-I-012 connects directly from the closed Voice model control without a provider', () => {
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host)
  const open = vi.spyOn(useUIStore.getState(), 'openSettings')
  act(() => root.render(<VoiceModelMenu models={[]} selected={null} onSelect={vi.fn()} />))
  expect(host.querySelector('button')!.textContent).toContain('Connect a provider…')
  act(() => host.querySelector('button')!.click())
  expect(open).toHaveBeenCalledWith({ screen: 'global', section: 'connections', anchor: 'ai-models' })
  expect(document.querySelector('[role="menu"]')).toBeNull()
  act(() => root.unmount()); host.remove(); open.mockRestore()
})
