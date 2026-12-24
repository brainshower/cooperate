import React,{act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi, test} from 'vitest'
import {CustomEndpointSettings} from '../CustomEndpointSettings'
import type {AuthProviderStatus,CustomOpenAIProvider} from '../../../shared/types'
import {useSettingsStore} from '../../stores/settingsStore'
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
let host:HTMLDivElement,root:Root,items:CustomOpenAIProvider[]
beforeEach(()=>{
 items=[];host=document.createElement('div');document.body.append(host);root=createRoot(host)
 Object.assign(window,{electronAPI:{agentCustomModelsGet:vi.fn(async()=>items),onAuthChanged:()=>()=>{},agentCustomModelsListRemote:vi.fn(async()=>({result:'ok',models:['model-a','model-b']})),agentCustomModelsSave:vi.fn(async()=>{}),agentCustomModelsDelete:vi.fn(async()=>{})}})
})
afterEach(()=>{act(()=>root.unmount());host.remove();vi.useRealTimers()})
const click=(text:string)=>act(async()=>[...host.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent===text)!.click())
const render=()=>act(async()=>root.render(<CustomEndpointSettings onRefresh={async()=>{}}/>))
function fill(index:number|HTMLInputElement,value:string){const input=typeof index==='number'?host.querySelectorAll('input')[index]:index;act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}))})}
test('phase17 T-I-140 edit refreshes models without sending a saved secret and preserves missing selected models',async()=>{
 items=[{id:'custom-openai-lab',name:'Lab',baseUrl:'http://localhost:8080/v1',apiKey:'',models:['old-model']}]
 await render();await click('Edit');await click('Refresh list')
 expect(window.electronAPI.agentCustomModelsListRemote).toHaveBeenCalledWith({providerId:'custom-openai-lab',baseUrl:'http://localhost:8080/v1',apiKey:'',explicit:true})
 expect(host.textContent).toContain('old-model');expect(host.textContent).toContain('No longer on the server')
 const old=[...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(button=>button.getAttribute('aria-label')==='old-model')!
 expect(old.checked).toBe(true)
 await click('Save')
 expect(window.electronAPI.agentCustomModelsSave).toHaveBeenCalledWith(expect.objectContaining({id:'custom-openai-lab',apiKey:'',models:['old-model']}))
})
test('phase17 T-I-139 accepts manual names when the endpoint cannot list models and generates its id from the name',async()=>{
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'unlisted'})
 await render();await click('Add');fill(0,'Local lab');fill(1,'http://localhost:8080/v1');await click('Refresh list')
 fill(3,'alpha, beta');await click('Save')
 expect(window.electronAPI.agentCustomModelsSave).toHaveBeenCalledWith(expect.objectContaining({id:'custom-openai-local-lab',name:'Local lab',models:['alpha','beta']}))
})
test('phase17 T-I-139 retains the form and marks its name when an otherwise valid save has no name',async()=>{
 await render();await click('Add');fill(1,'http://localhost:8080/v1');await click('Refresh list');await click('Select all');await click('Save')
 expect(window.electronAPI.agentCustomModelsSave).not.toHaveBeenCalled()
 expect(host.querySelector('input')?.getAttribute('aria-invalid')).toBe('true')
 expect(host.querySelector('[role="alert"]')?.textContent).toBe('Name is required.')
})

test('phase17 T-I-138 endpoint lookup reacts to blur, pauses and key changes; Save needs no chat model; filters above eight',async()=>{
 vi.useFakeTimers()
 await render();await click('Add')
 fill(0,'Server');fill(1,'http://localhost:8080/v1')
 expect(window.electronAPI.agentCustomModelsListRemote).not.toHaveBeenCalled()
 await act(async()=>vi.advanceTimersByTimeAsync(800))
 expect(window.electronAPI.agentCustomModelsListRemote).toHaveBeenCalledWith({baseUrl:'http://localhost:8080/v1',apiKey:'',providerId:''})
 expect(host.textContent).toContain('Connected. The server lists 2 models.')
 expect(host.querySelector('input[placeholder="Filter models"]')).toBeNull()
 expect([...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].every(input=>!input.checked)).toBe(true)
 const save=()=>[...host.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='Save')!
 // No chat model is needed: a server may be used only for speech (Voice Models C-07).
 expect(save().disabled).toBe(false)
 await click('Select all');expect(save().disabled).toBe(false)
 await click('Clear');expect(save().disabled).toBe(false)
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:Array.from({length:9},(_,i)=>`model-${i}`)})
 fill(2,'private-endpoint-key')
 await act(async()=>vi.advanceTimersByTimeAsync(800))
 expect(window.electronAPI.agentCustomModelsListRemote).toHaveBeenLastCalledWith({baseUrl:'http://localhost:8080/v1',apiKey:'private-endpoint-key',providerId:''})
 expect(host.querySelector('input[placeholder="Filter models"]')).toBeTruthy()
 const before=vi.mocked(window.electronAPI.agentCustomModelsListRemote).mock.calls.length
 act(()=>host.querySelectorAll('input')[1].dispatchEvent(new FocusEvent('focusout',{bubbles:true})))
 await act(async()=>{})
 expect(window.electronAPI.agentCustomModelsListRemote).toHaveBeenCalledTimes(before+1)
 await click('Refresh list')
 expect(window.electronAPI.agentCustomModelsListRemote).toHaveBeenCalledTimes(before+2)
 expect(host.textContent).not.toContain('Verify')
 expect(host.querySelector('input[aria-label="Provider id"]')).toBeNull()
})

