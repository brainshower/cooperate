import { expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { startVoiceFake } from '../../../e2e/fixtures/voiceFakes'
import { SpeechSessions } from './speechSession'
// An open counts as a write unless its flags are read-only ('r', O_RDONLY or omitted).
const writable = (calls: unknown[][]) => calls.filter(([, flags]) => typeof flags === 'string' ? flags !== 'r' : typeof flags === 'number' && (flags & 3) !== 0)
it.each(['deepgram', 'groq'] as const)('T-I-001 T-U-019 %s round-trip over real local sockets never writes audio to storage', async (service) => {
  const fake = await startVoiceFake({ transcript: 'a complete round trip' })
  const writes = [vi.spyOn(fs, 'writeFile'), vi.spyOn(fs, 'appendFile'), vi.spyOn(fsSync, 'writeFile'), vi.spyOn(fsSync, 'appendFile'),
    vi.spyOn(fsSync, 'writeFileSync'), vi.spyOn(fsSync, 'appendFileSync'), vi.spyOn(fsSync, 'createWriteStream')]
  const opens = [vi.spyOn(fs, 'open'), vi.spyOn(fsSync, 'open'), vi.spyOn(fsSync, 'openSync')]
  // Named imports of the fs builtins are live bindings only after a sync.
  syncBuiltinESMExports()
  const sessions = new SpeechSessions({ key: async () => 'test-key', endpoint: fake.endpoint })
  try {
    expect(await sessions.start(1, { sessionId: 'round-trip', chain: [{ service }], mode: 'test' })).toBeNull()
    sessions.push(1, 'round-trip', new Uint8Array([1, 2, 3]))
    expect(await sessions.finalize(1, 'round-trip')).toMatchObject({ transcript: 'a complete round trip', service })
    sessions.release(1, 'round-trip')
    for (const write of writes) expect(write, write.getMockName()).not.toHaveBeenCalled()
    for (const open of opens) expect(writable(open.mock.calls), open.getMockName()).toStrictEqual([])
  } finally {
    sessions.dispose(); await fake.close()
    for (const spy of [...writes, ...opens]) spy.mockRestore()
    syncBuiltinESMExports()
  }
})
