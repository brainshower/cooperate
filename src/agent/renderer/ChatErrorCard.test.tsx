// Test Plans: remote-connection §4.5.3, remote-connection §4.5.4, always-on-server-fixes §4.2.1, always-on-server-fixes §4.3.1, always-on-server §4.3.1, always-on-server §4.4.4
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import { ChatThread } from './ChatThread'
import { MessageRow } from './ChatMessageRow'
import { ModelFailureContext } from './ModelFailureContext'
import { ServerSignInRow } from './ChatErrorCard'
import { useUIStore } from '../../renderer/stores/uiStore'
import { agentErrorText, agentFailure } from '../../shared/agentErrorMessage'
import { handleCodingEvent, useCodingStore } from './codingStore'
import type { CateAgentModelRef } from '../../shared/types'

const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
afterEach(() => { act(() => root?.unmount()); host.replaceChildren(); host.remove(); vi.restoreAllMocks() })

test('explains an unrecoverable tool call and keeps its original details on expansion', () => {
  const raw = 'Model output contains an unrecoverable tool call. Previously delivered tool calls must not be executed again on retry.'
  document.body.append(host); root = createRoot(host)
  act(() => root.render(<MessageRow msg={{ type: 'system', id: 'error', kind: 'error', text: raw }} />))
  expect(host.textContent).toContain('Earlier tool actions may already have run')
  expect(host.textContent).toContain('Review the recent tool results and workspace changes')
  expect(host.textContent).not.toContain(raw)
  act(() => host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
  expect(host.textContent).toContain(raw)
})

test('shows actionable known errors and keeps unknown causes honest', () => {
  document.body.append(host); root = createRoot(host)
  act(() => root.render(<MessageRow msg={{ type: 'system', id: 'error', kind: 'error', text: 'HTTP 429 rate_limit_exceeded' }} />))
  expect(host.textContent).toContain('rate-limiting')
  act(() => root.render(<MessageRow msg={{ type: 'system', id: 'error', kind: 'error', text: 'unrecognized diagnostic' }} />))
  expect(host.textContent).toContain('unknown reason')
  act(() => host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
  expect(host.textContent).toContain('unrecognized diagnostic')
})

test('keeps provider-card actions and exposes their original technical detail', () => {
  document.body.append(host); root = createRoot(host)
  act(() => root.render(<MessageRow msg={{ type: 'system', id: 'error', kind: 'error', failureCode: 'authFailed', text: 'HTTP 401 rejected credential', failingModel: { provider: 'openai', model: 'test', method: 'api_key' } }} />))
  expect(host.textContent).toContain('Open Connections')
  expect(host.querySelector('details summary')?.textContent).toBe('Technical details')
  expect(host.querySelector('details pre')?.textContent).toBe('HTTP 401 rejected credential')
})
function show(code: 'authFailed'|'planLimit'|'providerUnreachable', model: CateAgentModelRef) {
  document.body.append(host); root=createRoot(host)
  const retry=vi.fn()
  act(()=>root.render(<ModelFailureContext.Provider value={{retry}}><MessageRow msg={{type:'system',id:'failed-turn',kind:'error',failureCode:code,text:agentErrorText(code),failingModel:model}} /></ModelFailureContext.Provider>))
  return retry
}
test.each([
  ['anthropic','Claude'],['openai-codex','ChatGPT'],['github-copilot','GitHub Copilot'],
])('phase17 T-I-156 names %s subscription limits and only switches on request',(provider,subscription)=>{
  const retry=show('planLimit',{provider,model:'failed-model',method:'oauth'})
  expect(host.textContent).toContain(`your ${subscription} plan's limit`)
  expect(retry).not.toHaveBeenCalled()
  act(()=>host.querySelector('button')!.click())
  expect(retry).toHaveBeenCalledExactlyOnceWith('failed-turn',true)
})
test('phase17 T-I-156 sends expired sign-in to its exact subscription row',()=>{
  const open=vi.spyOn(useUIStore.getState(),'openSettings')
  show('authFailed',{provider:'openai-codex',model:'failed-model',method:'oauth'})
  expect(host.textContent).toContain('Your ChatGPT sign-in expired.')
  act(()=>host.querySelector('button')!.click())
  expect(open).toHaveBeenCalledWith({screen:'global',section:'connections',anchor:'openai-codex-subscription',startSignIn:true})
})
test('phase17 T-I-156 names the failing API company and links Connections',()=>{
  const open=vi.spyOn(useUIStore.getState(),'openSettings')
  show('authFailed',{provider:'openai',model:'failed-model',method:'api_key'})
  expect(host.textContent).toContain("OpenAI didn't accept your API key.")
  act(()=>host.querySelector('button')!.click())
  expect(open).toHaveBeenCalledWith({screen:'global',section:'connections',anchor:'openai',startSignIn:false})
})
test('phase17 T-I-156 offers explicit retry or switch for an unreachable endpoint',()=>{
  const retry=show('providerUnreachable',{provider:'my-endpoint',model:'failed-model',method:'custom',endpointName:'Local lab'})
  expect(host.textContent).toContain("Can't reach Local lab right now.")
  const buttons=host.querySelectorAll('button')
  expect(retry).not.toHaveBeenCalled()
  act(()=>buttons[0].click()); expect(retry).toHaveBeenLastCalledWith('failed-turn',false)
  act(()=>buttons[1].click()); expect(retry).toHaveBeenLastCalledWith('failed-turn',true)
})
test('phase17 T-I-156 unreachable Anthropic names the company and offers Try again and Switch model', () => {
  const retry = show('providerUnreachable', { provider: 'anthropic', model: 'failed-model', method: 'api_key' })
  expect(host.textContent).toContain("Can't reach Anthropic right now.")
  const labels = [...host.querySelectorAll('button')].map(button => button.textContent)
  expect(labels).toStrictEqual(['Try again', 'Switch model'])
  expect(retry).not.toHaveBeenCalled()
})
test('phase17 T-I-156 uses key quota wording for OpenAI API usage limits',()=>{
  show('planLimit',{provider:'openai',model:'failed-model',method:'api_key'})
  expect(host.textContent).toContain('Your OpenAI API key has reached its usage limit.')
})

test.each([
  ['anthropic', 'Claude', 'anthropic'],
  ['github-copilot', 'GitHub Copilot', 'github-copilot-subscription'],
])('phase17 T-I-156 expired %s names its subscription and starts sign-in at the exact row', (provider, subscription, anchor) => {
  const open=vi.spyOn(useUIStore.getState(),'openSettings')
  show('authFailed',{provider,model:'failed-model',method:'oauth'})
  expect(host.textContent).toContain(`Your ${subscription} sign-in expired.`)
  expect(host.querySelectorAll('button')).toHaveLength(1)
  expect(host.querySelector('button')!.textContent).toBe('Sign in again')
  act(()=>host.querySelector('button')!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith({screen:'global',section:'connections',anchor,startSignIn:true})
})
test.each(['anthropic','openai'])('phase17 T-I-156 rejected %s key uses the failing company and only opens Connections', provider => {
  const open=vi.spyOn(useUIStore.getState(),'openSettings')
  const company=provider==='anthropic'?'Anthropic':'OpenAI'
  show('authFailed',{provider,model:'failed-model',method:'api_key'})
  expect(host.textContent).toContain(`${company} didn't accept your API key.`)
  expect(host.querySelectorAll('button')).toHaveLength(1)
  expect(host.querySelector('button')!.textContent).toBe('Open Connections')
  act(()=>host.querySelector('button')!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith({screen:'global',section:'connections',anchor:provider,startSignIn:false})
})
test('phase17 T-I-156 API quota card offers only Switch model and waits for the action',()=>{
  const retry=show('planLimit',{provider:'openai',model:'failed-model',method:'api_key'})
  expect(host.textContent).toContain('Your OpenAI API key has reached its usage limit.')
  expect(host.querySelectorAll('button')).toHaveLength(1)
  expect(host.querySelector('button')!.textContent).toBe('Switch model')
  expect(retry).not.toHaveBeenCalled()
  act(()=>host.querySelector('button')!.click())
  expect(retry).toHaveBeenCalledExactlyOnceWith('failed-turn',true)
})

test.each(['authFailed','planLimit','providerUnreachable'] as const)('phase17 T-I-156 %s current-turn card suppresses raw exhausted-retry text while active retries remain',code=>{
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}})
  vi.stubGlobal('IntersectionObserver',class{observe(){} disconnect(){}})
  document.body.append(host);root=createRoot(host)
  const messages=[{type:'user' as const,id:'u',text:'Failed question'},{type:'system' as const,id:'error',kind:'error' as const,failureCode:code,text:agentErrorText(code),failingModel:{provider:'anthropic',model:'first',method:'api_key' as const}}]
  act(()=>root.render(<ChatThread messages={messages} running={false} scrollKey="phase17-classified" retry={{active:false,finalError:'connect ECONNREFUSED /secret/raw'}}/>))
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1)
  expect(host.textContent).not.toContain('Retries exhausted')
  expect(host.textContent).not.toContain('/secret/raw')
  act(()=>root.render(<ChatThread messages={messages} running scrollKey="phase17-classified" retry={{active:true,attempt:2,maxAttempts:3,delayMs:1000}}/>))
  expect(host.textContent).toContain('Retrying')
  vi.unstubAllGlobals()
})
test('phase17 T-I-156 an older classified card does not hide the current unclassified exhausted failure',()=>{
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}})
  vi.stubGlobal('IntersectionObserver',class{observe(){} disconnect(){}})
  document.body.append(host);root=createRoot(host)
  act(()=>root.render(<ChatThread messages={[{type:'system',id:'old',kind:'error',failureCode:'planLimit',text:agentErrorText('planLimit'),failingModel:{provider:'openai',model:'first',method:'api_key'}},{type:'user',id:'new',text:'Another turn'},{type:'system',id:'unknown',kind:'error',text:'Unknown provider error'}]} running={false} scrollKey="phase17-unclassified" retry={{active:false,finalError:'Unknown provider error'}}/>))
  expect(host.textContent).toContain('Retries exhausted')
  expect(host.querySelector('details pre')?.textContent).toBe('Unknown provider error')
  vi.unstubAllGlobals()
})