// Voice Models Plan §7 Decision 9, GAP-035: the saved key follows an edited address only on the
// person's own act. The lookup while typing asks without it (main then keeps the key to the saved
// address, ipcCoding.test.ts); leaving the field and Refresh list ask with it.
test('T-I-027 on Edit, the lookup while typing a new address is not the person\'s act; leaving the field and Refresh list are',async()=>{
 vi.useFakeTimers()
 items=[{id:'custom-openai-lab',name:'Lab',baseUrl:'https://speech.example.com/v1',apiKey:'',models:['model-a']}]
 const calls=vi.mocked(window.electronAPI.agentCustomModelsListRemote).mock.calls
 await render();await click('Edit')
 await act(async()=>vi.advanceTimersByTimeAsync(800))
 expect(calls.at(-1)![0]).toStrictEqual({baseUrl:'https://speech.example.com/v1',apiKey:'',providerId:'custom-openai-lab'})
 // A pause on a half-typed address: the timed lookup runs, not marked as the person's act.
 fill(1,'https://speech.example.co')
 await act(async()=>vi.advanceTimersByTimeAsync(800))
 expect(calls.at(-1)![0]).toStrictEqual({baseUrl:'https://speech.example.co',apiKey:'',providerId:'custom-openai-lab'})
 // The address finished and the field left before the pause ends: one lookup, marked, and the
 // pending timed one doesn't run after it (it would replace the answer with one made without the key).
 fill(1,'https://speech.example.org/v1')
 const before=calls.length
 act(()=>host.querySelectorAll('input')[1].dispatchEvent(new FocusEvent('focusout',{bubbles:true})))
 await act(async()=>vi.advanceTimersByTimeAsync(800))
 expect(calls).toHaveLength(before+1)
 expect(calls.at(-1)![0]).toStrictEqual({baseUrl:'https://speech.example.org/v1',apiKey:'',providerId:'custom-openai-lab',explicit:true})
 await click('Refresh list')
 expect(calls).toHaveLength(before+2)
 expect(calls.at(-1)![0]).toStrictEqual(expect.objectContaining({baseUrl:'https://speech.example.org/v1',explicit:true}))
 // Typing again ends that: the next pause is a timed lookup once more.
 fill(1,'https://speech.example.org/v2')
 await act(async()=>vi.advanceTimersByTimeAsync(800))
 expect(calls.at(-1)![0]).toStrictEqual({baseUrl:'https://speech.example.org/v2',apiKey:'',providerId:'custom-openai-lab'})
})

test('phase17 T-I-140 an unreachable edit keeps saved models and can save name and key without changing the id or the speech models',async()=>{
 items=[{id:'custom-openai-lab',name:'Lab',baseUrl:'http://localhost:8080/v1',apiKey:'',models:['old-model']}]
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'unreachable'})
 await render();await click('Edit');await click('Refresh list')
 expect(host.textContent).toContain(
  "Can't reach the server, so the model list can't be refreshed. Your saved models are kept.")
 expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true)
 await click('Clear');await click('Select all');fill(0,'Renamed lab');fill(2,'new-private-key');await click('Save')
 expect(window.electronAPI.agentCustomModelsSave).toHaveBeenCalledWith(expect.objectContaining({id:'custom-openai-lab',name:'Renamed lab',apiKey:'new-private-key',models:['old-model']}))
 // With no list from the server the saved speech models are left as they are (none sent).
 expect(vi.mocked(window.electronAPI.agentCustomModelsSave).mock.calls[0][0]).not.toHaveProperty('speechModels')
})
test('phase17 T-I-139 a new unreachable endpoint offers retry without claiming that saved models exist or allowing manual model names',async()=>{
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'unreachable'})
 await render();await click('Add');fill(1,'http://localhost:8080/v1');await click('Refresh list')
 expect(host.textContent).toContain("Can't reach http://localhost:8080/v1. Check that the server is running and the address is right.")
 expect(host.textContent).not.toContain('Your saved models are kept.')
 expect(host.querySelector('input[aria-label="Model names"]')).toBeNull()
 expect([...host.querySelectorAll('button')].some(button=>button.textContent==='Try again')).toBe(true)
 const lookups=vi.mocked(window.electronAPI.agentCustomModelsListRemote).mock.calls.length
 await click('Try again')
 expect(window.electronAPI.agentCustomModelsListRemote).toHaveBeenCalledTimes(lookups+1)
})

