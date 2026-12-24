// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ConnectionsSettings } from './ConnectionsSettings'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'
import type { AuthProviderStatus } from '../../shared/types'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
// The GitHub token belongs to the hidden skills catalog (shared/skillsCatalogSwitch.ts);
// its kept code is tested with the switch on, T-U-20.1.44 with it off.
const catalogSwitch = vi.hoisted(() => ({ on: true }))
vi.mock('../../shared/skillsCatalogSwitch', () => ({ get SKILLS_CATALOG_ENABLED() { return catalogSwitch.on } }))
let host: HTMLDivElement, root: Root
let statuses: AuthProviderStatus[], token: boolean
let health: Record<string,string>
const changed = new Set<() => void>()
const subscribe = (fn: () => void) => { changed.add(fn); return () => { changed.delete(fn) } }
beforeEach(() => {
  catalogSwitch.on = true
  statuses=[]; token=false; health={}; changed.clear()
  useSettingsStore.setState({ agentDefaultModel:null, voiceSpeechChain: [{ service: 'deepgram' }], searchProvider:'brave' })
  Object.assign(window, { electronAPI: {
    agentListModels:vi.fn(async()=>[]),authListProviders:vi.fn(async () => [
      {id:'anthropic',name:'Anthropic',kind:'apiKey',helpUrl:'https://console.anthropic.com/settings/keys'},
      {id:'openai',name:'OpenAI',kind:'apiKey'},
      {id:'groq',name:'Groq',kind:'apiKey'},
      {id:'github-copilot',name:'GitHub Copilot',kind:'oauth'},
    ]), authStatus:vi.fn(async()=>statuses), voiceKeyStatus:vi.fn(async()=>({deepgram:'missing',groq:statuses.some(status=>status.id==='groq'&&status.connected)?'stored':'missing'})),
    searchKeyStatus:vi.fn(async()=>({stored:true})),skillsGetToken:vi.fn(async()=>({hasToken:token})),keyHealthStatus:vi.fn(async()=>health),agentCustomModelsGet:vi.fn(async()=>[]),
    onAuthChanged:subscribe,onVoiceKeyStatusChanged:subscribe,onAuthOAuthEvent:()=>()=>{},
    authDelete:vi.fn(async()=>{statuses=[]}),skillsSetToken:vi.fn(async()=>({result:'saved'})),
    keyCheckCancel:vi.fn(async()=>{}),authRetry:vi.fn(async()=>{}),openExternalUrl:vi.fn(async()=>{}),settingsSet:vi.fn(async()=>{}),
  } })
  HTMLElement.prototype.scrollIntoView=vi.fn()
  host=document.createElement('div');document.body.append(host);root=createRoot(host)
})
afterEach(()=>{act(()=>root.unmount());host.remove();vi.useRealTimers()})
const render=()=>act(async()=>root.render(<ConnectionsSettings />))
const button=(scope:Element,text:string)=>[...scope.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent===text)!
it('phase17 T-I-144 keeps the AI, Voice and catalog connection summaries after search keys move', async () => {
  await render()
  expect(host.querySelectorAll('.connections-summary > div')).toHaveLength(3)
  expect(host.querySelector('[data-anchor="web-search"]')).toBeNull()
  expect(host.querySelector('[data-anchor="default-model"]')).toBeNull()
})
it('phase17 T-I-113 needs attention wins over Connected with one line per problem, each linking to its row',async()=>{
  // pi's own descriptor names carry plan names; the summary must not show them.
  vi.mocked(window.electronAPI.authListProviders).mockResolvedValue([
    {id:'anthropic',name:'Anthropic (Claude Pro/Max)',kind:'oauth'},
    {id:'openai-codex',name:'OpenAI (ChatGPT Plus/Pro)',kind:'oauth'},
    {id:'anthropic',name:'Anthropic',kind:'apiKey'},
    {id:'openai',name:'OpenAI',kind:'apiKey'},
    {id:'groq',name:'Groq',kind:'apiKey'},
    {id:'github-copilot',name:'GitHub Copilot',kind:'oauth'},
  ])
  vi.mocked(window.electronAPI.agentCustomModelsGet).mockResolvedValue([
    {id:'local-llm',name:'Local server',baseUrl:'http://localhost:1/v1',apiKey:'',models:['m']},
  ])
  statuses=[
    {id:'anthropic',method:'oauth',connected:true,health:'needsAttention'},
    {id:'openai-codex',method:'oauth',connected:true,health:'needsAttention'},
    {id:'github-copilot',method:'oauth',connected:true,health:'needsAttention'},
    {id:'groq',method:'api_key',connected:true,health:'needsAttention'},
    {id:'local-llm',method:'custom',connected:true,health:'needsAttention'},
    {id:'openai',method:'api_key',connected:true,health:'ok'},
  ]
  await render()
  const ai=host.querySelectorAll('.connections-summary > div')[0]
  expect(ai.querySelector('.connection-status-attention')?.textContent).toBe('Needs attention')
  expect(ai.querySelector('.connection-dot-connected')).toBeNull()
  const lines=[...ai.querySelectorAll<HTMLButtonElement>('.connection-summary-detail button')]
  expect(lines.map(line=>line.textContent)).toStrictEqual([
    'Claude sign-in expired',
    'ChatGPT sign-in expired',
    'Copilot sign-in expired',
    "Groq didn't accept your API key",
    "Local server didn't accept your API key",
  ])
  expect(ai.textContent).not.toMatch(/Pro\/Max|Plus\/Pro|Needs attention.*Needs attention/)
  const rows=[
    '[data-anchor="anthropic"]',
    '[data-anchor="openai-codex-subscription"]',
    '[data-anchor="github-copilot-subscription"]',
    '[data-anchor="groq"]',
    '[data-endpoint-id="local-llm"]',
  ]
  for(const [index,line] of lines.entries()){
    act(()=>line.click())
    const row=host.querySelector(rows[index])
    expect(row).toBeTruthy()
    expect(row!.hasAttribute('data-settings-highlight')).toBe(true)
  }
})
it('phase17 T-I-113 an unreachable provider stays Connected in the summary',async()=>{
  statuses=[{id:'groq',method:'api_key',connected:true,health:'unreachable'}]
  await render()
  const ai=host.querySelectorAll('.connections-summary > div')[0]
  expect(ai.querySelector('.connection-dot-connected')).toBeTruthy()
  expect(ai.textContent).toContain('Connected')
  expect(ai.querySelector('.connection-status-attention')).toBeNull()
  expect(ai.querySelector('.connection-summary-detail')?.textContent).toBe('Groq')
})
it('phase17 T-I-112 AI and GitHub details use the Research strings: method only for Anthropic, at most four names',async()=>{
  token=true
  statuses=[
    {id:'anthropic',method:'oauth',connected:true},
    {id:'openai-codex',method:'oauth',connected:true},
    {id:'openai',method:'api_key',connected:true},
    {id:'groq',method:'api_key',connected:true},
  ]
  await render()
  const detail=()=>[...host.querySelectorAll('.connection-summary-detail')].map(el=>el.textContent)
  expect(detail()[0]).toBe('Anthropic (Claude subscription), OpenAI, Groq')
  expect(detail()[2]).toBe('Token saved')
  statuses=[...statuses,
    {id:'google',method:'api_key',connected:true},
    {id:'xai',method:'api_key',connected:true},
    {id:'mistral',method:'api_key',connected:true},
  ]
  await act(async()=>{for(const listener of changed)listener()})
  expect(detail()[0]).toBe('Anthropic (Claude subscription), OpenAI, Groq, Google Gemini… and 2 more')
})
it('phase17 T-I-134 asks before removing the default connection and names that default model',async()=>{
  statuses=[{id:'groq',method:'api_key',connected:true,health:'ok'}]
  useSettingsStore.setState({agentDefaultModel:{provider:'groq',model:'test-model'}})
  await render()
  await act(async()=>button(host.querySelector('[data-anchor="groq"]')!,'Remove key').click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('test-model')
  expect(window.electronAPI.authDelete).not.toHaveBeenCalled()
  await act(async()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())))
  expect(document.activeElement?.textContent).toBe('Cancel')
  act(()=>button(document.querySelector('[role="dialog"]')!,'Cancel').click())
  expect(window.electronAPI.authDelete).not.toHaveBeenCalled()
})
it('phase17 T-I-135 skips D-3 for First available without voice using Groq',async()=>{
  statuses=[{id:'groq',method:'api_key',connected:true,health:'ok'}]
  await render()
  await act(async()=>button(host.querySelector('[data-anchor="groq"]')!,'Remove key').click())
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(window.electronAPI.authDelete).toHaveBeenCalledWith('groq')
})
it('phase17 T-I-145 uses token actions and GitHub-specific rejection copy',async()=>{
  token=true;health={'github:api_key':'needsAttention'}
  await render()
  const github=host.querySelector('[data-anchor="github-token"]')!
  expect(button(github,'Replace token')).toBeDefined();expect(button(github,'Remove token')).toBeDefined()
  expect(github.textContent).toContain("GitHub didn't accept your token.")
})
it('phase17 T-I-145 the GitHub token row names the token in its not set up, saved and rejected states',async()=>{
  const row=()=>host.querySelector('[data-anchor="github-token"]')!
  const help=()=>row().querySelector('.connection-help')?.textContent
  await render()
  expect(row().querySelector('.connection-name, h5')?.textContent).toBe('GitHub token')
  expect(row().textContent).toContain('Not set up')
  expect(button(row(),'Add token')).toBeDefined();expect(button(row(),'Get a token')).toBeDefined()
  expect(button(row(),'Get a key')).toBeUndefined();expect(help()).toBeUndefined()
  token=true
  await act(async()=>{for(const listener of changed)listener()})
  expect(row().textContent).toContain('Token saved');expect(row().textContent).not.toContain('Key saved')
  expect(button(row(),'Replace token')).toBeDefined()
  expect(button(row(),'Remove token').classList.contains('connection-danger')).toBe(true)
  expect(help()).toBe('Used only for the skills catalog.')
  health={'github:api_key':'needsAttention'}
  await act(async()=>{for(const listener of changed)listener()})
  expect(row().textContent).toContain("GitHub didn't accept your token.")
  expect(help()).toBe("It may have expired or been revoked. Until it's replaced or removed, the catalog uses GitHub without a token.")
})
it('phase17 T-I-142 shows one Groq key field and a Voice reference to its AI row',async()=>{
  await render()
  const voice=host.querySelector('[data-anchor="voice"]')!
  act(()=>button(voice,'Add a Groq key').click())
  await act(async()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(undefined))))
  expect(host.querySelectorAll('[data-anchor="groq"] input')).toHaveLength(1)
  expect(host.querySelector('[data-anchor="groq"] input')?.getAttribute('aria-label')).toBe('Groq API key')
  expect(voice.querySelector('input')).toBeNull()
})
it('phase17 T-I-127 key and token fields name their company in the placeholder and accessible name',async()=>{
  token=true
  await render()
  const field=(anchor:string,open:string)=>{
    const row=host.querySelector(`[data-anchor="${anchor}"]`)!
    act(()=>button(row,open).click())
    const input=row.querySelector('input')!
    return [input.getAttribute('aria-label'),input.placeholder,input.type,input.value]
  }
  expect(field('groq','Add key')).toStrictEqual(['Groq API key','Paste your Groq key','password',''])
  expect(field('deepgram','Add key')).toStrictEqual(['Deepgram API key','Paste your Deepgram key','password',''])
  // Replace opens the same empty field as Add, with the same company wording.
  expect(field('github-token','Replace token'))
    .toStrictEqual(['GitHub token','Paste your GitHub token','password',''])
})


