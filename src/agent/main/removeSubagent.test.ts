import { expect, vi, test } from 'vitest'
import { removeSubagentExtension } from './removeSubagent'
test('removes both managed legacy copies before Pi can load them', async () => {
  const files = new Set(['/repo/.cooperate/agent/extensions/cate-subagent', '/repo/.cooperate/agent/extensions/subagent'])
  const runtime = { id: 'local', file: { stat: async (p: string) => { if (!files.has(p)) throw new Error('missing'); return {} }, remove: vi.fn(async (p: string) => { files.delete(p) }) } }
  await removeSubagentExtension(runtime as never, '/repo')
  expect(files.size).toBe(0)
  await removeSubagentExtension(runtime as never, '/repo')
  expect(runtime.file.remove).toHaveBeenCalledTimes(2)
})