test('phase17 T-I-138 shows exact empty, checking and nothing-selected endpoint wording',async()=>{
 vi.useFakeTimers()
 let finish!: (value:{result:'ok';models:string[]})=>void
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockReturnValue(new Promise(resolve=>{finish=resolve}))
 await render()
 expect(host.querySelector('h5')?.textContent).toBe('Custom endpoint')
 await click('Add')
 expect(host.textContent).toContain('Enter the server address to see its models.')
 expect(host.querySelector('input[type="password"]')?.getAttribute('placeholder')).toBe('Optional')
 expect(host.querySelector('label[for="endpoint-apiKey"]')?.textContent).toBe('API key')
 fill(1,'http://localhost:8080/v1')
 await act(async()=>vi.advanceTimersByTimeAsync(800))
 expect(host.textContent).toContain('Asking the server for its models…')
 await act(async()=>finish({result:'ok',models:['one']}))
 expect(host.textContent).toContain('Leave empty for a server you use only for speech.')
 expect(host.textContent).not.toContain('Pick at least one model')
 expect([...host.querySelectorAll<HTMLButtonElement>('button')].find(el=>el.textContent==='Save')?.disabled).toBe(false)
})
test.each(['needs-key','rejected','empty'] as const)('phase17 T-I-139 endpoint model box explains %s',async state=>{
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue(state==='empty'?{result:'ok',models:[]}:{result:state})
 await render();await click('Add');fill(1,'http://localhost:8080/v1');await click('Refresh list')
 // A lookup error never offers a field to type model names.
 expect(host.querySelector('input[aria-label="Model names"]')).toBeNull()
 expect(host.querySelector('.connection-model-empty')?.textContent).toBe(state==='empty'?'No models to show yet.':'The server needs a valid key before it shows its models.')
 if(state==='rejected')expect(host.querySelector('[role="alert"]')?.textContent).toBe("The server didn't accept this API key. Check the key, or leave it empty if the server doesn't need one.")
 if(state==='needs-key')
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('This server needs an API key.')
})

const D5_BODY="Its models will no longer appear in CoOperate. Chats that use them will stop working until you pick another model. The server itself isn't changed."
const DEFAULT_CHANGES='Your default model will change to the first available one.'
test.each([
 ["the default model is the endpoint's",'custom-openai-lab',[],[DEFAULT_CHANGES]],
 ['the endpoint is the only AI connection','groq',[],[DEFAULT_CHANGES]],
 ["another connection is the default's",'groq',[{id:'groq',method:'api_key',connected:true}],[]],
 ['the default is First available',null,[],[]],
] as const)("phase17 T-I-140 Remove asks D-5 with focus on Cancel, adding D-3's one sentence only when %s",async(_case,provider,others,extra)=>{
 items=[{id:'custom-openai-lab',name:'Lab',baseUrl:'http://localhost:8080/v1',apiKey:'',models:['old-model']}]
 useSettingsStore.setState({agentDefaultModel:provider?{provider,model:'old-model'}:null})
 const statuses:AuthProviderStatus[]=[{id:'custom-openai-lab',method:'custom',connected:true},...others]
 await act(async()=>root.render(<CustomEndpointSettings statuses={statuses} onRefresh={async()=>{}}/>))
 await click('Remove')
 const dialog=document.querySelector('[data-confirm-dialog]')!
 expect(dialog.querySelector('h3')?.textContent).toBe('Remove Lab?')
 expect([...dialog.querySelectorAll('p')].map(p=>p.textContent)).toStrictEqual([D5_BODY,...extra])
 await act(async()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())))
 expect(document.activeElement?.textContent).toBe('Cancel')
 await act(async()=>[...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='Cancel')!.click())
 expect(document.querySelector('[data-confirm-dialog]')).toBeNull()
 expect(window.electronAPI.agentCustomModelsDelete).not.toHaveBeenCalled()
 // Cancel returns focus to the endpoint's row.
 await act(async()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())))
 expect(document.activeElement?.closest('[data-endpoint-id="custom-openai-lab"]')).toBeTruthy()
})