test('phase17 T-I-156 unknown sign-in providers use their own readable name',()=>{
 show('authFailed',{provider:'new-company',model:'test',method:'oauth'})
 expect(host.textContent).toContain('Your New Company sign-in expired.')
 expect(host.textContent).not.toContain('GitHub Copilot')
})
test('phase17 T-I-156 company and subscription names come from localized resources',async()=>{
 const {i18n}=await import('../../shared/i18n')
 const previous=i18n.getResource('en','agent','modelFailure.companyNames.anthropic')
 const subscription=i18n.getResource('en','agent','modelFailure.subscriptionNames.anthropic')
 i18n.addResource('en','agent','modelFailure.companyNames.anthropic','Localized company')
 try{
  show('authFailed',{provider:'anthropic',model:'test',method:'api_key'});expect(host.textContent).toContain("Localized company didn't accept your API key.")
  act(()=>root.unmount());host.replaceChildren()
  i18n.addResource('en','agent','modelFailure.subscriptionNames.anthropic','Localized subscription')
  show('authFailed',{provider:'anthropic',model:'test',method:'oauth'});expect(host.textContent).toContain('Your Localized subscription sign-in expired.')
 } finally{i18n.addResource('en','agent','modelFailure.companyNames.anthropic',previous);i18n.addResource('en','agent','modelFailure.subscriptionNames.anthropic',subscription)}
})

