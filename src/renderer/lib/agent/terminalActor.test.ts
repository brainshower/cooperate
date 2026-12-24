import { afterEach, expect, vi, test } from 'vitest'
import { loadTerminalActorForPanel, terminalActorForPanel } from './terminalActor'
afterEach(() => vi.unstubAllGlobals())
test('phase17 restores an exited terminal agent binding from main after renderer reload', async () => {
  const panelAttribution = vi.fn(async () => ({ ok: true, actors: [], history: [], terminalActorId: 'exited-agent' }))
  vi.stubGlobal('window', { electronAPI: { panelAttribution } })
  expect(terminalActorForPanel('reload-workspace', 'terminal')).toBeUndefined()
  await expect(loadTerminalActorForPanel('reload-workspace', 'terminal')).resolves.toBe('exited-agent')
  expect(terminalActorForPanel('reload-workspace', 'terminal')).toBe('exited-agent')
  expect(panelAttribution).toHaveBeenCalledWith('reload-workspace', 'terminal')
})