it('phase17 T-I-111 a first run distinguishes required AI setup from optional feature groups',async()=>{
  vi.mocked(window.electronAPI.searchKeyStatus).mockImplementation(async providerId=>({providerId,stored:false}))
  await render()
  const summary=host.querySelector('.connections-summary')!
  const rows=[...summary.children]
  expect(rows[0].textContent).toContain('Not set up')
  expect(rows[0].textContent).toContain('The AI chat needs at least one')
  expect(rows[0].querySelector('.connection-summary-detail')?.textContent).toBe('The AI chat needs at least one')
  expect(rows[0].textContent).not.toContain('Optional')
  for (const row of rows.slice(1)) expect(row.textContent).toContain('Optional')
  expect(host.querySelector('[data-anchor="ai-models"] > p')?.textContent).toContain('never switches to another by itself')
  expect(host.querySelector('[data-anchor="voice"] > p')?.textContent).toContain('Optional. Turns your speech into text')
  expect(host.querySelector('[data-anchor="web-search"]')).toBeNull()
  expect(host.querySelector('[data-anchor="github"] > p')?.textContent).toContain('Optional. Only needed to add skills from private GitHub repos')
})

it('phase17 T-I-019 a failed confirmed key removal keeps the saved connection and shows the row failure', async () => {
  statuses=[{id:'groq',method:'api_key',connected:true,health:'ok'}]
  useSettingsStore.setState({agentDefaultModel:{provider:'groq',model:'test-model'}})
  vi.mocked(window.electronAPI.authDelete).mockRejectedValue(new Error('disk unavailable'))
  await render()
  await act(async()=>button(host.querySelector('[data-anchor="groq"]')!,'Remove key').click())
  const dialog=document.querySelector('[data-confirm-dialog]')!
  expect(document.activeElement?.textContent).toBe('Cancel')
  await act(async()=>button(dialog,'Remove key').click())
  const row=host.querySelector('[data-anchor="groq"]')!
  expect(row.textContent).toContain('Key saved')
  expect(row.querySelector('[role="alert"]')?.textContent).toBe("Couldn't remove this key. Try again.")
  expect(statuses).toStrictEqual([{id:'groq',method:'api_key',connected:true,health:'ok'}])
})