/** The chat thread for `panelId` as the store holds it, inside the failure actions. */
function renderThread(panelId: string, value: { retry: ReturnType<typeof vi.fn>; connected?: boolean }, retry: { active: boolean; finalError?: string } = { active: false }) {
  const messages = useCodingStore.getState().panels[panelId].messages
  act(() => root.render(<ModelFailureContext.Provider value={value}><ChatThread messages={messages} running={useCodingStore.getState().panels[panelId].running} scrollKey={panelId} retry={retry} /></ModelFailureContext.Provider>))
  return messages
}

// The existing Retry action is labelled "Try again" (settings:connections.retry).
test('T-I-23.1.13 a dropped connection says the agent stopped, names the server, and offers only Retry once connected', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  document.body.append(host); root = createRoot(host)
  const panelId = 'remote-drop'
  // The chat's model is unknown here: the card shows without one (C-7).
  handleCodingEvent(panelId, { type: 'turn_start' })
  useCodingStore.getState().appendUser(panelId, 'Summarize the logs')
  handleCodingEvent(panelId, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  expect(useCodingStore.getState().panels[panelId].running).toBe(true)
  const failure = agentFailure('connectionDropped', { server: 'me@build-box' })
  handleCodingEvent(panelId, { type: 'cate_agent_state', state: 'failed', openDialogs: 0, errorMessage: 'The agent stopped because the connection to me@build-box dropped.', errorCode: failure.code, errorRef: failure.messageRef, errorPlace: { server: 'me@build-box' } })
  expect(useCodingStore.getState().panels[panelId].running).toBe(false)

  const retry = vi.fn()
  // While the workspace reconnects, Retry waits; "Retries exhausted" from the turn stays hidden.
  const messages = renderThread(panelId, { retry, connected: false }, { active: false, finalError: 'socket closed' })
  const rows = messages.filter(message => message.type === 'system' && message.kind === 'error')
  expect(rows).toStrictEqual([expect.objectContaining({ failureCode: 'connectionDropped', failurePlace: { server: 'me@build-box' } })])
  expect(rows[0]).not.toHaveProperty('failingModel')
  const alert = host.querySelector('[role="alert"]')!
  expect(alert.textContent).toBe('The agent stopped because the connection to me@build-box dropped.Try again')
  expect((alert as HTMLElement).style.background).toBe('color-mix(in srgb, var(--status-waiting) 10%, transparent)')
  const buttons = alert.querySelectorAll('button')
  expect([...buttons].map(button => button.textContent)).toStrictEqual(['Try again'])
  expect(buttons[0].disabled).toBe(true)
  expect(host.textContent).not.toMatch(/unknown reason|Retries exhausted/i)
  expect(host.querySelector('details')).toBeNull()

  // Connected again: Retry resends the message before the failure, as the existing Retry does.
  renderThread(panelId, { retry, connected: true })
  const enabled = host.querySelector<HTMLButtonElement>('[role="alert"] button')!
  expect(enabled.disabled).toBe(false)
  act(() => enabled.click())
  expect(retry).toHaveBeenCalledExactlyOnceWith(rows[0].id, false)
  vi.unstubAllGlobals()
})

