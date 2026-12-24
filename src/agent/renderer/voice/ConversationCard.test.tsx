// Test Plan: voice-interface §4.4.2
import { BRAND } from '../../../shared/brand'
// Voice Interface Test Plan §4.4.2 — the conversation card (REQ-035, Build Spec C-20).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import type { AgentOverview } from '../../../shared/agentOverview'
import { AGENT_ERROR_CODES, AGENT_HOST_FAILURE_CODES, agentFailureRef, type AgentFailureCode } from '../../../shared/agentErrorMessage'
import { englishText } from '../../../shared/i18n'
import { formatAgentDuration } from '../../../shared/agentFormat'
import { formatTime } from '../chatShared'
import { ConversationCard, type CardPlace } from './ConversationCard'
import { cardModel, plainFailure } from './conversationCards'
import { click, overviewFor, render, stubVoiceElectron, voiceChat, voiceRecord, type Rendered } from './test-support/voiceFixtures'

const NOW = new Date(2026, 8, 29, 14, 10, 0).getTime()
const at = (minutesAgo: number) => NOW - minutesAgo * 60_000
const GOAL = 'Summarize the release notes draft and flag anything missing from the changelog, then list what the beta testers asked for that is still not in it.'

let views: Rendered[] = []
beforeEach(() => { stubVoiceElectron() })
afterEach(() => { views.forEach(view => view.unmount()); views = [] })

function show(status: AgentOverview['status'], patch: Partial<AgentOverview> = {}, options: { place?: CardPlace; chat?: Parameters<typeof voiceChat>[1]; onClear?: (() => void) | null } = {}) {
  const chat = voiceChat('c1', options.chat)
  const model = cardModel(chat, overviewFor('c1', { status, goal: GOAL, since: new Date(at(3)).toISOString(), ...patch }))
  const onOpen = vi.fn()
  const onClear = options.onClear === null ? undefined : options.onClear ?? vi.fn()
  const view = render(<ConversationCard model={model} place={options.place ?? 'stack'} now={NOW} onOpen={onOpen} onClear={onClear} />)
  views.push(view)
  return { card: view.host.querySelector<HTMLElement>('[data-voice-conversation-card]')!, onOpen, onClear, model }
}