it('phase17 T-I-112 summary states have marks and words and group names focus their headings',async()=>{
  statuses=[{id:'groq',method:'api_key',connected:true}]
  await render()
  const rows=[...host.querySelectorAll('.connections-summary > div')]
  expect(rows[0].querySelector('.connection-dot-connected')).toBeTruthy()
  expect(rows[0].textContent).toContain('Connected')
  expect(rows[2].querySelector('.connection-dot-missing')).toBeTruthy()
  expect(rows[2].textContent).toContain('Not set up')
  act(()=>button(rows[1],'Voice').click())
  expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({block:'start'})
  expect(document.activeElement).toBe(host.querySelector('[data-anchor="voice"] > h4'))
  expect(host.querySelector('[data-anchor="voice"]')!.hasAttribute('data-settings-highlight')).toBe(false)
  // Needs attention: a warning triangle instead of a dot, with its word.
  health={'deepgram:api_key':'needsAttention'}
  await act(async()=>{for(const listener of changed)listener()})
  const voice=host.querySelectorAll('.connections-summary > div')[1]
  const attention=voice.querySelector('.connection-status-attention')!
  expect(attention.textContent).toBe('Needs attention')
  expect(attention.querySelector('svg')).toBeTruthy()
  expect(attention.querySelector('.connection-dot')).toBeNull()
  // Each mark has its own color: a filled dot, a hollow dot, and the warning color.
  const css=readFileSync(path.resolve(__dirname,'settingsDialog.css'),'utf8')
  const rule=(selector:string)=>css.match(new RegExp(`\\${selector} \\{([^}]*)\\}`))?.[1]??''
  expect(rule('.connection-dot-connected')).toMatch(/background: var\(--status-working\)/)
  expect(rule('.connection-dot-missing')).toMatch(/border: 1px solid/)
  expect(rule('.connection-dot-missing')).not.toMatch(/background/)
  expect(rule('.connection-status-attention')).toMatch(/color: var\(--status-waiting\)/)
})
it('phase17 T-I-114 feature rejection marks appear in summary and rows and clear together on a later main update',async()=>{
  token=true;health={'deepgram:api_key':'needsAttention','github:api_key':'needsAttention'}
  vi.mocked(window.electronAPI.voiceKeyStatus).mockResolvedValue({deepgram:'stored',groq:'missing'})
  await render()
  for(const id of ['deepgram','github-token'])expect(host.querySelector(`[data-anchor="${id}"] .connection-status-attention`)).toBeTruthy()
  expect(host.querySelectorAll('.connections-summary .connection-status-attention')).toHaveLength(2)
  expect([...host.querySelectorAll('.connection-summary-detail button')].map(el=>el.textContent)).toStrictEqual([
    "Deepgram didn't accept your key","GitHub didn't accept your token",
  ])
  health={}
  await act(async()=>{for(const listener of changed)listener()})
  expect(host.querySelectorAll('.connections-summary .connection-status-attention')).toHaveLength(0)
  for(const id of ['deepgram','github-token'])expect(host.querySelector(`[data-anchor="${id}"] .connection-dot-connected`)).toBeTruthy()
})
it('phase17 T-I-123 OpenAI offers independent labelled subscription and key lines and removing either keeps the other',async()=>{
  statuses=[{id:'openai-codex',method:'oauth',connected:true},{id:'openai',method:'api_key',connected:true}]
  vi.mocked(window.electronAPI.authDelete).mockImplementation(async id=>{statuses=statuses.filter(status=>status.id!==id)})
  await render()
  const openai=()=>host.querySelector('[data-anchor="openai"]')!
  expect([...openai().querySelectorAll('.connection-method')].map(el=>el.textContent)).toStrictEqual(['ChatGPT subscription','API key'])
  expect(openai().textContent).toContain('Signed in')
  expect(openai().textContent).not.toContain('instead')
  await act(async()=>button(openai(),'Remove key').click())
  expect(statuses.map(status=>status.id)).toStrictEqual(['openai-codex'])
  expect(openai().textContent).toContain('Signed in');expect(button(openai(),'Add key')).toBeDefined()
  statuses=[{id:'openai-codex',method:'oauth',connected:true},{id:'openai',method:'api_key',connected:true}]
  await act(async()=>{for(const listener of changed)listener()})
  await act(async()=>button(openai(),'Sign out').click())
  expect(statuses.map(status=>status.id)).toStrictEqual(['openai'])
  expect(openai().textContent).toContain('Key saved');expect(button(openai(),'Sign in with ChatGPT')).toBeDefined()
})
it('phase17 T-I-129 environment-only Anthropic and Groq show variable notes and the environment summary; Voice needs a Groq key saved here (changed 2026-12-16 by Voice Models)',async()=>{
  statuses=[{id:'anthropic',method:'env',connected:true,environmentVariable:'ANTHROPIC_API_KEY'},{id:'groq',method:'env',connected:true,environmentVariable:'GROQ_API_KEY'}]
  // Voice doesn't use an environment key (Voice Models Decision 8): its status says missing.
  vi.mocked(window.electronAPI.voiceKeyStatus).mockResolvedValue({deepgram:'missing',groq:'missing'})
  await render()
  const anthropic=host.querySelector('[data-anchor="anthropic"]')!
  expect(anthropic.textContent).toContain('Using the API key from your environment')
  expect(anthropic.textContent).toContain('Found in ANTHROPIC_API_KEY, set outside CoOperate.')
  expect(button(anthropic,'Change')).toBeUndefined();expect(button(anthropic,'Add API key')).toBeDefined()
  expect(button(anthropic,'Sign in with Claude')).toBeDefined()
  expect(button(anthropic,'Remove key')).toBeUndefined();expect(button(anthropic,'Replace key')).toBeUndefined()
  const groq=host.querySelector('[data-anchor="groq"]')!
  expect(groq.textContent).toContain('Using the key from your environment (GROQ_API_KEY)')
  expect(groq.textContent).toContain('Found in GROQ_API_KEY, set outside CoOperate.')
  expect(host.querySelector('.connections-summary')?.textContent).toContain('Anthropic (key from environment)')
  const voice=host.querySelector('[data-anchor="voice"]')!
  expect(voice.textContent).toContain("Needs a key saved here. Voice doesn't use the one in your environment.")
  expect(voice.textContent).not.toContain('✓')
  expect(voice.querySelector('input')).toBeNull()
})