test('phase17 T-I-139 unlisted offers the comma-separated field; bad addresses and duplicate names are refused',
 async()=>{
  items=[{id:'custom-openai-lab',name:'Lab',baseUrl:'http://localhost:8080/v1',apiKey:'',models:['m']}]
  vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'unlisted'})
  await render();await click('Add another endpoint')
  // An address without http:// or https:// is refused on blur, and no lookup runs.
  fill(1,'localhost:9000/v1')
  act(()=>host.querySelectorAll('input')[1].dispatchEvent(new FocusEvent('focusout',{bubbles:true})))
  await act(async()=>{})
  expect(host.textContent).toContain('Enter a full address starting with http:// or https://.')
  expect(host.querySelectorAll('input')[1].getAttribute('aria-invalid')).toBe('true')
  expect(window.electronAPI.agentCustomModelsListRemote).not.toHaveBeenCalled()
  // Unlisted: the server's text and a field for comma-separated names.
  fill(1,'http://localhost:9000/v1');await click('Refresh list')
  expect(host.textContent)
   .toContain('The server does not list models. Enter model names separated by commas.')
  const names=host.querySelector<HTMLInputElement>('input[aria-label="Model names"]')
  expect(names).toBeTruthy()
  // A name already used by another endpoint (any case) is refused on Save.
  fill(0,' lab ');fill(3,'alpha, beta');await click('Save')
  expect(window.electronAPI.agentCustomModelsSave).not.toHaveBeenCalled()
  expect(host.textContent).toContain('You already have an endpoint called lab. Use a different name.')
  expect(host.querySelector('input')?.getAttribute('aria-invalid')).toBe('true')
 })

test('phase17 T-I-140 saved row text, Add another endpoint, saved models first and ticked, and a grey '
 + 'dot with Try again after a failed real request',async()=>{
  items=[{id:'custom-openai-lab',name:'Lab',baseUrl:'http://localhost:8080/v1',apiKey:'',
   models:['saved-b','saved-a']}]
  const onRefresh=vi.fn(async()=>{})
  Object.assign(window.electronAPI,{authRetry:vi.fn(async()=>{})})
  const show=(statuses:AuthProviderStatus[])=>
   act(async()=>root.render(<CustomEndpointSettings statuses={statuses} onRefresh={onRefresh}/>))
  await show([{id:'custom-openai-lab',method:'custom',connected:true}])
  const row=()=>host.querySelector('[data-endpoint-id="custom-openai-lab"]')!
  expect(row().querySelector('.connection-status')?.textContent)
   .toBe('Lab · http://localhost:8080/v1 · 2 models')
  expect(row().querySelector('.connection-dot-connected')).toBeTruthy()
  expect([...host.querySelectorAll('button')].some(button=>button.textContent==='Add another endpoint'))
   .toBe(true)
  // A real request that couldn't connect: grey dot, the can't-reach line and Try again.
  await show([{id:'custom-openai-lab',method:'custom',connected:true,health:'unreachable'}])
  expect(row().querySelector('.connection-dot-unreachable')).toBeTruthy()
  expect(row().textContent).toContain("Can't reach Lab right now")
  await click('Try again')
  expect(window.electronAPI.authRetry).toHaveBeenCalledWith('custom-openai-lab')
  // Edit: the saved models come first and are ticked; the server's other models are not.
  vi.mocked(window.electronAPI.agentCustomModelsListRemote)
   .mockResolvedValue({result:'ok',models:['model-a','saved-a']})
  await click('Edit');await click('Refresh list')
  const boxes=[...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
  expect(boxes.map(box=>[box.getAttribute('aria-label'),box.checked]))
   .toStrictEqual([['saved-b',true],['saved-a',true],['model-a',false]])
 })
test('T-I-23.1.19 model counts use the right plural in the saved row and the lookup result',async()=>{
 items=[{id:'custom-openai-one',name:'One',baseUrl:'http://localhost:8080/v1',apiKey:'',models:['only']},
  {id:'custom-openai-two',name:'Two',baseUrl:'http://localhost:8081/v1',apiKey:'',models:['a','b']}]
 await render()
 const text=(id:string)=>host.querySelector(`[data-endpoint-id="${id}"] .connection-status`)?.textContent
 expect(text('custom-openai-one')).toBe('One · http://localhost:8080/v1 · 1 model')
 expect(text('custom-openai-two')).toBe('Two · http://localhost:8081/v1 · 2 models')
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:['only']})
 vi.useFakeTimers()
 await click('Add another endpoint');fill(0,'Server');fill(1,'http://localhost:9000/v1')
 await act(async()=>vi.advanceTimersByTimeAsync(800))
 expect(host.textContent).toContain('Connected. The server lists 1 model.')
 expect(host.textContent).not.toContain('1 models')
 // Two: the plural.
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:['a','b']})
 fill(1,'http://localhost:9001/v1')
 await act(async()=>vi.advanceTimersByTimeAsync(800))
 expect(host.textContent).toContain('Connected. The server lists 2 models.')
 vi.useRealTimers()
})

