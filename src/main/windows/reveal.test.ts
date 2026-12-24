import { afterEach, expect, it, vi } from 'vitest'
vi.mock('electron',()=>({BrowserWindow:class {},screen:{getPrimaryDisplay:()=>({workArea:{x:0,y:0}})}}))
afterEach(()=>{vi.unstubAllEnvs();vi.resetModules()})
it.each([false,true])('T-U-105 measurement visibility=%s preserves functional hiding',async visible=>{
  vi.stubEnv('CATE_E2E','1');vi.stubEnv('CATE_PERF_VISIBLE',visible?'1':'0');vi.resetModules()
  const {revealWindow}=await import('./reveal')
  const win={show:vi.fn(),focus:vi.fn(),setContentSize:vi.fn(),setPosition:vi.fn()}
  revealWindow(win as any)
  expect(win.show).toHaveBeenCalledTimes(visible?1:0)
  if(visible)expect(win.setContentSize).toHaveBeenCalledWith(1440,900)
})