test('T-I-23.1.13 the answer being written when the connection drops stops there: no streaming cursor is left', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  document.body.append(host); root = createRoot(host)
  const panelId = 'remote-drop-streaming'
  useCodingStore.getState().appendUser(panelId, 'Read the build log')
  handleCodingEvent(panelId, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  useCodingStore.getState().beginAssistant(panelId)
  useCodingStore.getState().appendAssistantDelta(panelId, 'Reading the build log li')
  renderThread(panelId, { retry: vi.fn(), connected: true })
  expect(host.querySelectorAll('.animate-pulse')).toHaveLength(1)

  // What main sends when the connection closes under a working agent.
  const failure = agentFailure('connectionDropped', { server: 'me@build-box' })
  const errorMessage = 'The agent stopped because the connection to me@build-box dropped.'
  handleCodingEvent(panelId, { type: 'cate_session_ended' })
  handleCodingEvent(panelId, { type: 'cate_agent_state', state: 'failed', openDialogs: 0, errorMessage, errorCode: failure.code, errorRef: failure.messageRef, errorPlace: { server: 'me@build-box' } })
  handleCodingEvent(panelId, { type: 'error', message: errorMessage, code: failure.code, messageRef: failure.messageRef })

  const answer = useCodingStore.getState().panels[panelId].messages.find(message => message.type === 'assistant')
  expect(answer).toStrictEqual(expect.objectContaining({ text: 'Reading the build log li', streaming: false }))
  renderThread(panelId, { retry: vi.fn(), connected: false })
  expect(host.textContent).toContain('Reading the build log li')
  expect(host.querySelectorAll('.animate-pulse')).toHaveLength(0)
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(errorMessage)
  vi.unstubAllGlobals()
})

test('T-I-23.1.15 a model server the server can\'t reach names the server and the address; local wording unchanged', () => {
  document.body.append(host); root = createRoot(host)
  const model = { provider: 'custom-openai-lab', model: 'llama', method: 'custom' as const, endpointName: 'Lab server' }
  const card = (place?: { server: string; address?: string }, failingModel: CateAgentModelRef = model) => {
    const retry = vi.fn()
    act(() => root.render(<ModelFailureContext.Provider value={{ retry }}><MessageRow msg={{ type: 'system', id: 'unreachable', kind: 'error', text: 'Connection error.', failureCode: 'providerUnreachable', failingModel, ...(place ? { failurePlace: place } : {}) }} /></ModelFailureContext.Provider>))
    return retry
  }
  const loopbackSentence = 'An address on this computer means something different on the server.'

  // A loopback address: the server, the address without /v1, and the loopback sentence.
  const retry = card({ server: 'me@build-box', address: 'http://127.0.0.1:8000' })
  const alert = () => host.querySelector('[role="alert"]')!
  expect(alert().querySelector('span')!.textContent).toBe(`The server me@build-box couldn't reach http://127.0.0.1:8000. ${loopbackSentence}`)
  expect([...alert().querySelectorAll('button')].map(button => button.textContent)).toStrictEqual(['Try again', 'Switch model'])
  expect(host.textContent).not.toMatch(/unknown reason|\/v1/)
  expect(host.querySelector('details summary')?.textContent).toBe('Technical details')
  expect(host.querySelector('details pre')?.textContent).toBe('Connection error.')
  act(() => alert().querySelectorAll('button')[0].click())
  act(() => alert().querySelectorAll('button')[1].click())
  expect(retry.mock.calls).toStrictEqual([['unreachable', false], ['unreachable', true]])

  // A home-network address: no loopback sentence.
  card({ server: 'me@build-box', address: 'http://192.0.2.20:8000' })
  expect(alert().querySelector('span')!.textContent).toBe("The server me@build-box couldn't reach http://192.0.2.20:8000.")

  // A built-in provider has no address here: the provider's name stands in.
  card({ server: 'me@build-box' }, { provider: 'anthropic', model: 'claude', method: 'api_key' })
  expect(alert().querySelector('span')!.textContent).toBe("The server me@build-box couldn't reach Anthropic.")

  // A local workspace: today's wording (INV-02).
  card(undefined)
  expect(alert().querySelector('span')!.textContent).toBe("Can't reach Lab server right now.")
  expect(host.textContent).not.toContain(loopbackSentence)
  expect(host.querySelector('details pre')?.textContent).toBe('Connection error.')
})
// T-I-23.3.23 — [Requirements §9 item 2: Matt's ruling 2026-12-12: as built] The
// server's own request blocked by macOS there (Always-On Server Fixes REQ-007
// AC5): the card's sentence, then one line naming that computer's Local Network
// setting, and no new button. Any other failure, a fact of a platform with no
// wording (a Linux server), or an older server with no fact: today's sentence
// exactly, no Mac words. A local chat is unchanged. Test Plan §4.3.1 (PV).
test('T-I-23.3.23 the server\'s Local Network line in the chat\'s failure card, only for a block the server reported', () => {
  document.body.append(host); root = createRoot(host)
  const model = { provider: 'custom-openai-home', model: 'qwen-local', method: 'custom' as const, endpointName: 'Home model' }
  const card = (place?: Record<string, unknown>) => {
    act(() => root.render(<ModelFailureContext.Provider value={{ retry: vi.fn() }}><MessageRow msg={{ type: 'system', id: 'unreachable', kind: 'error', text: 'Connection error.', failureCode: 'providerUnreachable', failingModel: model, ...(place ? { failurePlace: place as never } : {}) }} /></ModelFailureContext.Provider>))
  }
  const alert = () => host.querySelector('[role="alert"]')!
  const sentence = "The server Studio couldn't reach http://192.0.2.20:8000."
  const place = { server: 'Studio', address: 'http://192.0.2.20:8000' }

  card({ ...place, networkBlock: { kind: 'local-network-blocked', platform: 'darwin' } })
  // Its own line under the card's sentence (Build Spec §F.3 item 2: "one more line").
  const line = alert().querySelector('[data-network-block-line]')!
  expect(line.textContent).toBe('On Studio, macOS may be blocking CoOperate from its local network. Turn it on there in System Settings › Privacy & Security › Local Network.')
  expect(line.className).toContain('block')
  expect(alert().querySelector('span')!.textContent).toBe(`${sentence}${line.textContent}`)
  expect([...alert().querySelectorAll('button')].map(button => button.textContent)).toStrictEqual(['Try again', 'Switch model'])

  for (const other of [place, { ...place, networkBlock: { kind: 'local-network-blocked', platform: 'linux' } }]) {
    card(other)
    expect(alert().querySelector('span')!.textContent).toBe(sentence)
    expect(alert().querySelector('[data-network-block-line]')).toBeNull()
    expect(host.textContent).not.toMatch(/macOS|Local Network|System Settings/)
  }
  card(undefined)
  expect(alert().querySelector('span')!.textContent).toBe("Can't reach Home model right now.")
  expect(host.textContent).not.toMatch(/macOS|Local Network/)
})