// Always-On Server C-15 (REQ-013 AC1–AC3; T-I-23.2.17, .18): in a workspace joined to a server app the lookup runs there.
test('C-15 in a joined workspace the form names the server: found from it, or it can’t reach the address (and what a loopback address means there); the list is the server’s',async()=>{
 const {useAppStore}=await import('../../stores/appStore')
 useAppStore.setState({selectedWorkspaceId:'joined-ws'})
 Object.assign(window.electronAPI,{serveJoinedServer:vi.fn(async(id:string)=>id==='joined-ws'?{server:'matt@home-mac'}:null)})
 await render();await act(async()=>{})
 expect(window.electronAPI.agentCustomModelsGet).toHaveBeenLastCalledWith('joined-ws')
 await click('Add');fill(0,'Home');fill(1,'http://10.0.0.5:11434/v1');await click('Refresh list')
 expect(window.electronAPI.agentCustomModelsListRemote).toHaveBeenLastCalledWith(expect.objectContaining({baseUrl:'http://10.0.0.5:11434/v1',workspaceId:'joined-ws'}))
 expect(host.querySelector('.connection-endpoint-found')?.textContent).toBe('Connected from matt@home-mac. It lists 2 models.')
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'unreachable'})
 fill(1,'http://127.0.0.1:11434/v1')
 await act(async()=>{host.querySelectorAll('input')[1].dispatchEvent(new FocusEvent('focusout',{bubbles:true}))})
 expect(host.querySelector('.connection-endpoint-found')).toBeNull()
 const said=host.querySelector('.connection-field-error')?.textContent??''
 expect(said).toContain("matt@home-mac can't reach http://127.0.0.1:11434/v1.")
 expect(said).toContain('An address on this computer means something different on matt@home-mac.')
 expect(said).not.toContain('Connected')
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:['m']})
 await click('Try again');await click('Select all');await click('Save')
 expect(window.electronAPI.agentCustomModelsSave).toHaveBeenCalledWith(expect.objectContaining({name:'Home'}),'joined-ws')
 useAppStore.setState({selectedWorkspaceId:''})
})

// Voice Models C-07 (Test Plan: voice-models §4.2).
const SPEECH_BOX={id:'custom-openai-speech-box',name:'Speech box',baseUrl:'http://127.0.0.1:8000/v1',apiKey:'',models:[],speechModels:['speech-model-small']}
const typedList={result:'ok' as const,models:['chat-model-mini'],speechModels:['speech-model-small','speech-model-large'],typed:true}
test('T-I-009 a typed server: chat and speech models apart, saved with no chat model, speech models sent',async()=>{
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue(typedList)
 await render();await click('Add');fill(0,'Speech box');fill(1,'http://127.0.0.1:8000/v1');await click('Refresh list')
 expect(host.querySelector('.connection-endpoint-found')?.textContent).toBe('Connected. The server lists 1 chat model and 2 speech models.')
 // The chat box offers chat models only; the speech models are listed one per line below.
 expect([...host.querySelectorAll('.connection-model-id')].map(el=>el.textContent)).toStrictEqual(['chat-model-mini'])
 const label=[...host.querySelectorAll('.connection-endpoint-grid > label')].find(el=>el.textContent?.startsWith('Chat models'))!
 expect(label.textContent).toBe('Chat models Optional')
 expect([...host.querySelectorAll('[data-endpoint-speech-models] li')].map(el=>el.textContent)).toStrictEqual(['speech-model-small','speech-model-large'])
 expect(host.querySelector('[data-endpoint-speech-models]')?.textContent).not.toContain(' · ')
 expect(host.querySelector('[data-endpoint-speech-models] .connection-caption')?.textContent).toBe('Choose them in Voice settings.')
 await click('Save')
 expect(window.electronAPI.agentCustomModelsSave).toHaveBeenCalledWith(expect.objectContaining({name:'Speech box',models:[],speechModels:['speech-model-small','speech-model-large']}))
})
test('T-I-009 the speech model the chain uses is marked with its slot; the others are not',async()=>{
 items=[SPEECH_BOX]
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue(typedList)
 useSettingsStore.setState({voiceSpeechChain:[{service:'deepgram'},{service:'speech-server',endpointId:'custom-openai-speech-box',model:'speech-model-large'}]})
 try{
  await render();await click('Edit');await click('Refresh list')
  const rows=[...host.querySelectorAll<HTMLElement>('[data-endpoint-speech-models] li')]
  expect(rows.map(el=>el.textContent)).toStrictEqual(['speech-model-small','speech-model-largeUsed in Voice: fallback 1'])
  expect(rows.map(el=>!!el.querySelector('svg'))).toStrictEqual([false,true])
  expect(rows.map(el=>el.dataset.used)).toStrictEqual([undefined,'true'])
  await act(async()=>useSettingsStore.setState({voiceSpeechChain:[{service:'speech-server',endpointId:'custom-openai-speech-box',model:'speech-model-small'}]}))
  expect(host.querySelector('[data-endpoint-speech-models] li')?.textContent).toBe('speech-model-smallUsed in Voice: primary')
 }finally{useSettingsStore.setState({voiceSpeechChain:[{service:'deepgram'}]})}
})
test('T-I-009 an untyped server offers every model as chat and speech; with no speech models there is no speech row',async()=>{
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:['model-a','model-b'],speechModels:['model-a','model-b'],typed:false})
 await render();await click('Add');fill(1,'http://localhost:8080/v1');await click('Refresh list')
 expect(host.querySelector('.connection-endpoint-found')?.textContent).toBe('Connected. The server lists 2 models.')
 expect([...host.querySelectorAll('.connection-model-id')].map(el=>el.textContent)).toStrictEqual(['model-a','model-b'])
 expect([...host.querySelectorAll('[data-endpoint-speech-models] li')].map(el=>el.textContent)).toStrictEqual(['model-a','model-b'])
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:['chat-only'],speechModels:[],typed:true})
 await click('Refresh list')
 expect(host.querySelector('[data-endpoint-speech-models]')).toBeNull()
 expect(host.querySelector('.connection-endpoint-label')).toBeNull()
})
test('T-I-009 removing an endpoint the chain uses names its slots in the confirmation',async()=>{
 items=[SPEECH_BOX]
 useSettingsStore.setState({voiceSpeechChain:[{service:'speech-server',endpointId:'custom-openai-speech-box',model:'speech-model-small'},{service:'groq'}]})
 try{
  await render();await click('Remove')
  const body=[...document.querySelectorAll('[role="dialog"] p')].map(el=>el.textContent)
  expect(body).toContain('Speech box is used as Primary in Voice, and is skipped there until you choose another service.')
 }finally{useSettingsStore.setState({voiceSpeechChain:[{service:'deepgram'}]})}
})

