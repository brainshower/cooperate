// Test Plan: voice-interface §4.3.11
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
vi.mock('../../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { conversationTitle, newConversationTitle, showsHeader } from './conversationTitle'
import { installVoiceConversations } from './voiceConversations'
import { VoiceView } from './VoiceView'
import { overviewFor, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, voiceRecord, WS, type Rendered } from './test-support/voiceFixtures'

let uninstall: () => void
let views: Rendered[] = []
beforeEach(() => { stubVoiceElectron(); uninstall = installVoiceConversations() })
afterEach(() => { uninstall(); views.forEach(view => view.unmount()); views = [] })

test('T-U-091 the goal is the title: live from the agent, else as kept on the chat', () => {
  const chat = voiceChat('c1')
  expect(conversationTitle(chat, overviewFor('c1', { goal: 'Split Beta feedback triage' }))).toBe('Split Beta feedback triage')
  // Kept on the chat for the card and for history, when the agent is not running.
  expect(conversationTitle({ ...chat, title: 'Split Beta feedback triage' }, undefined)).toBe('Split Beta feedback triage')
  expect(conversationTitle({ ...chat, title: 'Split Beta feedback triage' }, overviewFor('c1', { goal: 'Plan the webinar' }))).toBe('Plan the webinar')
  // No goal yet: no title, and nothing stands in for one.
  expect(chat.title).toBe(newConversationTitle())
  expect(conversationTitle(chat, overviewFor('c1', { goal: null }))).toBeNull()
  expect(conversationTitle(chat, undefined)).toBeNull()
  expect(conversationTitle(null)).toBeNull()
  // A typed chat keeps the title its first words gave it.
  expect(conversationTitle({ title: 'update readme' }, undefined)).toBe('update readme')
})

test("T-U-091 no goal → the view's no-header rule; a goal and a status → the header", () => {
  const chat = voiceChat('c1')
  expect(showsHeader(chat, overviewFor('c1', { goal: null }))).toBe(false)
  expect(showsHeader(chat, undefined)).toBe(false)
  expect(showsHeader(null, overviewFor('c1'))).toBe(false)
  expect(showsHeader(chat, overviewFor('c1'))).toBe(true)
  // A conversation cut off by a quit shows its header before its agent is back.
  expect(showsHeader({ ...chat, voice: voiceRecord({ interrupted: { at: 1, lastUserMessage: 'q' } }) }, undefined)).toBe(true)
})

test('T-U-091 the header shows the goal, and the goal is kept as the chat title', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  const view = render(<VoiceView wsId={WS} rootPath={ROOT} />); views.push(view)
  await settle(10)
  // Before the agent has a goal: no header block, and no placeholder.
  expect(view.host.querySelector('[data-voice-header]')).toBeNull()
  expect(view.host.textContent).not.toContain('No goal yet')
  useAgentOverviewStore.setState({ workspaces: { [WS]: [overviewFor('c1', { goal: 'Split Beta feedback triage into bugs and feature requests.' })] } })
  await settle(10)
  expect(view.host.querySelector('[data-voice-header] [data-header-goal]')!.textContent).toBe('Split Beta feedback triage into bugs and feature requests.')
  expect(useChatsStore.getState().getChat(ROOT, 'c1')!.title).toBe('Split Beta feedback triage into bugs and feature requests.')
  // The user changes direction: the title follows the goal.
  useAgentOverviewStore.setState({ workspaces: { [WS]: [overviewFor('c1', { goal: 'Plan the partner webinar' })] } })
  await settle(10)
  expect(view.host.querySelector('[data-header-goal]')!.textContent).toBe('Plan the partner webinar')
  expect(useChatsStore.getState().getChat(ROOT, 'c1')!.title).toBe('Plan the partner webinar')
})