it('phase17 T-I-111 renders the full Research purpose lines and company help',async()=>{
 await render()
 const expected={
  'ai-models':"The AI chat needs at least one. A subscription uses a plan you already pay for; an API key is billed per use by that company. CoOperate uses whichever one belongs to the model you pick, and never switches to another by itself.",
  voice:"Optional. Turns your speech into text so you can talk to the AI instead of typing. Set up any of these, then choose the order they're tried in Voice settings.",
  github:"Optional. Only needed to add skills from private GitHub repos, or if adding many skills hits GitHub's limit for anonymous use.",
 }
 for(const [anchor,text] of Object.entries(expected))expect(host.querySelector(`[data-anchor="${anchor}"] > p`)?.textContent).toBe(text)
 expect(host.querySelector('[data-anchor="openai"]')?.textContent).toContain('Both can be set. Each model in the model list shows which one it uses.')
 expect(host.textContent).toContain('Use your Copilot subscription.')
})

it('phase17 Connections names and summary formats resolve from translation resources',async()=>{
 const {i18n}=await import('../../shared/i18n')
 const changes={
  'connections.providerNames.groq':'Localized Groq',
  'connections.joinedNames':'{{second}} + {{first}}',
  'connections.subscriptionName':'{{method}} / {{company}}',
  'connections.listSeparator':' | ',
 }
 const previous=Object.fromEntries(Object.keys(changes).map(key=>[key,i18n.getResource('en','settings',key)]))
 try{
  for(const [key,value] of Object.entries(changes))i18n.addResource('en','settings',key,value)
  statuses=[{id:'anthropic',method:'oauth',connected:true},{id:'groq',method:'api_key',connected:true}]
  vi.mocked(window.electronAPI.voiceKeyStatus).mockResolvedValue({deepgram:'stored',groq:'stored'})
  await render()
  const details=[...host.querySelectorAll('.connection-summary-detail')].map(el=>el.textContent)
  expect(details[0]).toBe('Claude subscription / Anthropic | Localized Groq')
  expect(details[1]).toBe('Localized Groq + Deepgram')
 }finally{for(const [key,value] of Object.entries(previous))i18n.addResource('en','settings',key,value)}
})