// Voice Models Plan §7 Decision 6b (GAP-002): a server's AI models row counts its speech models too.
test('T-I-021 the AI models row counts speech models: alone with no chat models, after the chat models otherwise',async()=>{
 items=[{...SPEECH_BOX,speechModels:['speech-model-small','speech-model-large']},
  {id:'custom-openai-both',name:'Both',baseUrl:'http://localhost:8081/v1',apiKey:'',models:['chat-model-a'],speechModels:['speech-model-small'],typedSpeechModels:['speech-model-typed']},
  {id:'custom-openai-chat',name:'Chat',baseUrl:'http://localhost:8082/v1',apiKey:'',models:['a','b']},
  {id:'custom-openai-empty',name:'Empty',baseUrl:'http://localhost:8083/v1',apiKey:'',models:[]}]
 await render()
 const text=(id:string)=>host.querySelector(`[data-endpoint-id="${id}"] .connection-status`)?.textContent
 expect(text('custom-openai-speech-box')).toBe('Speech box · http://127.0.0.1:8000/v1 · 2 speech models')
 expect(text('custom-openai-both')).toBe('Both · http://localhost:8081/v1 · 1 model, 2 speech models')
 expect(text('custom-openai-chat')).toBe('Chat · http://localhost:8082/v1 · 2 models')
 expect(text('custom-openai-empty')).toBe('Empty · http://localhost:8083/v1 · 0 models')
 // DGAP-013: each count is one unbreakable piece; the row breaks only between them.
 const counts=(id:string)=>[...host.querySelectorAll(`[data-endpoint-id="${id}"] .connection-status .endpoint-model-count`)].map(el=>el.textContent)
 expect(counts('custom-openai-speech-box')).toStrictEqual(['2 speech models'])
 expect(counts('custom-openai-both')).toStrictEqual(['1 model','2 speech models'])
 expect(counts('custom-openai-chat')).toStrictEqual(['2 models'])
 items=[{...SPEECH_BOX,speechModels:['speech-model-small']}]
 await act(async()=>root.render(<CustomEndpointSettings key="again" onRefresh={async()=>{}}/>))
 expect(text('custom-openai-speech-box')).toBe('Speech box · http://127.0.0.1:8000/v1 · 1 speech model')
})

