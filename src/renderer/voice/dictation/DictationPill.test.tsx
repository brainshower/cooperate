import React,{act} from 'react'
import {createRoot} from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import {DictationPill} from './DictationPill'
test('T-U-056 the unfocusing pill shows live indicators and whole timer, never transcript',()=>{
  const host=document.createElement('div');document.body.append(host)
  const input=document.createElement('input');document.body.append(input);input.focus()
  const root=createRoot(host),cancel=vi.fn()
  act(()=>root.render(<DictationPill {...{level:0.1,seconds:61,onCancel:cancel,transcript:'PRIVATE INTERIM'}} />))
  expect(host.textContent).toContain('Dictating');expect(host.textContent).toContain('1:01')
  expect(host.querySelectorAll('[data-voice-level-bar]')).toHaveLength(15)
  expect(host.querySelector('[data-recording-dot]')).not.toBeNull()
  expect(host.textContent).not.toContain('PRIVATE INTERIM');expect(document.activeElement).toBe(input)
  act(()=>host.querySelector('button')!.click());expect(cancel).toHaveBeenCalledOnce()
  act(()=>root.render(<DictationPill empty level={0} seconds={0} onCancel={cancel}/>))
  expect(host.textContent).toBe("Didn't catch anything");expect(host.querySelector('[data-recording-dot]')).toBeNull()
  act(()=>root.unmount());host.remove();input.remove()
})
test('the pill belongs to dictation and has no voice-mode form',()=>{
  const host=document.createElement('div');document.body.append(host)
  const root=createRoot(host)
  act(()=>root.render(<DictationPill {...{mode:'new',level:0,seconds:3,onCancel:()=>{}}}/>))
  const pill=host.querySelector<HTMLElement>('[data-testid="dictation-pill"]')!
  expect(pill.dataset.voiceMode).toBeUndefined()
  expect(pill.querySelector('.dictation-label')!.textContent).toBe('Dictating')
  expect(host.textContent).not.toContain('Recording')
  act(()=>root.unmount());host.remove()
})
// Voice Models Test Plan T-I-015: with nowhere to type, the pill shows the latest words (Build Spec C-10).
test('T-I-015 with words the pill shows them on one line cut at the start, in place of the level',()=>{
  const host=document.createElement('div');document.body.append(host)
  const root=createRoot(host)
  act(()=>root.render(<DictationPill level={0.1} seconds={7} onCancel={()=>{}} words="the strongest models from the summary"/>))
  const pill=host.querySelector<HTMLElement>('[data-testid="dictation-pill"]')!
  const words=pill.querySelector<HTMLElement>('[data-dictation-words]')!
  expect(pill.classList.contains('has-words')).toBe(true)
  expect(words.textContent).toBe('the strongest models from the summary')
  expect(words.className).toBe('dictation-words')
  expect(words.querySelector('bdi')!.getAttribute('dir')).toBe('ltr')
  expect(pill.querySelector('[data-voice-level-bar]')).toBeNull()
  expect(pill.textContent).toContain('0:07')
  // Without words (a cursor to type at, or none yet): today's pill.
  act(()=>root.render(<DictationPill level={0.1} seconds={7} onCancel={()=>{}}/>))
  expect(host.querySelector('[data-dictation-words]')).toBeNull()
  expect(host.querySelectorAll('[data-voice-level-bar]')).toHaveLength(15)
  act(()=>root.unmount());host.remove()
})
