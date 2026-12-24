// Voice Interface Test Plan §4.4.4 — the deck and the stack's size (REQ-037, Build Spec C-21, C-22).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
vi.mock(import('../../../renderer/voice/tones'), () => ({ playTone: vi.fn(), observeVoiceSounds: vi.fn() }))
import type { AgentOverview } from '../../../shared/agentOverview'
import { DEFAULT_SETTINGS } from '../../../shared/types'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { VoiceStack } from './ConversationStack'
import { watchedChatId } from './watched'
import { click, overviewFor, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, WS, type Api, type Rendered } from './test-support/voiceFixtures'

let api: Api
let views: Rendered[] = []
beforeEach(() => { api = stubVoiceElectron() })
afterEach(() => { views.forEach(view => view.unmount()); views = [] })

const since = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString()
const STATES: Record<string, Partial<AgentOverview>> = {
  ask: { status: 'needs-input', since: since(10), activity: 'Which region first?', goal: 'Summarize the release notes draft and flag anything missing from the changelog.' },
  fail: { status: 'failed', since: since(20), goal: 'Pull the Q3 interchange numbers' },
  fin: { status: 'idle', since: since(30), goal: 'Split Beta feedback triage into bugs and feature requests.' },
  work: { status: 'working', since: since(40), activity: 'Reading competitor-a.com/pricing', goal: 'Find the three newest competitor pricing pages' },
  wait: { status: 'waiting-on-sub-agents', since: since(50), goal: 'Rename the launch board columns' },
  late: { status: 'working', since: since(60), goal: 'Draft the partner webinar invite' },
}
function seed(ids: string[], folded: boolean) {
  seedVoice([voiceChat('w'), ...ids.map(id => voiceChat(id))], { watched: 'w', settings: { voiceDeckFolded: folded } })
  useAgentOverviewStore.setState({ workspaces: { [WS]: [overviewFor('w', { status: 'idle' }), ...ids.map(id => overviewFor(id, STATES[id]))] } })
}
function Watching() { return <VoiceStack wsId={WS} rootPath={ROOT} watchedId={watchedChatId(WS)} /> }
async function show() {
  const view = render(<Watching />); views.push(view)
  await settle()
  return { host: view.host, refresh: async () => { act(() => view.root.render(<Watching />)); await settle() } }
}
const css = readFileSync(path.resolve('src/agent/renderer/voice/voice.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (selector: string): string => {
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(match => match[1].trim() === selector)
  if (!found) throw new Error(`no rule ${selector}`)
  return found[2]
}
const edges = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[data-voice-deck-edge]')].map(edge => [edge.getAttribute('data-voice-deck-edge'), edge.getAttribute('data-status')])

test('T-U-105 folded, the front card is the most urgent, with its status, time and one line of goal', async () => {
  seed(['work', 'fin', 'fail', 'ask'], true)
  const { host } = await show()
  const deck = host.querySelector<HTMLElement>('[data-voice-deck]')!
  expect(host.querySelector('[data-voice-stack]')).toBeNull()
  const fronts = deck.querySelectorAll<HTMLElement>('[data-voice-conversation-card]')
  expect(fronts).toHaveLength(1)
  expect(fronts[0].getAttribute('data-voice-conversation-card')).toBe('ask')
  expect(fronts[0].getAttribute('data-place')).toBe('deck')
  expect(fronts[0].querySelector('[data-panel-needs-input]')).not.toBeNull()
  expect(fronts[0].querySelector('[data-voice-card-time]')).not.toBeNull()
  expect(fronts[0].querySelector('[data-voice-card-goal]')!.textContent).toBe(STATES.ask.goal)
  // One line of goal, and no third line.
  expect(fronts[0].querySelector('[data-voice-card-line]')).toBeNull()
  expect(rule('.voice-card[data-place="deck"] .voice-card-goal > span')).toMatch(/overflow: hidden;.*text-overflow: ellipsis; white-space: nowrap/)
  // Opaque, so the edges do not show through it.
  expect(rule('.voice-card[data-place="deck"]')).toContain('background: color-mix(in srgb, var(--voice-card-tone) var(--voice-card-fill), var(--surface-0))')
  expect(rule('.voice-card[data-place="deck"]')).toMatch(/z-index: 6; gap: 6px; padding: 8px 10px 8px 11px/)
})

test('T-U-105 up to three edges behind it, each in its own status colour, and "+N" for every card behind', async () => {
  seed(['ask', 'fail', 'fin'], true)
  let shown = await show()
  expect(edges(shown.host)).toStrictEqual([['fail', 'failed'], ['fin', 'finished']])
  expect(shown.host.querySelector('[data-voice-deck-more]')!.textContent).toBe('+2')
  expect(shown.host.querySelector<HTMLElement>('[data-voice-deck]')!.style.getPropertyValue('--voice-deck-edges')).toBe('2')
  views.pop()!.unmount()

  seed(['ask', 'fail', 'fin', 'work'], true)
  shown = await show()
  expect(edges(shown.host)).toStrictEqual([['fail', 'failed'], ['fin', 'finished'], ['work', 'working']])
  expect(shown.host.querySelector('[data-voice-deck-more]')!.textContent).toBe('+3')
  views.pop()!.unmount()

  // Six others: still three edges, and the count is everything behind the front.
  seed(['ask', 'fail', 'fin', 'work', 'wait', 'late'], true)
  shown = await show()
  expect(edges(shown.host)).toStrictEqual([['fail', 'failed'], ['fin', 'finished'], ['work', 'working']])
  expect(shown.host.querySelector('[data-voice-deck-more]')!.textContent).toBe('+5')
  expect([...shown.host.querySelectorAll<HTMLElement>('[data-voice-deck-edge]')].map(edge => edge.style.getPropertyValue('--voice-deck-edge'))).toStrictEqual(['1', '2', '3'])

  for (const [status, token] of [['working', 'status-working'], ['waiting-on-sub-agents', 'status-waiting'], ['needs-input', 'status-needs-input'], ['failed', 'status-failed'], ['finished', 'status-finished']]) {
    expect(rule(`.voice-deck-edge[data-status="${status}"]`), status).toContain(`--voice-card-tone: var(--${token})`)
  }
  expect(rule('.voice-deck-edge')).toContain('background: color-mix(in srgb, var(--voice-card-tone) 10%, var(--surface-0))')
  expect(rule('.voice-deck-edge')).toMatch(/--voice-card-rule: 45%/)
  expect(rule('.voice-deck-edge[data-status="needs-input"]')).toMatch(/--voice-card-rule: 60%/)
  expect(rule('.voice-deck-edge[data-status="failed"]')).toMatch(/--voice-card-rule: 50%/)
  expect(rule('.voice-deck-edge')).toMatch(/height: 20px; border-radius: 9px 9px 0 0/)
  expect(rule('.voice-deck-edge')).toContain('border-bottom: 0')
  expect(rule('.voice-deck')).toContain('padding: calc(8px + var(--voice-deck-edges) * 8px) 8px 8px')
})

test('T-U-105 with exactly one other conversation there is nothing to fold: its card shows, with no deck and no handle', async () => {
  seed(['fin'], true)
  const { host } = await show()
  expect(host.querySelector('[data-voice-deck]')).toBeNull()
  expect(host.querySelector('[data-voice-deck-handle]')).toBeNull()
  const card = host.querySelector<HTMLElement>('[data-voice-conversation-card="fin"]')!
  expect(card.getAttribute('data-place')).toBe('stack')
  // The setting is untouched: it applies again when there is something to fold.
  expect(useSettingsStore.getState().voiceDeckFolded).toBe(true)
})

test('T-U-105 ✓ is on open cards only', async () => {
  seed(['fin', 'fail'], true)
  let shown = await show()
  expect(shown.host.querySelector('[data-voice-deck]')).not.toBeNull()
  expect(shown.host.querySelectorAll('[data-voice-card-clear]')).toHaveLength(0)
  views.pop()!.unmount()
  seed(['fin', 'fail'], false)
  shown = await show()
  expect(shown.host.querySelectorAll('[data-voice-card-clear]')).toHaveLength(2)
})

test('T-U-105 clicking the deck opens the stack; the handle under the open stack folds it; the setting is kept', async () => {
  expect(DEFAULT_SETTINGS.voiceDeckFolded).toBe(false)
  seed(['ask', 'fin', 'work'], false)
  const { host, refresh } = await show()
  // Open by default, with the handle beneath.
  expect(host.querySelector('[data-voice-stack]')).not.toBeNull()
  const handle = host.querySelector<HTMLElement>('[data-voice-deck-handle]')!
  expect(host.querySelector('[data-voice-stack]')!.nextElementSibling).toBe(handle)
  click(handle.querySelector('[data-voice-deck-fold]'))
  expect(useSettingsStore.getState().voiceDeckFolded).toBe(true)
  expect(api.settingsSet).toHaveBeenLastCalledWith('voiceDeckFolded', true)
  await refresh()
  expect(host.querySelector('[data-voice-stack]')).toBeNull()
  // Anywhere on the deck: an edge…
  click(host.querySelector('[data-voice-deck-edge]'))
  expect(useSettingsStore.getState().voiceDeckFolded).toBe(false)
  expect(api.settingsSet).toHaveBeenLastCalledWith('voiceDeckFolded', false)
  // …and opening the deck watches nothing.
  expect(watchedChatId(WS)).toBe('w')
  await refresh()
  expect(host.querySelector('[data-voice-deck]')).toBeNull()
  // …or the front card.
  click(host.querySelector('[data-voice-deck-fold]'))
  await refresh()
  click(host.querySelector('[data-voice-deck] [data-voice-conversation-card]'))
  expect(useSettingsStore.getState().voiceDeckFolded).toBe(false)
  expect(watchedChatId(WS)).toBe('w')
  expect(rule('.voice-deck-handle-pill')).toMatch(/width: 44px; height: 14px; border-radius: 7px; background: var\(--surface-3\)/)
  expect(rule('.voice-deck-handle')).toMatch(/justify-content: center; margin-top: -1px; padding: 0 0 4px; border-bottom: 1px solid var\(--border-subtle\)/)
  expect(rule('.voice-stack[data-foldable="true"]')).toContain('border-bottom: 0')
})

test('T-U-105 the stack area is capped at 40% of the view and scrolls from the bottom', async () => {
  expect(rule('.voice-stack')).toMatch(/justify-content: flex-end; gap: 6px; max-height: 40%/)
  expect(rule('.voice-stack')).toMatch(/padding: 8px; border-bottom: 1px solid var\(--border-subtle\); background: var\(--surface-0\)/)
  expect(rule('.voice-stack-cards')).toContain('overflow-y: auto')
  expect(rule('.voice-stack[data-over="true"] .voice-stack-cards')).toContain('mask-image: linear-gradient(to bottom, transparent 0, #000 34px)')
  seed(['ask', 'fail', 'fin', 'work', 'wait', 'late'], false)
  // jsdom lays nothing out: give the scrolling area a height its cards exceed.
  const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.hasAttribute('data-voice-stack-cards') ? 300 : 0 })
  const content = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.hasAttribute('data-voice-stack-cards') ? 520 : 0 })
  const { host } = await show()
  const area = host.querySelector<HTMLElement>('[data-voice-stack-cards]')!
  expect(host.querySelector('[data-voice-stack]')!.getAttribute('data-over')).toBe('true')
  // Kept at the bottom, where the most urgent cards are.
  expect(area.scrollTop).toBe(520)
  expect([...area.children].at(-1)!.getAttribute('data-voice-conversation-card')).toBe('ask')
  height.mockRestore(); content.mockRestore()
})

test('T-U-105 a stack that fits does not fade', async () => {
  seed(['fin', 'work'], false)
  const { host } = await show()
  expect(host.querySelector('[data-voice-stack]')!.getAttribute('data-over')).toBe('false')
})