it.each([
 ['groq','api_key','Groq model','API key','Remove key','key'],
 ['openai-codex','oauth','GPT model','ChatGPT subscription','Sign out','sign-in'],
] as const)('phase17 T-I-134 D-3 names the paid default and its method for %s',async(id,method,label,payment,action,noun)=>{
 statuses=[{id,method,connected:true}]
 useSettingsStore.setState({agentDefaultModel:{provider:id,model:'default-id'}})
 vi.mocked(window.electronAPI.agentListModels).mockResolvedValue([{provider:id,id:'default-id',label,method,reasoning:false,contextWindow:100}])
 await render()
 const row=host.querySelector(id==='groq'?'[data-anchor="groq"]':'[data-anchor="openai"]')!
 await act(async()=>button(row,action).click())
 expect(document.querySelector('[data-confirm-dialog]')?.textContent).toContain(`Your default model, ${label} · ${payment}, uses this ${noun}.`)
})
it('phase17 Connections keeps its model and voice row labels after search keys move',async()=>{
 statuses=[{id:'groq',method:'api_key',connected:true}]
 await render()
 expect(host.querySelector('[data-anchor="openai"]')?.textContent).toContain('API key')
 expect(host.querySelector('[data-anchor="anthropic"]')?.textContent).toContain('Sign in with Claude')
 expect(host.querySelector('[data-anchor="web-search"]')).toBeNull()
 const voice=host.querySelector('[data-anchor="voice"]')!
 expect(voice.textContent).toContain('Text only after you stop.')
 expect(voice.querySelector('.connection-groq-reference')?.textContent).toContain('Uses your Groq key from AI models')
 expect([...host.querySelectorAll('button')].some(el=>el.textContent==='Add')).toBe(true)
})

