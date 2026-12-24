// A chat that holds its chosen model (Always-On Server Fixes REQ-005, REQ-006 AC5; Test Plan
// §4.2.1, §4.2.2): what the panel says, and where. A model its provider no longer has gets the
// banner with Pick model and the held composer, and no thread row when no send was made; a send
// that is refused keeps its row; a watching screen that opens the chat later shows the same. A joined chat whose model the server has no key for shows the
// server's row, and the held composer repeats that row's sentence.
// always-on-server-fixes
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthProviderStatus } from '../../shared/types'
import { t } from '../../shared/i18n'
import { CodingChatView } from './CodingChatView'
import { handleCodingEvent, useCodingStore, type CodingMessage } from './codingStore'
import { useProviderReadinessStore } from '../../renderer/stores/providerReadinessStore'
import { useControlStore } from '../../renderer/lib/workspace/workspaceControl'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock(import('../../renderer/lib/perf/perfClient'), async importOriginal => ({ ...await importOriginal<typeof import('../../renderer/lib/perf/perfClient')>(), useRenderCount: () => {} }))
vi.mock('./ChatMessageRow', async () => ({
  MessageRow: ({ msg }: { msg: CodingMessage }) => <p data-row>{'text' in msg ? msg.text : ''}</p>,
  ThreadPanelContext: (await import('react')).createContext(undefined),
}))
// The joined workspace's server, by the name its row uses.
vi.mock(import('../../renderer/lib/joinedServer'), () => ({ useJoinedServer: (workspaceId: string | undefined) => workspaceId === 'joined-ws' ? 'home-mac' : null }))

const agentKey = 'cate-direct:held-chat'
const GONE = { provider: 'openai-codex', model: 'gpt-gone' }
const goneText = t('agent:errors.modelGone', { provider: GONE.provider, model: GONE.model })
const goneRef = { key: 'agent:errors.modelGone', params: { provider: GONE.provider, model: GONE.model } }
const noop = () => {}
let host: HTMLDivElement
let root: Root
let openPicker: ReturnType<typeof vi.fn>

function render(workspaceId: string, sessionReady: boolean) {
  act(() => root.render(<CodingChatView
    agentKey={agentKey} workspaceId={workspaceId} rootPath="/repo"
    sessionReady={sessionReady} readyTick={0} onSessionFile={noop} commands={[]} onSlashOpen={noop}
    modelPickerOpen={false} onModelPickerOpenChange={openPicker}
    composerExtras={{ availableModels: [], refreshModels: noop, openProviderSettings: noop,
      worktrees: [], selectedWorktreeId: null, onPickWorktree: noop,
      onCreateWorktree: async () => null, onCheckoutPr: async () => null }}
  />))
}
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
const rows = () => [...host.querySelectorAll('[data-row]')].map(row => row.textContent)
const composer = () => host.querySelector('textarea')!
const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent === name)