// Build Spec C-07 "Typed speech model name" (Plan §7 Decision 7b, GAP-003).
const checkAnswer=(answer:unknown)=>Object.assign(window.electronAPI,{voiceSpeechModelCheck:vi.fn(async()=>answer),voiceSpeechModelsRefresh:vi.fn(async()=>{})})
const typedField=()=>host.querySelector<HTMLInputElement>('[data-endpoint-speech-typed] input')
const checkStatus=()=>host.querySelector('[data-endpoint-speech-typed] [role="status"]')?.textContent
test('T-I-019 a server that lists no models gets a speech model name with Check; only a checked name is added, and it is saved',async()=>{
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:[],speechModels:[],typed:false})
 checkAnswer({result:'no-model'})
 await render();await click('Add');fill(0,'Speech box');fill(1,'http://127.0.0.1:8000/v1');fill(2,'typed-key');await click('Refresh list')
 expect(typedField()?.placeholder).toBe('Model name, as the server knows it')
 const check=()=>[...host.querySelectorAll<HTMLButtonElement>('[data-endpoint-speech-typed] button')].find(button=>button.textContent==='Check')!
 expect(check().disabled).toBe(true)
 fill(typedField()!,'speech-model-wrong');await click('Check')
 expect(window.electronAPI.voiceSpeechModelCheck).toHaveBeenCalledWith({baseUrl:'http://127.0.0.1:8000/v1',model:'speech-model-wrong',apiKey:'typed-key'})
 expect(checkStatus()).toBe('The server has no model with this name.')
 expect(host.querySelectorAll('[data-endpoint-speech-models] li')).toHaveLength(0)
 checkAnswer({result:'ready'})
 fill(typedField()!,'speech-model-small');await click('Check')
 expect(checkStatus()).toBe('The server has this model and accepted your key.')
 expect([...host.querySelectorAll('[data-endpoint-speech-models] li span')].map(el=>el.textContent)).toStrictEqual(['speech-model-small'])
 expect(typedField()?.value).toBe('')
 // Several names may be added the same way; Remove takes one out.
 fill(typedField()!,'speech-model-large');await click('Check')
 expect([...host.querySelectorAll('[data-endpoint-speech-models] li span')].map(el=>el.textContent)).toStrictEqual(['speech-model-small','speech-model-large'])
 await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="Remove speech-model-large"]')!.click())
 expect(host.querySelector('[data-endpoint-speech-models] .connection-caption')?.textContent).toBe('Choose them in Voice settings.')
 await click('Save')
 expect(window.electronAPI.agentCustomModelsSave).toHaveBeenCalledWith(expect.objectContaining({name:'Speech box',models:[],typedSpeechModels:['speech-model-small']}))
})
test.each([
 [{result:'rejected'},"The server didn't accept this API key."],
 [{result:'unreachable'},"Couldn't reach the server."],
 [{result:'error',status:502},'The server answered with an error (502).'],
])('T-I-019 a failed check (%o) says why and adds nothing',async(answer,said)=>{
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'unlisted'})
 checkAnswer(answer)
 await render();await click('Add');fill(0,'Speech box');fill(1,'http://127.0.0.1:8000/v1');await click('Refresh list')
 fill(typedField()!,'speech-model-small');await click('Check')
 expect(checkStatus()).toBe(said)
 expect(host.querySelectorAll('[data-endpoint-speech-models] li')).toHaveLength(0)
})
test('T-I-019 typed names are kept on edit while the server still lists nothing, never sent with a saved key, and the check shows while it runs',async()=>{
 items=[{...SPEECH_BOX,speechModels:[],typedSpeechModels:['speech-model-small']}]
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:[],speechModels:[],typed:false})
 let answer:(value:unknown)=>void=()=>{}
 Object.assign(window.electronAPI,{voiceSpeechModelsRefresh:vi.fn(async()=>{}),voiceSpeechModelCheck:vi.fn(()=>new Promise(resolve=>{answer=resolve}))})
 await render();await click('Edit');await click('Refresh list')
 expect([...host.querySelectorAll('[data-endpoint-speech-models] li span')].map(el=>el.textContent)).toStrictEqual(['speech-model-small'])
 fill(typedField()!,'speech-model-large');await click('Check')
 // The window has no saved key to send: the main process uses the endpoint's own, whatever the address (Decision 9).
 expect(window.electronAPI.voiceSpeechModelCheck).toHaveBeenCalledWith({baseUrl:SPEECH_BOX.baseUrl,model:'speech-model-large',providerId:SPEECH_BOX.id})
 expect(checkStatus()).toBe('Checking…')
 await act(async()=>answer({result:'ready'}))
 await click('Save')
 expect(window.electronAPI.agentCustomModelsSave).toHaveBeenCalledWith(expect.objectContaining({id:SPEECH_BOX.id,typedSpeechModels:['speech-model-small','speech-model-large']}))
})
// GAP-017 (Decision 7b): a checked name counts only against the address and key it was checked with.
const listedNames=()=>[...host.querySelectorAll('[data-endpoint-speech-models] li span')].map(el=>el.textContent)
test('T-I-024 a name checked on the Add form is dropped when the address or key changes; Save sends only names checked against both',async()=>{
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:[],speechModels:[],typed:false})
 checkAnswer({result:'ready'})
 await render();await click('Add');fill(0,'Speech box');fill(1,'http://127.0.0.1:8000/v1');fill(2,'typed-key');await click('Refresh list')
 fill(typedField()!,'speech-model-small');await click('Check')
 expect(listedNames()).toStrictEqual(['speech-model-small'])
 // Another address: the name and its "ready" line go.
 fill(1,'http://127.0.0.1:8009/v1');await click('Refresh list')
 expect(listedNames()).toStrictEqual([])
 expect(checkStatus()).toBeFalsy()
 // The same API base written another way is the same address.
 fill(1,'http://127.0.0.1:8000/v1/');await click('Refresh list')
 expect(listedNames()).toStrictEqual(['speech-model-small'])
 // Another key: gone again, and Save stores no unchecked name.
 fill(2,'other-key');await click('Refresh list')
 expect(listedNames()).toStrictEqual([])
 await click('Save')
 expect(window.electronAPI.agentCustomModelsSave).toHaveBeenCalledWith(expect.objectContaining({name:'Speech box',typedSpeechModels:[]}))
})
test('T-I-024 on Edit, saved names stay while the saved address and key are kept, and go when a new key is typed',async()=>{
 items=[{...SPEECH_BOX,speechModels:[],typedSpeechModels:['speech-model-small']}]
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:[],speechModels:[],typed:false})
 checkAnswer({result:'ready'})
 await render();await click('Edit');await click('Refresh list')
 expect(listedNames()).toStrictEqual(['speech-model-small'])
 fill(2,'new-key');await click('Refresh list')
 expect(listedNames()).toStrictEqual([])
 await click('Save')
 expect(window.electronAPI.agentCustomModelsSave).toHaveBeenCalledWith(expect.objectContaining({id:SPEECH_BOX.id,apiKey:'new-key',typedSpeechModels:[]}))
})
test('T-I-024 a check still running when the address changes adds nothing',async()=>{
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:[],speechModels:[],typed:false})
 let answer:(value:unknown)=>void=()=>{}
 Object.assign(window.electronAPI,{voiceSpeechModelsRefresh:vi.fn(async()=>{}),voiceSpeechModelCheck:vi.fn(()=>new Promise(resolve=>{answer=resolve}))})
 await render();await click('Add');fill(0,'Speech box');fill(1,'http://127.0.0.1:8000/v1');await click('Refresh list')
 fill(typedField()!,'speech-model-small');await click('Check')
 expect(checkStatus()).toBe('Checking…')
 fill(1,'http://127.0.0.1:8009/v1');await click('Refresh list')
 await act(async()=>answer({result:'ready'}))
 expect(listedNames()).toStrictEqual([])
 expect(checkStatus()).toBeFalsy()
 await click('Save')
 expect(window.electronAPI.agentCustomModelsSave).toHaveBeenCalledWith(expect.objectContaining({typedSpeechModels:[]}))
})
test('T-I-019 a server that lists its models gets no typed field',async()=>{
 vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue(typedList)
 await render();await click('Add');fill(1,'http://127.0.0.1:8000/v1');await click('Refresh list')
 expect(typedField()).toBeNull()
})