it('phase17 T-I-134 D-3 asks for the only connection and for the default model’s connection; '
  + 'only the latter names the default, and the button matches the action', async () => {
  const dialog = () => document.querySelector('[data-confirm-dialog]')
  const open = async (anchor: string, action: string) => {
    await act(async () => button(host.querySelector(`[data-anchor="${anchor}"]`)!, action).click())
    const shown = dialog()!
    return {
      title: shown.querySelector('h3')?.textContent,
      body: shown.querySelector('p')?.textContent,
      buttons: [...shown.querySelectorAll('button')].map(each => each.textContent),
    }
  }
  const close = () => act(() => button(dialog()!, 'Cancel').click())
  // The only connection, with a default that belongs to no saved connection.
  useSettingsStore.setState({ agentDefaultModel: { provider: 'mistral', model: 'other' } })
  statuses = [{ id: 'groq', method: 'api_key', connected: true }]
  await render()
  expect(await open('groq', 'Remove key')).toStrictEqual({
    title: 'Remove your Groq API key?',
    body: 'Chats that use these models will stop working until you connect again.',
    buttons: ['Cancel', 'Remove key'],
  })
  close()
  statuses = [{ id: 'openai-codex', method: 'oauth', connected: true }]
  await act(async () => { for (const listener of changed) listener() })
  const signOut = await open('openai', 'Sign out')
  expect(signOut.title).toBe('Sign out of your ChatGPT subscription?')
  expect(signOut.body).not.toContain('default model')
  expect(signOut.buttons).toStrictEqual(['Cancel', 'Sign out'])
  close()

  // The default model's connection beside another one: D-3 names the default.
  useSettingsStore.setState({ agentDefaultModel: { provider: 'groq', model: 'default-id' } })
  statuses = [
    { id: 'groq', method: 'api_key', connected: true },
    { id: 'openai', method: 'api_key', connected: true },
  ]
  await act(async () => { for (const listener of changed) listener() })
  const withDefault = await open('groq', 'Remove key')
  expect(withDefault.body).toContain('Your default model, ')
  expect(withDefault.body).toContain('uses this key.')
  expect(withDefault.buttons).toStrictEqual(['Cancel', 'Remove key'])
  close()
  // Not the default's connection and not the only one: no D-3.
  await act(async () => button(host.querySelector('[data-anchor="openai"]')!, 'Remove key').click())
  expect(dialog()).toBeNull()
  expect(window.electronAPI.authDelete).toHaveBeenCalledWith('openai')
})

