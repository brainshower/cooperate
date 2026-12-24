import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import type { AuthProviderStatus, OAuthFlowEvent } from '../../../shared/types'
import { AnthropicConnection } from '../AnthropicConnection'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT:true })
let host:HTMLDivElement, root:Root, statuses:AuthProviderStatus[]
let authEvent: (provider:string, event:OAuthFlowEvent) => void
const refresh = vi.fn(), remove = vi.fn()
const provider = { id:'anthropic', name:'Anthropic', kind:'apiKey' as const,helpUrl:'https://console.anthropic.com/settings/keys' }
const render = () => act(async () => root.render(<AnthropicConnection provider={provider} statuses={statuses} onRemove={remove} onRefresh={refresh} />))
const find = (text:string, scope:ParentNode=document) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent === text)!
const click = (text:string) => act(async()=>find(text).click())
function fill(value:string) { act(()=>{ const input=host.querySelector('input')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value); input.dispatchEvent(new Event('input',{bubbles:true})) }) }
beforeEach(()=>{
  statuses=[]; host=document.createElement('div');document.body.append(host);root=createRoot(host)
  refresh.mockReset().mockImplementation(async()=>{root.render(<AnthropicConnection provider={provider} statuses={statuses} onRemove={remove} onRefresh={refresh} />)});remove.mockReset().mockResolvedValue(undefined)
  Object.assign(window,{electronAPI:{onAuthOAuthEvent:(fn:typeof authEvent)=>{authEvent=fn;return ()=>{}},authOAuthStart:vi.fn(()=>new Promise(()=>{})),authOAuthCancel:vi.fn(async()=>{}),authSaveApiKey:vi.fn(async()=>({result:'saved'})),keyCheckCancel:vi.fn(async()=>{}),openExternalUrl:vi.fn(async()=>{}),authRetry:vi.fn(async()=>{})}})
})
afterEach(()=>{act(()=>root.unmount());host.remove();vi.useRealTimers()})
test('phase17 T-I-118 Anthropic has one active method, state-specific Change menus and the environment priority note',async()=>{
  for (const method of ['oauth','api_key'] as const) for (const health of ['ok','needsAttention'] as const) {
    statuses=[{id:'anthropic',method,health,connected:true,environmentVariable:'ANTHROPIC_API_KEY'}]
    await render()
    expect(host.querySelectorAll('.connection-dot-connected').length).toBeLessThanOrEqual(1)
    expect(host.textContent).toContain('Your environment also has an API key')
    // The row has one action area: the state's fix (when there is one) first, then [Change].
    const lineButtons=[...host.querySelectorAll('.connection-actions button')].map(b=>b.textContent)
    const fix=health==='needsAttention' ? [method==='oauth' ? 'Sign in again' : 'Replace key'] : []
    expect(lineButtons).toStrictEqual([...fix,'Change'])
    await click('Change')
    const menu=document.querySelector('[role="menu"]')!
    expect(menu.parentElement).toBe(document.body)
    const items=[...menu.querySelectorAll('[role="menuitem"]')].map(item=>item.textContent)
    expect(items).toStrictEqual(method==='oauth' ? [...(health==='needsAttention'?['Sign in again']:[]),'Use an API key instead…','Sign out'] : ['Replace key…','Remove key','Use your subscription instead…'])
    act(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
  }
})
test('phase17 T-I-119 subscription to key confirms before entry, rejects without committing and replaces only on accepted Save',async()=>{
  statuses=[{id:'anthropic',method:'oauth',connected:true}];await render()
  await click('Change');await click('Use an API key instead…')
  expect(document.activeElement?.textContent).toBe('Cancel')
  const d1=document.querySelector('[data-confirm-dialog]')!
  expect(d1.querySelector('h3')?.textContent).toBe('Use an API key instead?')
  expect(d1.querySelector('p')?.textContent).toBe('This signs you out of your Claude subscription in CoOperate. Claude models will then be billed to this key.')
  expect([...d1.querySelectorAll('button')].map(b=>b.textContent)).toStrictEqual(['Cancel','Use API key'])
  await click('Use API key')
  expect(host.textContent).toContain('Signed in with your Claude subscription')
  expect(host.textContent).toContain('Your subscription stays signed in until this key is saved.')
  expect(document.activeElement).toBe(host.querySelector('input'))
  fill('private-canary-anthropic')
  vi.mocked(window.electronAPI.authSaveApiKey).mockResolvedValueOnce({result:'rejected'})
  await click('Save')
  expect(host.textContent).toContain('Your subscription is still signed in.')
  expect(host.querySelector('input')?.value).toBe('private-canary-anthropic')
  expect(statuses[0].method).toBe('oauth')
  vi.mocked(window.electronAPI.authSaveApiKey).mockImplementationOnce(async()=>{statuses=[{id:'anthropic',method:'api_key',connected:true}];return {result:'saved'}})
  await click('Save')
  expect(host.textContent).toContain('Key saved')
  expect(host.textContent).not.toContain('Signed in with your Claude subscription')
  expect(host.innerHTML).not.toContain('private-canary-anthropic')
})
test('phase17 T-I-120 key to subscription keeps the key on cancellation or failure and retries without a second D-2',async()=>{
  statuses=[{id:'anthropic',method:'api_key',connected:true}];await render()
  await click('Change');await click('Use your subscription instead…')
  const d2=document.querySelector('[data-confirm-dialog]')!
  expect(d2.querySelector('h3')?.textContent).toBe('Sign in with your Claude subscription instead?')
  expect(d2.querySelector('p')?.textContent).toBe("Your saved Anthropic API key will be removed from CoOperate once you're signed in.")
  expect([...d2.querySelectorAll('button')].map(b=>b.textContent)).toStrictEqual(['Cancel','Sign in'])
  await click('Sign in')
  expect(document.activeElement?.textContent).toBe('Cancel')
  await click('Cancel')
  expect(host.textContent).toContain('Key saved')
  expect(host.textContent).not.toContain("Sign-in didn't finish.")
  vi.mocked(window.electronAPI.authOAuthStart).mockResolvedValue({ok:false,error:'Sign-in failed'})
  await click('Change');await click('Use your subscription instead…');await click('Sign in')
  expect(host.textContent).toContain('Key saved')
  expect(host.textContent).toContain("Sign-in didn't finish.")
  expect(host.textContent).toContain('Your API key is still in use.')
  expect([...host.querySelectorAll('button')].filter(button=>button.textContent==='Try again')).toHaveLength(1)
  expect(find('Change')).toBeDefined()
  const calls=vi.mocked(window.electronAPI.authOAuthStart).mock.calls.length
  await click('Try again')
  expect(window.electronAPI.authOAuthStart).toHaveBeenCalledTimes(calls+1)
  expect(document.querySelector('[data-confirm-dialog]')).toBeNull()
  expect(statuses[0].method).toBe('api_key')
  // A sign-in that times out reads the same as a failure, and the key stays.
  act(()=>root.unmount());root=createRoot(host);await render()
  vi.mocked(window.electronAPI.authOAuthStart).mockRejectedValueOnce(new Error('Sign-in timed out'))
  await click('Change');await click('Use your subscription instead…');await click('Sign in')
  expect(host.textContent).toContain('Key saved')
  expect(host.textContent).toContain("Sign-in didn't finish.")
  expect(find('Try again')).toBeDefined()
  expect(statuses[0].method).toBe('api_key')
})
test('phase17 T-I-118 an environment key beside a saved sign-in shows the sign-in with the priority note',
  async()=>{
    statuses=[
      {id:'anthropic',method:'env',connected:true,environmentVariable:'ANTHROPIC_API_KEY'},
      {id:'anthropic',method:'oauth',connected:true,environmentVariable:'ANTHROPIC_API_KEY'},
    ]
    await render()
    expect(host.querySelectorAll('.connection-dot-connected')).toHaveLength(1)
    expect(host.textContent).toContain('Signed in with your Claude subscription')
    expect(host.textContent).not.toContain('Using the API key from your environment')
    expect(host.textContent).toContain('Your environment also has an API key')
    expect(find('Change')).toBeDefined()
  })

test('phase17 T-I-115 uses the Research not-connected and connected help lines',async()=>{
 await render()
 expect(host.querySelector('.connection-help')?.textContent).toBe('Use your Claude subscription or an API key.')
 for(const method of ['oauth','api_key'] as const){
  statuses=[{id:'anthropic',method,connected:true}];await render()
  expect(host.querySelector('.connection-help')?.textContent).toBe('One or the other: your Claude subscription or an API key. Switching replaces the current one.')
 }
})

test.each([
 [undefined,'Use your Claude subscription or an API key.'],
 [{id:'anthropic',method:'oauth',connected:true},'One or the other: your Claude subscription or an API key. Switching replaces the current one.'],
 [{id:'anthropic',method:'api_key',connected:true},'One or the other: your Claude subscription or an API key. Switching replaces the current one.'],
 [{id:'anthropic',method:'oauth',connected:true,health:'needsAttention'},'Your Claude subscription sign-in expired or was revoked. Chats using Claude models stop until you sign in again.'],
 [{id:'anthropic',method:'api_key',connected:true,health:'needsAttention'},'Anthropic rejected the saved key. Check that it was copied in full and is still active, or get a new key.'],
] as const)('phase17 T-I-115 T-I-118 Anthropic has one state-specific help line for %j',async(status,help)=>{
 statuses=status?[{...status}]:[];await render()
 expect(host.querySelector('h5')?.textContent).toBe('Anthropic (Claude)')
 expect([...host.querySelectorAll('.connection-help')].map(el=>el.textContent)).toStrictEqual([help])
 expect(host.textContent).not.toContain('Pay per use with an API key.')
})

test.each([
 ['oauth','Sign out',"Couldn't sign out. Try again."],
 ['api_key','Remove key',"Couldn't remove this key. Try again."],
] as const)('phase17 T-I-019 a failed %s removal from the Anthropic menu keeps the connection and names the failure',async(method,item,message)=>{
 statuses=[{id:'anthropic',method,connected:true}]
 remove.mockRejectedValue(new Error('disk unavailable'))
 await render()
 await click('Change');await click(item)
 expect(remove).toHaveBeenCalledExactlyOnceWith()
 expect(host.querySelector('[role="alert"]')?.textContent).toBe(message)
 expect(find('Change')).toBeDefined()
})

test('phase17 T-I-118 an environment-only key has one help line naming the variable and the priority',async()=>{
 statuses=[{id:'anthropic',method:'env',connected:true,environmentVariable:'ANTHROPIC_API_KEY'}];await render()
 const help=[...host.querySelectorAll('.connection-help')].map(el=>el.textContent)
 expect(help).toStrictEqual(['Found in ANTHROPIC_API_KEY, set outside CoOperate. Signing in or adding a key here takes priority over it.'])
 expect(host.querySelector('.connection-help code')?.textContent).toBe('ANTHROPIC_API_KEY')
})