// GAP-004: opening the form reads the endpoint's models fresh in the main process, once.
test('T-I-023 editing an endpoint asks the main process to refresh its speech models once; adding one does not',async()=>{
 items=[SPEECH_BOX]
 Object.assign(window.electronAPI,{voiceSpeechModelsRefresh:vi.fn(async()=>{})})
 await render();await click('Add another endpoint');await click('Cancel')
 expect(window.electronAPI.voiceSpeechModelsRefresh).not.toHaveBeenCalled()
 await click('Edit');await click('Refresh list')
 expect(window.electronAPI.voiceSpeechModelsRefresh).toHaveBeenCalledTimes(1)
 expect(window.electronAPI.voiceSpeechModelsRefresh).toHaveBeenCalledWith(SPEECH_BOX.id)
 // DGAP-006: Edit shows the intro too.
 expect(host.textContent).toContain('Speech models are chosen in Voice settings.')
})

// GAP-012: in a joined workspace the endpoints are the server's; Voice uses this computer's own.
test('T-I-022 in a joined workspace the form shows no speech models or typed field, saves none, refreshes nothing, and the row counts chat models only',async()=>{
 const {useAppStore}=await import('../../stores/appStore')
 useAppStore.setState({selectedWorkspaceId:'joined-ws'})
 items=[{...SPEECH_BOX,models:['chat-model-a']}]
 Object.assign(window.electronAPI,{serveJoinedServer:vi.fn(async(id:string)=>id==='joined-ws'?{server:'matt@home-mac'}:null),voiceSpeechModelsRefresh:vi.fn(async()=>{})})
 try{
  await render();await act(async()=>{})
  expect(host.querySelector(`[data-endpoint-id="${SPEECH_BOX.id}"] .connection-status`)?.textContent).toBe('Speech box · http://127.0.0.1:8000/v1 · 1 model')
  vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue(typedList)
  await click('Edit');await click('Refresh list')
  expect(host.querySelector('[data-endpoint-speech-models]')).toBeNull()
  vi.mocked(window.electronAPI.agentCustomModelsListRemote).mockResolvedValue({result:'ok',models:[],speechModels:[],typed:false})
  await click('Refresh list')
  expect(host.querySelector('[data-endpoint-speech-models]')).toBeNull()
  await click('Save')
  const saved=vi.mocked(window.electronAPI.agentCustomModelsSave).mock.calls[0][0]
  expect(saved).not.toHaveProperty('speechModels');expect(saved).not.toHaveProperty('typedSpeechModels')
  expect(window.electronAPI.voiceSpeechModelsRefresh).not.toHaveBeenCalled()
 }finally{useAppStore.setState({selectedWorkspaceId:''})}
})