it.each([
  ['an environment key takes over',
    { id: 'groq', method: 'api_key', connected: true, environmentVariable: 'GROQ_API_KEY' }, 'groq',
    [{ id: 'groq', method: 'env', connected: true, environmentVariable: 'GROQ_API_KEY' }],
    'Using the key from your environment (GROQ_API_KEY)'],
  ['the key was rejected',
    { id: 'groq', method: 'api_key', connected: true, health: 'needsAttention' }, 'groq', [],
    'Not connected'],
  ['the default is First available', { id: 'groq', method: 'api_key', connected: true }, null, [],
    'Not connected'],
] as const)('phase17 T-I-135 no D-3 when %s; the row returns to its state and focus goes to Add key',
  async (_case, status, provider, after, text) => {
    statuses = [{ ...status }]
    useSettingsStore.setState({
      agentDefaultModel: provider ? { provider, model: 'default-id' } : null,
    })
    vi.mocked(window.electronAPI.authDelete)
      .mockImplementation(async () => { statuses = after.map(each => ({ ...each })) })
    await render()
    const row = () => host.querySelector('[data-anchor="groq"]')!
    await act(async () => button(row(), 'Remove key').click())
    expect(document.querySelector('[data-confirm-dialog]')).toBeNull()
    expect(window.electronAPI.authDelete).toHaveBeenCalledWith('groq')
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    expect(row().textContent).toContain(text)
    expect(document.activeElement).toBe(button(row(), 'Add key'))
  })