beforeEach(() => {
  openPicker = vi.fn()
  const statuses = [{ id: 'openai-codex', connected: true, method: 'oauth' }] as AuthProviderStatus[]
  Object.assign(window.electronAPI, {
    authStatus: vi.fn(async () => statuses),
    authVerify: vi.fn(async (id: string) => ({ id, health: 'ok' })),
    agentListModels: vi.fn(async () => [{ provider: 'openai-codex', id: 'gpt-5.5', label: 'GPT-5.5' }]),
    agentSetModel: vi.fn(async () => { throw Object.assign(new Error(goneText), { code: 'modelGone' }) }),
    agentGetState: vi.fn(async () => null), agentGetSessionStats: vi.fn(async () => null), agentGetForkMessages: vi.fn(async () => []),
    serveSignInState: vi.fn(async () => ({ server: 'home-mac', serverHas: false, localKey: false })),
    onAuthChanged: vi.fn(() => () => {}),
  })
  useProviderReadinessStore.setState({ statuses, loaded: true, verifications: { 'openai-codex': { id: 'openai-codex', health: 'ok' } }, authNonce: 0 })
  useCodingStore.setState({ panels: {} })
  useControlStore.setState({ views: {}, nudge: null })
  useCodingStore.getState().init(agentKey)
  useCodingStore.getState().setSessionReady(agentKey, true)
  useCodingStore.getState().loadMessages(agentKey, [
    { type: 'user', id: 'u', text: 'Draft the summary' },
    { type: 'assistant', id: 'a', text: 'Here is the summary', streaming: false },
  ])
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

/** The chat's model is gone from its provider: the open chat asks the agent to switch, which refuses it. */
async function modelRemoved() {
  useCodingStore.getState().setModel(agentKey, GONE)
  render('ws', true)
  await settle()
  expect(window.electronAPI.agentSetModel).toHaveBeenCalledWith(agentKey, GONE)
  // The agent's own event for that refused switch (codingManager.setModel).
  act(() => { handleCodingEvent(agentKey, { type: 'error', message: goneText, code: 'modelGone', messageRef: goneRef, modelUnavailable: true, switchRefused: true }) })
  await settle()
}

describe('T-E-23.3.08 a chat whose model was removed keeps it, with the banner and the held composer only (DGAP-002, DGAP-003)', () => {
  it('the banner names the model and its button is Pick model, which opens the model picker', async () => {
    await modelRemoved()
    expect(host.textContent).toContain(goneText)
    expect(button(t('settings:common.retry'))).toBeUndefined()
    await act(async () => button(t('agent:readiness.pickModel'))!.click())
    expect(openPicker).toHaveBeenCalledWith(true)
  })

  it('no send was made, so the thread gets no row; the composer is held and repeats the banner', async () => {
    await modelRemoved()
    expect(rows()).toEqual(['Draft the summary', 'Here is the summary'])
    expect(composer().disabled).toBe(true)
    expect(composer().placeholder).toBe(goneText)
  })

  it('a send that the agent refuses on that model still gets its row in the thread', async () => {
    await modelRemoved()
    act(() => { handleCodingEvent(agentKey, { type: 'error', message: goneText, code: 'modelGone', messageRef: goneRef, modelUnavailable: true }) })
    await settle()
    expect(rows()).toEqual(['Draft the summary', 'Here is the summary', goneText])
  })

  it('a watching screen that opens the chat later gets the model and the hold from the server: the banner and the held composer, no row, no switch', async () => {
    useControlStore.getState().set('/repo', { inControl: false, holderName: 'Server Copy', lost: false })
    render('ws', true)
    await settle()
    // What the server sends a screen that opens a chat holding a refused model (codingManager.create's adopt path).
    act(() => {
      handleCodingEvent(agentKey, { type: 'cate_model_changed', model: GONE })
      handleCodingEvent(agentKey, { type: 'error', message: goneText, code: 'modelGone', messageRef: goneRef, modelUnavailable: true, switchRefused: true })
    })
    await settle()
    expect(host.textContent).toContain(goneText)
    expect(rows()).toEqual(['Draft the summary', 'Here is the summary'])
    expect(composer().disabled).toBe(true)
    expect(composer().placeholder).toBe(goneText)
    expect(window.electronAPI.agentSetModel).not.toHaveBeenCalled()
  })
})

describe('T-I-23.3.06 a joined chat whose model the server has no key for: the held composer repeats the server row (DGAP-004)', () => {
  it('the placeholder is the row\'s own sentence, not "No model selected."', async () => {
    useCodingStore.getState().setModel(agentKey, { provider: 'openai', model: 'gpt-4o-mini', method: 'api_key' })
    render('joined-ws', false)
    await settle()
    const sentence = t('agent:modelFailure.serverNoKey', { server: 'home-mac', company: 'OpenAI' })
    expect(host.querySelector('[data-server-sign-in]')?.textContent).toContain(sentence)
    expect(composer().disabled).toBe(true)
    expect(composer().placeholder).toBe(sentence)
  })

  it('the row\'s Switch model opens the model picker, and its click stops there (the picker closes on a click that reaches the page)', async () => {
    useCodingStore.getState().setModel(agentKey, { provider: 'openai', model: 'gpt-4o-mini', method: 'api_key' })
    render('joined-ws', false)
    await settle()
    const reachedPage = vi.fn()
    document.addEventListener('click', reachedPage)
    try {
      await act(async () => button(t('agent:modelFailure.switch'))!.click())
      expect(openPicker).toHaveBeenCalledWith(true)
      expect(reachedPage).not.toHaveBeenCalled()
    } finally { document.removeEventListener('click', reachedPage) }
  })
})

// DGAP-010 (option A, Matt's ruling, 2026-12-11): this computer's own chat (the server's window for a
// joined chat, or any local workspace) whose kept model's provider has no key here.
describe('DGAP-010 a local chat whose kept model has no key here names the key, with Set up in Connections', () => {
  it('the banner and the held composer read "No OpenAI API key on this computer."; the trigger keeps the model; Set up in Connections opens Connections at OpenAI', async () => {
    const { useUIStore } = await import('../../renderer/stores/uiStore')
    const openSettings = vi.spyOn(useUIStore.getState(), 'openSettings').mockImplementation(() => {})
    useCodingStore.getState().setModel(agentKey, { provider: 'openai', model: 'gpt-4o-mini', method: 'api_key' })
    for (const watching of [false, true]) {
      if (watching) useControlStore.getState().set('/repo', { inControl: false, holderName: 'Work Laptop', lost: true })
      render('ws', true)
      await settle()
      const sentence = 'No OpenAI API key on this computer.'
      expect(host.textContent).toContain(sentence)
      expect(host.textContent).not.toContain(t('context:providers.readiness.noModel'))
      expect(host.querySelector('[title="No OpenAI API key on this computer."]')).not.toBeNull()
      expect(composer().disabled).toBe(true)
      expect(composer().placeholder).toBe(sentence)
      expect(host.textContent).toContain('gpt-4o-mini')
      expect(button(t('agent:readiness.pickModel'))).toBeUndefined()
      expect(host.querySelector('[data-server-sign-in]')).toBeNull()
    }
    await act(async () => button(t('agent:readiness.setUpProvider'))!.click())
    expect(openSettings).toHaveBeenCalledWith({ screen: 'global', section: 'connections', anchor: 'openai', startSignIn: false })
    openSettings.mockRestore()
  })
})
