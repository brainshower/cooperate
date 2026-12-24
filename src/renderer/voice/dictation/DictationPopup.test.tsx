// Test Plan: voice-interface §4.2.6
import React,{act} from 'react'
import {createRoot} from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import {DictationPopup,appendDictationText} from './DictationPopup'
test('T-U-060 holds and copies appended text without taking focus, until explicitly closed',()=>{
  const host=document.createElement('div');document.body.append(host)
  const input=document.createElement('input');document.body.append(input);input.focus()
  const root=createRoot(host),copy=vi.fn(),close=vi.fn()
  const text=appendDictationText(appendDictationText('','first'),'second')
  expect(text).toBe('first\n\nsecond')
  act(()=>root.render(<DictationPopup text={text} onCopy={copy} onClose={close}/>))
  expect(host.textContent).toContain('Dictation');expect(host.textContent).toContain(text)
  expect(document.activeElement).toBe(input)
  act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Copy text')!.click())
  expect(copy).toHaveBeenCalledExactlyOnceWith(text);expect(close).not.toHaveBeenCalled()
  act(()=>host.querySelector<HTMLButtonElement>('[aria-label="Close dictation"]')!.click());expect(close).toHaveBeenCalledOnce()
  act(()=>root.unmount());host.remove();input.remove()
})
test.each([{setup:false,reason:'Deepgram rejected the API key',actions:['Retry','Voice settings']},
  {setup:true,reason:'Voice needs a speech service: a Deepgram or Groq key, or a model server with speech models',actions:['Set up in Connections']}])('T-U-060 T-U-062 held text stays visible and copyable beside a failure: $reason',({setup,reason,actions})=>{
  const host=document.createElement('div');document.body.append(host)
  const root=createRoot(host),copy=vi.fn(),retry=vi.fn(),settings=vi.fn()
  act(()=>root.render(<DictationPopup text="held words" error={{reason,setup}} onCopy={copy} onClose={()=>{}} onRetry={retry} onSettings={settings}/>))
  expect(host.querySelector('[data-dictation-text]')!.textContent).toBe('held words')
  expect(host.querySelector('.dictation-popup-failure')!.textContent).toBe(reason)
  const buttons=[...host.querySelectorAll('.dictation-popup-footer button')].map(b=>b.textContent)
  expect(buttons).toStrictEqual([...actions,'Copy text'])
  act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Copy text')!.click())
  expect(copy).toHaveBeenCalledExactlyOnceWith('held words')
  act(()=>root.render(<DictationPopup text="" error={{reason,setup}} onCopy={copy} onClose={()=>{}}/>))
  expect(host.querySelector('.dictation-popup-body')!.textContent).toBe(reason)
  expect(host.querySelector('.dictation-popup-failure')).toBeNull()
  expect([...host.querySelectorAll('button')].some(b=>b.textContent==='Copy text')).toBe(false)
  act(()=>root.unmount());host.remove()
})
