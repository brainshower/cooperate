import { beforeEach, expect, vi, test } from 'vitest'
const command=vi.hoisted(()=>vi.fn())
vi.mock('node:child_process',async()=>({execFile:Object.assign(vi.fn(),{[(await import('node:util')).promisify.custom]:command})}))
beforeEach(()=>{vi.resetModules();command.mockReset()})
test('phase17 a failed OS font enumeration returns unknown and permits a later retry',async()=>{
 command.mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue({stdout:process.platform==='darwin'?JSON.stringify({SPFontsDataType:[{typefaces:[{family:'Menlo',enabled:'yes'}]}]}):'Menlo\nMenlo\n'})
 const {installedFonts}=await import('./installedFonts')
 await expect(installedFonts()).resolves.toBeNull()
 await expect(installedFonts()).resolves.toStrictEqual(['Menlo'])
 await expect(installedFonts()).resolves.toStrictEqual(['Menlo'])
 expect(command).toHaveBeenCalledTimes(2)
})
test('phase17 successful empty enumeration stays distinct from failure and shares the in-flight cache',async()=>{
 command.mockResolvedValue({stdout:process.platform==='darwin'?'{}':''})
 const {installedFonts}=await import('./installedFonts')
 const a=installedFonts(),b=installedFonts()
 expect(a).toBe(b);await expect(a).resolves.toStrictEqual([]);expect(command).toHaveBeenCalledOnce()
})
