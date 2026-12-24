import { beforeEach, expect, vi, test } from 'vitest'
import os from 'node:os'
const h = vi.hoisted(() => ({ exec: vi.fn() }))
vi.mock('child_process', async () => {
  const { promisify } = await import('node:util')
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: h.exec }) }
})
import { createVcsCapability } from './vcs'
const vcs = createVcsCapability({ env: () => ({}), scopeId: 'monitor-test' })
const access = { scopeId: 'monitor-test' }
const absent = () => Object.assign(new Error('git failed'), { code: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' })
beforeEach(() => { h.exec.mockReset() })
test('only probes membership for a non-repository', async () => {
  h.exec.mockRejectedValue(absent())
  await expect(vcs.monitorStatus(os.tmpdir(), access)).resolves.toStrictEqual({ branch: null, dirty: false, branches: [] })
  expect(h.exec).toHaveBeenCalledExactlyOnceWith('git', ['-C', os.tmpdir(), 'rev-parse', '--is-inside-work-tree'], expect.objectContaining({ env: { LC_ALL: 'C' } }))
})
test('handles repository removal after the probe', async () => {
  h.exec.mockResolvedValueOnce({ stdout: 'true\n' }).mockRejectedValue(absent())
  await expect(vcs.monitorStatus(os.tmpdir(), access)).resolves.toStrictEqual({ branch: null, dirty: false, branches: [] })
  expect(h.exec).toHaveBeenCalledTimes(4)
})
test.each([
  { code: 128, stderr: 'fatal: cannot change directory: Permission denied' },
  { code: 'EACCES', stderr: '' },
  { code: 128, killed: true, stderr: 'fatal: not a git repository' },
  { code: null, killed: true, stderr: '' },
])('preserves operational failures: %j', async failure => {
  const error = Object.assign(new Error('operational failure'), failure)
  h.exec.mockRejectedValue(error)
  await expect(vcs.monitorStatus(os.tmpdir(), access)).rejects.toBe(error)
})
test('preserves the actionable missing-Git error', async () => {
  h.exec.mockRejectedValue(new Error('spawn git ENOENT'))
  await expect(vcs.monitorStatus(os.tmpdir(), access)).rejects.toThrow('git was not found on this host')
})
test('does not run working-tree commands in a bare repository', async () => {
  h.exec.mockResolvedValue({ stdout: 'false\n' })
  await expect(vcs.monitorStatus(os.tmpdir(), access)).resolves.toStrictEqual({ branch: null, dirty: false, branches: [] })
  expect(h.exec).toHaveBeenCalledOnce()
})