it('phase17 T-I-135 no D-3 when the sign-in has already expired; the row returns to Not connected',
  async () => {
  statuses = [{ id: 'openai-codex', method: 'oauth', connected: true, health: 'needsAttention' }]
  // The expired sign-in is the only connection and the default uses it, so only expiry skips D-3.
  useSettingsStore.setState({ agentDefaultModel: { provider: 'openai-codex', model: 'default-id' } })
  vi.mocked(window.electronAPI.authDelete).mockImplementation(async () => { statuses = [] })
  await render()
  const row = () => host.querySelector('[data-anchor="openai"]')!
  expect(row().textContent).toContain('Sign-in expired')
  await act(async () => button(row(), 'Sign out').click())
  expect(document.querySelector('[data-confirm-dialog]')).toBeNull()
  expect(window.electronAPI.authDelete).toHaveBeenCalledWith('openai-codex')
  await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
  expect(row().textContent).toContain('Not connected')
  // Focus lands on the line's own [Sign in], not on the page.
  expect((document.activeElement as HTMLElement | null)?.textContent).toMatch(/^Sign in/)
  expect(row().contains(document.activeElement)).toBe(true)
})

// Phase 20 (CoOperate Rename), REQ-023. Test Plan: cooperate-rename
it('T-U-20.1.44 with the catalog hidden there is no GitHub token row, group or summary entry, even with a saved, rejected token',async()=>{
  catalogSwitch.on=false; token=true; health={'github:api_key':'needsAttention'}
  await render()
  expect(host.querySelector('[data-anchor="github-token"]')).toBeNull()
  expect(host.querySelector('[data-anchor="github"]')).toBeNull()
  expect(host.textContent).not.toContain('GitHub token')
  expect(host.textContent).not.toContain("GitHub didn't accept your token")
  expect(host.textContent).not.toContain('skills catalog')
  // Other connections are still there.
  expect(host.querySelector('[data-anchor="deepgram"]')).not.toBeNull()
  expect(host.textContent).toContain('GitHub Copilot')
})

it('T-I-23.2.25 while joined, each AI models row is marked "On {{server}}" (the server\'s sign-ins, keys and model servers); the speech keys, this computer\'s, are not (Parked 28 A)', async () => {
  const { setServedSettings } = await import('../stores/settingsStore')
  setServedSettings({ workspaceId: 'ws-joined', serverId: 'srv_home', serverName: 'home-mac', values: {}, overrides: {}, reachable: true })
  try {
    await render()
    const marks = [...host.querySelectorAll('[data-anchor="ai-models"] [data-side-mark="server"]')]
    expect(marks.length).toBeGreaterThan(1)
    expect(marks.every(mark => mark.textContent === 'On home-mac')).toBe(true)
    expect(host.querySelector('[data-anchor="voice"] [data-side-mark]')).toBeNull()
    expect(host.querySelector('[data-anchor="github"] [data-side-mark]')).toBeNull()
  } finally {
    setServedSettings(null)
  }
})