test('T-I-23.3.23 the server\'s block reaches the card through the chat\'s failure as the server sent it; an older server\'s place has none', () => {
  const panelId = 'server-block'
  useCodingStore.getState().init(panelId)
  useCodingStore.getState().setModel(panelId, { provider: 'custom-openai-home', model: 'qwen-local', method: 'custom', endpointName: 'Home model' })
  handleCodingEvent(panelId, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  handleCodingEvent(panelId, { type: 'cate_agent_state', state: 'failed', openDialogs: 0, errorMessage: 'Connection error.', errorPlace: { server: 'Studio', address: 'http://192.0.2.20:8000', networkBlock: { kind: 'local-network-blocked', platform: 'darwin' } } })
  const row = useCodingStore.getState().panels[panelId].messages.find(message => message.type === 'system') as { failurePlace?: unknown }
  expect(row.failurePlace).toStrictEqual({ server: 'Studio', address: 'http://192.0.2.20:8000', networkBlock: { kind: 'local-network-blocked', platform: 'darwin' } })
  const older = 'server-block-older'
  useCodingStore.getState().init(older)
  handleCodingEvent(older, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  handleCodingEvent(older, { type: 'cate_agent_state', state: 'failed', openDialogs: 0, errorMessage: 'Connection error.', errorPlace: { server: 'Studio', address: 'http://192.0.2.20:8000' } })
  const olderRow = useCodingStore.getState().panels[older].messages.find(message => message.type === 'system') as { failurePlace?: unknown }
  expect(olderRow.failurePlace).toStrictEqual({ server: 'Studio', address: 'http://192.0.2.20:8000' })
})

test('T-U-23.2.17 a failed chat reopened after a restart shows the same sentence and buttons as it did live (REQ-018 AC1)', () => {
  const panelId = 'restart-failure'
  const model = { provider: 'custom-openai-home', model: 'qwen-local', method: 'custom' as const, endpointName: 'Local Mac' }
  const place = { server: 'me@home-mac', address: 'http://192.0.2.20:8000' }
  useCodingStore.getState().init(panelId)
  useCodingStore.getState().setModel(panelId, model)
  handleCodingEvent(panelId, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  handleCodingEvent(panelId, { type: 'cate_agent_state', state: 'failed', openDialogs: 0, errorMessage: 'Connection error.', errorPlace: place })
  const live = useCodingStore.getState().panels[panelId].messages.filter(row => row.type === 'system')
  expect(live).toHaveLength(1)
  // The row loadSessionTranscript rebuilds from the saved record (sessionFiles.test.ts).
  const reloaded = { type: 'system' as const, id: 'reloaded', kind: 'error' as const, text: 'Connection error.', failureCode: 'providerUnreachable' as const, failurePlace: place, failingModel: model }
  const seen = (msg: typeof reloaded | (typeof live)[number]) => {
    act(() => root.render(<ModelFailureContext.Provider value={{ retry: vi.fn() }}><MessageRow msg={msg} /></ModelFailureContext.Provider>))
    const alert = host.querySelector('[role="alert"]')!
    return { sentence: alert.querySelector('span')!.textContent, buttons: [...alert.querySelectorAll('button')].map(button => button.textContent) }
  }
  document.body.append(host); root = createRoot(host)
  const before = seen(live[0])
  expect(before).toStrictEqual({ sentence: "The server me@home-mac couldn't reach http://192.0.2.20:8000.", buttons: ['Try again', 'Switch model'] })
  expect(seen(reloaded)).toStrictEqual(before)

  // Locally (AC3) the row names the endpoint itself, so the saved model must carry its name.
  handleCodingEvent(panelId, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  handleCodingEvent(panelId, { type: 'cate_agent_state', state: 'failed', openDialogs: 0, errorMessage: 'Request timed out.' })
  const localLive = useCodingStore.getState().panels[panelId].messages.filter(row => row.type === 'system').at(-1)!
  const localBefore = seen(localLive)
  expect(localBefore.sentence).toBe("Can't reach Local Mac right now.")
  const { failurePlace: _remoteOnly, ...localReloaded } = { ...reloaded, text: 'Request timed out.' }
  expect(seen(localReloaded as typeof reloaded)).toStrictEqual(localBefore)
})

// Always-On Server C-12 (REQ-012 AC2–AC4; T-I-23.2.15, .16): in a workspace joined to a server app the row is about the server.
async function showJoined(model: CateAgentModelRef, state: { server: string; serverHas: boolean; localKey: boolean } | null) {
  const api = {
    serveSignInState: vi.fn(async () => state),
    serveSignIn: vi.fn(async () => true),
    serveSignInAgain: vi.fn(async () => true),
    serveUseKeyThere: vi.fn(async () => true),
    serveSaveKeyThere: vi.fn(async (..._args: unknown[]): Promise<object> => ({ result: 'saved' })),
    onAuthChanged: vi.fn(() => () => {}),
  }
  Object.assign(window, { electronAPI: { ...(window as unknown as { electronAPI?: object }).electronAPI, ...api } })
  document.body.append(host); root = createRoot(host)
  const retry = vi.fn()
  await act(async () => root.render(<ModelFailureContext.Provider value={{ retry, workspaceId: 'joined-ws' }}><MessageRow msg={{ type: 'system', id: 'failed-turn', kind: 'error', failureCode: 'authFailed', text: agentErrorText('authFailed'), failingModel: model }} /></ModelFailureContext.Provider>))
  const button = (label: string) => [...host.querySelectorAll('button')].find(candidate => candidate.textContent === label)
  return { api, retry, button }
}
test('C-12 a joined server not signed in: "Sign the server in" signs the server in and resends; never "Sign in again"', async () => {
  const shown = await showJoined({ provider: 'anthropic', model: 'm', method: 'oauth' }, { server: 'matt@home-mac', serverHas: false, localKey: false })
  expect(host.textContent).toContain("matt@home-mac isn't signed in to your Claude subscription.")
  expect(host.textContent).not.toContain('Sign in again')
  await act(async () => shown.button('Sign the server in')!.click())
  expect(shown.api.serveSignIn).toHaveBeenCalledWith('joined-ws', 'anthropic')
  expect(shown.retry).toHaveBeenCalledExactlyOnceWith('failed-turn', false)
})
test('C-12 an expired server sign-in says so; a failed sign-in comes back with the failure words', async () => {
  const shown = await showJoined({ provider: 'anthropic', model: 'm', method: 'oauth' }, { server: 'home-mac', serverHas: true, localKey: false })
  expect(host.textContent).toContain('The Claude sign-in on home-mac expired.')
  shown.api.serveSignIn.mockRejectedValueOnce(new Error('closed'))
  await act(async () => shown.button('Sign the server in')!.click())
  expect(host.textContent).toContain("Sign-in didn't finish.")
  expect(shown.retry).not.toHaveBeenCalled()
})
test('T-I-23.2.16 an API key on this computer is offered to the server and copied only on the click; with none, Add a key for the server… beside Switch model', async () => {
  const offered = await showJoined({ provider: 'openai', model: 'm', method: 'api_key' }, { server: 'home-mac', serverHas: false, localKey: true })
  expect(host.textContent).toContain('home-mac has no OpenAI API key. Use the one on this computer there too?')
  expect(offered.api.serveUseKeyThere).not.toHaveBeenCalled()
  await act(async () => offered.button("Use this computer's key")!.click())
  expect(offered.api.serveUseKeyThere).toHaveBeenCalledExactlyOnceWith('joined-ws', 'openai')
  expect(offered.retry).toHaveBeenCalledExactlyOnceWith('failed-turn', false)
  act(() => root.unmount())
  await showJoined({ provider: 'openai', model: 'm', method: 'api_key' }, { server: 'home-mac', serverHas: false, localKey: false })
  expect(host.textContent).toContain('home-mac has no OpenAI API key.')
  expect([...host.querySelectorAll('button')].map(button => button.textContent).filter(label => label !== 'Technical details')).toStrictEqual(['Add a key for the server…', 'Switch model'])
})

// T-I-23.2.32 (REQ-012 AC7; Build Spec C-12 "The server key field").
const labels = () => [...host.querySelectorAll('button')].map(button => button.getAttribute('aria-label') ?? button.textContent).filter(label => label !== 'Technical details')
const keyInput = () => host.querySelector<HTMLInputElement>('[data-server-key-field] input')
async function typeKey(value: string) {
  const input = keyInput()!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
test('T-I-23.2.32 no key on either side: the field opens under the row, saves the key on the server only, and the chat retries', async () => {
  const shown = await showJoined({ provider: 'openai', model: 'm', method: 'api_key' }, { server: 'home-mac', serverHas: false, localKey: false })
  expect(host.querySelector('[data-server-key-field]')).toBeNull()
  await act(async () => shown.button('Add a key for the server…')!.click())
  const field = host.querySelector<HTMLElement>('[data-server-key-field]')!
  expect(field.style.flexBasis).toBe('100%')
  expect(keyInput()!.type).toBe('password')
  expect(host.textContent).toContain("Saved on home-mac for the agent there. It isn't kept on this computer.")
  expect(host.textContent).not.toContain('for all your workspaces')
  // The row's own buttons give way to the field's.
  expect(labels()).toStrictEqual(['Show key', 'Save', 'Cancel'])
  await typeKey('  sk-test-123  ')
  await act(async () => shown.button('Save')!.click())
  expect(shown.api.serveSaveKeyThere).toHaveBeenCalledExactlyOnceWith('joined-ws', 'openai', 'sk-test-123', undefined)
  expect(shown.api.serveUseKeyThere).not.toHaveBeenCalled()
  expect(shown.retry).toHaveBeenCalledExactlyOnceWith('failed-turn', false)
  expect(host.querySelector('[data-server-key-field]')).toBeNull()
})
test('T-I-23.2.32 the server\'s key was rejected: the row says so and offers the field; a rejected new key shows the field\'s error and keeps it open', async () => {
  const shown = await showJoined({ provider: 'openai', model: 'm', method: 'api_key' }, { server: 'home-mac', serverHas: true, localKey: true })
  expect(host.textContent).toContain("OpenAI didn't accept the API key on home-mac.")
  expect(labels()).toStrictEqual(['Add a key for the server…', 'Switch model'])
  await act(async () => shown.button('Add a key for the server…')!.click())
  shown.api.serveSaveKeyThere.mockResolvedValueOnce({ result: 'rejected' })
  await typeKey('sk-wrong')
  await act(async () => shown.button('Save')!.click())
  expect(host.querySelector('[data-server-key-field] [role="alert"]')!.textContent).toContain("This key wasn't accepted.")
  expect(host.querySelector('[data-server-key-field]')).not.toBeNull()
  expect(shown.retry).not.toHaveBeenCalled()
})
test('T-I-23.2.32 Cancel and Escape close the field with nothing saved; Save is off while empty', async () => {
  const shown = await showJoined({ provider: 'openai', model: 'm', method: 'api_key' }, { server: 'home-mac', serverHas: false, localKey: false })
  await act(async () => shown.button('Add a key for the server…')!.click())
  expect(shown.button('Save')!.disabled).toBe(true)
  await typeKey('sk-typed')
  await act(async () => shown.button('Cancel')!.click())
  expect(host.querySelector('[data-server-key-field]')).toBeNull()
  await act(async () => shown.button('Add a key for the server…')!.click())
  // Reopened empty: the typed key wasn't kept.
  expect(keyInput()!.value).toBe('')
  await typeKey('sk-typed')
  await act(async () => keyInput()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(host.querySelector('[data-server-key-field]')).toBeNull()
  expect(shown.api.serveSaveKeyThere).not.toHaveBeenCalled()
  expect(shown.retry).not.toHaveBeenCalled()
})
test('C-12 a workspace not joined to a server app keeps the shipped row', async () => {
  await showJoined({ provider: 'anthropic', model: 'm', method: 'oauth' }, null)
  expect(host.textContent).toContain('Your Claude sign-in expired.')
  expect(host.textContent).toContain('Sign in again')
})
test('C-12 before a joined chat can start: the server lacks the subscription, so the composer shows "Sign the server in"; Switch model opens the picker', async () => {
  const api = {
    serveSignInState: vi.fn(async (_ws: string, provider: string) => ({ server: 'matt@home-mac', serverHas: false, localKey: provider === 'openai' })),
    serveSignIn: vi.fn(async () => true), serveSignInAgain: vi.fn(async () => true), serveUseKeyThere: vi.fn(async () => true),
    onAuthChanged: vi.fn(() => () => {}),
  }
  Object.assign(window, { electronAPI: { ...(window as unknown as { electronAPI?: object }).electronAPI, ...api } })
  document.body.append(host); root = createRoot(host)
  const switchModel = vi.fn()
  await act(async () => root.render(<ServerSignInRow model={{ provider: 'anthropic', model: 'm', method: 'oauth' }} workspaceId="joined-ws" onSwitchModel={switchModel}/>))
  expect(host.textContent).toContain("matt@home-mac isn't signed in to your Claude subscription.")
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Sign the server in')!.click())
  expect(api.serveSignIn).toHaveBeenCalledWith('joined-ws', 'anthropic')
  expect(switchModel).not.toHaveBeenCalled()
  await act(async () => root.render(<ServerSignInRow model={{ provider: 'openai', model: 'm', method: 'api_key' }} workspaceId="joined-ws" onSwitchModel={switchModel}/>))
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Switch model')!.click())
  expect(switchModel).toHaveBeenCalledExactlyOnceWith()
})

// Always-On Server Fixes REQ-005 AC1, AC2 (Test Plan §4.2.1, T-I-23.3.06; the server's half is in
// src/main/serve/chatsServed.test.ts): the server's refusal of a model whose key it lacks reaches
// the joined chat as one error, which keeps the model and shows the server-key row.
async function serverRefusedKey(localKey: boolean) {
  const panelId = `refused-key-${localKey}`
  const chosen = { provider: 'openai', model: 'gpt-4o-mini', method: 'api_key' as const }
  useCodingStore.getState().init(panelId)
  useCodingStore.getState().setModel(panelId, chosen)
  // What the server sends for the refused switch (codingManager.setModel): the key failure, the composer held.
  handleCodingEvent(panelId, { type: 'error', ...agentFailure('authFailed'), message: agentErrorText('authFailed'), modelUnavailable: true })
  const slice = useCodingStore.getState().panels[panelId]
  const rows = slice.messages.filter(message => message.type === 'system')
  const shown = await showJoined(chosen, { server: 'home-mac', serverHas: false, localKey })
  act(() => root.render(<ModelFailureContext.Provider value={{ retry: shown.retry, workspaceId: 'joined-ws' }}><MessageRow msg={rows[0]} /></ModelFailureContext.Provider>))
  await act(async () => {})
  return { slice, rows, chosen, ...shown }
}
test('T-I-23.3.06 the server refused the chat\'s model for its missing key: the model stays chosen and the row offers this computer\'s key', async () => {
  const shown = await serverRefusedKey(true)
  expect(shown.slice.model).toStrictEqual(shown.chosen)
  expect(shown.slice.modelUnavailable).toBe(true)
  expect(shown.rows).toHaveLength(1)
  expect(host.textContent).toContain('home-mac has no OpenAI API key. Use the one on this computer there too?')
  await act(async () => shown.button("Use this computer's key")!.click())
  expect(shown.api.serveUseKeyThere).toHaveBeenCalledExactlyOnceWith('joined-ws', 'openai')
  // The chat resends on its own model once the key is there (the server's half proves the model).
  expect(shown.retry).toHaveBeenCalledExactlyOnceWith(shown.rows[0].id, false)
})
test('T-I-23.3.06 with no key on this computer, the row is Add a key for the server… beside Switch model, and nothing is sent until a key is saved', async () => {
  const shown = await serverRefusedKey(false)
  expect(shown.slice.model).toStrictEqual(shown.chosen)
  expect(host.textContent).toContain('home-mac has no OpenAI API key.')
  expect(labels()).toStrictEqual(['Add a key for the server…', 'Switch model'])
  expect(shown.retry).not.toHaveBeenCalled()
  await act(async () => shown.button('Add a key for the server…')!.click())
  await typeKey('sk-made-up')
  await act(async () => shown.button('Save')!.click())
  expect(shown.api.serveSaveKeyThere).toHaveBeenCalledExactlyOnceWith('joined-ws', 'openai', 'sk-made-up', undefined)
  expect(shown.retry).toHaveBeenCalledExactlyOnceWith(shown.rows[0].id, false)
})

// DGAP-011: on a narrow panel the card's text keeps a 14rem basis, so the actions wrap below it
// instead of squeezing it to a word a line. The width itself is measured in the running app.
test('DGAP-011 the failure card\'s text has a minimum basis and grows; its actions keep their width and wrap', () => {
  document.body.append(host); root = createRoot(host)
  act(() => root.render(<MessageRow msg={{ type: 'system', id: 'error', kind: 'error', failureCode: 'authFailed', text: 'HTTP 401 rejected credential', failingModel: { provider: 'openai', model: 'test', method: 'api_key' } }} />))
  const card = host.querySelector('[role="alert"]')!
  expect(card.className).toContain('flex-wrap')
  const text = card.querySelector(':scope > span')!
  expect(text.className.split(' ')).toStrictEqual(expect.arrayContaining(['basis-[14rem]', 'grow', 'min-w-0']))
  expect(text.className).not.toContain('flex-1')
})
