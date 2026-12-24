// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { installE2EAnimationStyle } from './e2eAnimations'
afterEach(()=>{document.head.innerHTML='';vi.unstubAllGlobals()})
it.each([false,true])('T-U-106 visible=%s retains production animations',visible=>{
  vi.stubGlobal('electronAPI',{isPerfVisible:visible})
  installE2EAnimationStyle(visible)
  expect(document.querySelector('[data-cate-e2e-no-animations]')!==null).toBe(!visible)
})