const css = readFileSync(path.resolve('src/agent/renderer/voice/voice.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (selector: string): string => {
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(match => match[1].trim() === selector)
  if (!found) throw new Error(`no rule ${selector}`)
  return found[2]
}

test('T-U-103 each status tints the card in its own colour, at the redline\'s strengths, with no edge bar', () => {
  expect(rule('.voice-card')).toContain('border: 1px solid color-mix(in srgb, var(--voice-card-tone) var(--voice-card-rule), transparent)')
  expect(rule('.voice-card')).toContain('background: color-mix(in srgb, var(--voice-card-tone) var(--voice-card-fill), transparent)')
  expect(rule('.voice-card')).toMatch(/--voice-card-fill: 8%; --voice-card-rule: 40%/)
  expect(rule('.voice-card')).toMatch(/padding: 8px 10px 9px 11px; border-radius: 10px/)
  const tones = { working: 'status-working', 'waiting-on-sub-agents': 'status-waiting', 'needs-input': 'status-needs-input', failed: 'status-failed', finished: 'status-finished' }
  for (const [status, token] of Object.entries(tones)) expect(rule(`.voice-card[data-status="${status}"]`), status).toContain(`--voice-card-tone: var(--${token})`)
  expect(rule('.voice-card[data-status="needs-input"]')).toMatch(/--voice-card-fill: 12%; --voice-card-rule: 60%/)
  expect(rule('.voice-card[data-status="needs-input"]')).toContain('0 0 0 3px color-mix(in srgb, var(--status-needs-input) 10%, transparent)')
  expect(rule('.voice-card[data-status="failed"]')).toMatch(/--voice-card-fill: 9%; --voice-card-rule: 50%/)
  // Working, waiting and finished keep the base strengths.
  for (const status of ['working', 'waiting-on-sub-agents', 'finished']) expect(rule(`.voice-card[data-status="${status}"]`)).not.toMatch(/fill|rule/)
  // No edge bar on any card: the watched conversation's bar is the header's, and its row's in the nav.
  for (const [selector, body] of [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => [match[1].trim(), match[2]])) {
    if (!selector.startsWith('.voice-card')) continue
    expect(body, selector).not.toMatch(/border-left/)
    expect(body, selector).not.toMatch(/inset/)
  }
  for (const [status, display] of [['working', 'working'], ['waiting-on-sub-agents', 'waiting-on-sub-agents'], ['needs-input', 'needs-input'], ['failed', 'failed'], ['idle', 'finished']] as const) {
    const { card } = show(status)
    expect(card.getAttribute('data-status')).toBe(display)
    expect(card.style.borderLeft).toBe('')
    expect(card.style.boxShadow).toBe('')
    expect(card.hasAttribute('data-watched')).toBe(false)
  }
})

test('T-U-103 the top line is the status chip — or the Needs You pill — and the time', () => {
  for (const [status, word] of [['working', 'Working'], ['waiting-on-sub-agents', 'Waiting on sub-agents'], ['failed', 'Failed'], ['idle', 'Finished']] as const) {
    const { card } = show(status)
    const top = card.querySelector('.voice-card-top')!
    expect(top.querySelector('[data-voice-card-status]')!.textContent, status).toBe(word)
    expect(top.querySelector('[data-panel-needs-input]'), status).toBeNull()
    expect(top.querySelector('[data-voice-card-time]'), status).not.toBeNull()
  }
  // Finished is sky blue with a filled dot; the status underneath is still idle.
  const finished = show('idle').card
  expect(finished.querySelector('[data-status-display="finished"]')).not.toBeNull()
  expect(finished.querySelector('[data-agent-status]')!.getAttribute('data-agent-status')).toBe('idle')
  // Needs you: Phase 9's one pill, 24px, and no chip.
  const asking = show('needs-input', { activity: 'Should I include the unreleased items?', activityKind: 'question' }).card
  const pill = asking.querySelector<HTMLElement>('[data-panel-needs-input]')!
  expect(pill.textContent).toBe('Needs You')
  expect(pill.style.height).toBe('24px')
  expect(asking.querySelector('[data-voice-card-status]')).toBeNull()
})

test('T-U-103 the full goal is shown, wrapped and never clamped', () => {
  const { card } = show('working')
  const goal = card.querySelector<HTMLElement>('[data-voice-card-goal]')!
  expect(goal.textContent).toBe(GOAL)
  expect(GOAL.length).toBeGreaterThan(110)
  expect(goal.querySelector('svg')).not.toBeNull()
  for (const selector of ['.voice-card-goal', '.voice-card-goal > span']) expect(rule(selector), selector).not.toMatch(/line-clamp|text-overflow|white-space: nowrap|overflow: hidden|max-height/)
  expect(rule('.voice-card-goal')).toMatch(/font-size: 12\.5px; font-weight: 600; line-height: 17\.5px/)
  // A conversation with no goal yet shows no placeholder in its place.
  const untitled = cardModel(voiceChat('c2'), overviewFor('c2', { status: 'working', goal: null }))
  const view = render(<ConversationCard model={untitled} place="stack" now={NOW} onOpen={() => {}} />); views.push(view)
  expect(view.host.querySelector('[data-voice-card-goal]')).toBeNull()
  expect(view.host.textContent).not.toMatch(/goal|New conversation/i)
})

test('T-U-103 a third line only while it says something live: the activity, the question, or why it failed', () => {
  const working = show('working', { activity: 'Reading competitor-a.com/pricing', activityKind: 'browser' }).card
  expect(working.querySelector('[data-voice-card-line]')!.getAttribute('data-voice-card-line')).toBe('activity')
  expect(working.querySelector('[data-voice-card-line]')!.textContent).toBe('Reading competitor-a.com/pricing')
  expect(working.querySelector('[data-activity-glyph="browser"]')).not.toBeNull()
  const waiting = show('waiting-on-sub-agents', { activity: 'Waiting on Board summariser', activityKind: 'wait' }).card
  expect(waiting.querySelector('[data-voice-card-line="activity"]')!.textContent).toBe('Waiting on Board summariser')
  const asking = show('needs-input', { activity: 'Should I include the unreleased items?', activityKind: 'question' }).card
  expect(asking.querySelector('[data-voice-card-line="question"]')!.textContent).toBe('Should I include the unreleased items?')
  // A question and a reason carry the concept's mark, 12px; an activity its own tool glyph, if it has one.
  expect(asking.querySelector('[data-voice-card-line] [data-voice-card-line-mark]')!.getAttribute('width')).toBe('12')
  expect(working.querySelector('[data-voice-card-line-mark]')).toBeNull()
  expect(rule('.voice-card-line > svg')).toContain('color: var(--text-muted)')
  expect(rule('.voice-card-line[data-voice-card-line="question"]')).toContain('color: var(--text-primary)')
  const failed = show('failed', { activity: null, failure: { source: 'turn-error', text: '500 Internal Server Error {"trace":"upstream-7731"}' } }).card
  expect(failed.querySelector('[data-voice-card-line="reason"]')!.textContent).toBe('The model returned an error')
  expect(failed.querySelector('[data-voice-card-line] [data-voice-card-line-mark]')).not.toBeNull()
  expect(failed.textContent).not.toMatch(/500|trace|upstream/)
  // Cut off by a quit: failed, and it says so.
  const cut = show('idle', {}, { chat: { voice: voiceRecord({ interrupted: { at: at(9), lastUserMessage: 'Go on' } }) } }).card
  expect(cut.getAttribute('data-status')).toBe('failed')
  expect(cut.querySelector('[data-voice-card-status]')!.textContent).toBe('Failed')
  expect(cut.querySelector('[data-voice-card-line="reason"]')!.textContent).toBe(`${BRAND.name} quit before this finished`)
  // Finished says nothing more, even if the agent left a last activity behind.
  expect(show('idle', { activity: 'Replied · waiting for your next message', activityKind: 'reply' }).card.querySelector('[data-voice-card-line]')).toBeNull()
  // Nothing to say is no line, not an empty one.
  expect(show('working', { activity: null }).card.querySelector('[data-voice-card-line]')).toBeNull()
  // One line, cut with an ellipsis.
  expect(rule('.voice-card-line > span')).toMatch(/overflow: hidden; text-overflow: ellipsis; white-space: nowrap/)
  expect(rule('.voice-card-line')).toMatch(/padding-left: 20px; font-size: 11px/)
})

test('T-U-103 reasons are plain words: a provider\'s raw error is never shown, the agent\'s own words are', () => {
  expect(plainFailure('401 Unauthorized')).toBe("The model's provider rejected the sign-in")
  expect(plainFailure('429 rate limit exceeded')).toBe("The model's provider is limiting requests right now")
  expect(plainFailure('fetch failed: ECONNRESET')).toBe("Couldn't reach the model's provider")
  expect(plainFailure('Error: something {"code":17}')).toBe('The model returned an error')
  expect(plainFailure(undefined)).toBe('The model returned an error')
  expect(plainFailure('The Q3 interchange file is not in this workspace')).toBe('The Q3 interchange file is not in this workspace')
})

test('a coded failure is classified by its code, with the wording its English gave; a record without a code goes by its text', () => {
  const coded: Array<[AgentFailureCode, Record<string, string | number> | undefined, string]> = [
    ['modelGone', { provider: 'acme', model: 'm-1' }, 'Its model is no longer available'],
    ['rateLimited', undefined, "The model's provider is limiting requests right now"],
    ['piTimeout', { command: 'prompt' }, "Couldn't reach the model's provider"],
    ['processEnded', undefined, 'The agent stopped'],
    ['piExitedDuringStartup', undefined, 'The agent stopped'],
    ['noSession', { panelId: 'p1' }, 'The agent stopped'],
    ['queuedSessionEnded', undefined, 'The agent stopped'],
    ['sessionEndedBeforeQueue', undefined, 'The agent stopped'],
  ]
  for (const [code, params, shown] of coded) {
    const english = englishText(agentFailureRef(code, params))
    // The code decides, whatever the text says; the same record saved without a code reads the same.
    expect(plainFailure('anything at all', code), code).toBe(shown)
    expect(plainFailure(english), code).toBe(shown)
    expect(plainFailure(english, code), code).toBe(shown)
  }
  // Every other code keeps what its text gives today.
  for (const code of [...AGENT_ERROR_CODES, ...AGENT_HOST_FAILURE_CODES]) {
    const english = englishText(agentFailureRef(code, { code: 1, provider: 'acme', model: 'm-1', command: 'prompt', panelId: 'p1' }))
    expect(plainFailure(english, code), code).toBe(plainFailure(english))
  }
  expect(plainFailure('Agent process exited (code 1).\nError: 401 invalid api key', 'processExited')).toBe("The model's provider rejected the sign-in")
  expect(plainFailure('Agent process exited (code 1).', 'processExited')).toBe('The agent stopped')
  // On the card: the code travels on the overview's failure record.
  const line = (failure: AgentOverview['failure']) => show('failed', { failure }).card.querySelector('[data-voice-card-line="reason"]')!.textContent
  expect(line({ source: 'turn-error', text: 'Queued agent session ended', code: 'queuedSessionEnded' })).toBe('The agent stopped')
  expect(line({ source: 'turn-error', text: 'Queued agent session ended' })).toBe('The agent stopped')
  expect(line({ source: 'turn-error', text: '429 rate limit exceeded' })).toBe("The model's provider is limiting requests right now")
})

test('T-U-103 a stopwatch and the time in state while working, waiting or needing you', () => {
  for (const status of ['working', 'waiting-on-sub-agents', 'needs-input'] as const) {
    const { card } = show(status, { since: new Date(at(3)).toISOString() })
    const time = card.querySelector('[data-voice-card-time]')!
    expect(time.getAttribute('data-voice-card-time'), status).toBe('elapsed')
    expect(time.querySelector('[data-voice-card-elapsed]')!.textContent, status).toBe(formatAgentDuration(3 * 60_000))
    expect(time.textContent, status).toBe('3m')
    expect(time.querySelector('[data-voice-card-clock]'), status).toBeNull()
    expect(time.querySelector('svg')!.getAttribute('width'), status).toBe('10')
  }
  expect(show('working', { since: new Date(at(125)).toISOString() }).card.querySelector('[data-voice-card-elapsed]')!.textContent).toBe('2h 5m')
})

test('T-U-103 a clock and the wall-clock time it finished or failed', () => {
  for (const status of ['idle', 'failed'] as const) {
    const { card } = show(status, { since: new Date(at(6)).toISOString() })
    const time = card.querySelector('[data-voice-card-time]')!
    expect(time.getAttribute('data-voice-card-time'), status).toBe('clock')
    expect(time.querySelector('[data-voice-card-clock]')!.textContent, status).toBe(formatTime(at(6)))
    expect(time.querySelector('[data-voice-card-elapsed]'), status).toBeNull()
  }
  // The two glyphs differ: a stopwatch is not a clock.
  const stopwatch = show('working').card.querySelector('[data-voice-card-time] svg')!.innerHTML
  const clock = show('idle').card.querySelector('[data-voice-card-time] svg')!.innerHTML
  expect(stopwatch).not.toBe(clock)
  expect(rule('.voice-card-time')).toMatch(/font-size: 10px/)
  expect(rule('.voice-card-time')).toContain('monospace')
  expect(rule('.voice-card-time > svg')).toContain('opacity: .85')
})

test('T-U-103 ✓ is on finished and failed cards only, and clears without opening', () => {
  for (const status of ['working', 'waiting-on-sub-agents', 'needs-input'] as const) expect(show(status).card.querySelector('[data-voice-card-clear]'), status).toBeNull()
  for (const status of ['idle', 'failed'] as const) {
    const { card, onOpen, onClear } = show(status)
    const clear = card.querySelector<HTMLElement>('[data-voice-card-clear]')!
    expect(clear, status).not.toBeNull()
    expect(clear.querySelector('svg')!.getAttribute('width')).toBe('11')
    click(clear)
    expect(onClear).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
  }
  expect(rule('.voice-card-clear')).toMatch(/width: 18px; height: 18px; border-radius: 5px; border: 1px solid var\(--border-strong\)/)
  // A card with no way to clear shows no ✓.
  expect(show('idle', {}, { onClear: null }).card.querySelector('[data-voice-card-clear]')).toBeNull()
})

test('T-U-103 clicking anywhere but ✓ opens the conversation — the pill too — and takes no focus', () => {
  const { card, onOpen } = show('needs-input', { activity: 'Which region first?' })
  click(card.querySelector('[data-voice-card-goal]'))
  expect(onOpen).toHaveBeenCalledTimes(1)
  click(card.querySelector('[data-panel-needs-input]'))
  expect(onOpen).toHaveBeenCalledTimes(2)
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  card.dispatchEvent(down)
  expect(down.defaultPrevented).toBe(true)
  expect(rule('.voice-card')).toContain('cursor: pointer')
  expect(css).not.toMatch(/\.voice-card:hover/)
})

test('T-U-103 one card everywhere: the deck shows one line of goal and no clear button', () => {
  const deck = show('working', { activity: 'Reading competitor-a.com/pricing' }, { place: 'deck' }).card
  expect(deck.getAttribute('data-place')).toBe('deck')
  expect(deck.querySelector('[data-voice-card-goal]')!.textContent).toBe(GOAL)
  expect(deck.querySelector('[data-voice-card-line]')).toBeNull()
  expect(rule('.voice-card[data-place="deck"] .voice-card-goal > span')).toMatch(/text-overflow: ellipsis; white-space: nowrap/)
  expect(show('idle', {}, { place: 'deck' }).card.querySelector('[data-voice-card-clear]')).toBeNull()
})
