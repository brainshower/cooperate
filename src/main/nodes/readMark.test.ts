// Test Plan: map-panel §4.1.6
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterEach, expect, vi, test } from 'vitest'
import { firstUnreadIndex, markRead, readMarks, shiftReadMarksAfterRemoval } from './readMark'
const folders: string[] = []
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(folders.splice(0).map(folder => fs.rm(folder, { recursive: true, force: true }))) })
async function folder() { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'read-mark-')); folders.push(dir); return dir }
test('T-U-5B.1.27 absent marks mean all unread', async () => { await expect(readMarks(await folder(), 'human:one')).resolves.toStrictEqual({}); expect(firstUnreadIndex({}, 'nod_111111', 3)).toBe(0) })
test('T-U-5B.1.28 the next comment is unread', () => { expect(firstUnreadIndex({ nod_111111: 2 }, 'nod_111111', 4)).toBe(3) })
test('T-U-5B.1.29 writes the complete flat sidecar', async () => {
  const dir = await folder(); await markRead(dir, 'human:one', 'nod_111111', 2); await markRead(dir, 'human:one', 'nod_222222', 5)
  expect(JSON.parse(await fs.readFile(path.join(dir, '.seen/human:one.json'), 'utf8'))).toStrictEqual({ nod_111111: 2, nod_222222: 5 })
})
test('T-U-5B.1.30 T-U-5B.1.31 never writes history or changes node files', async () => {
  const dir = await folder(); const file = path.join(dir, 'sample.node.md'); await fs.writeFile(file, 'unchanged')
  await markRead(dir, 'human:one', 'nod_111111', 0)
  await expect(fs.readdir(dir)).resolves.toStrictEqual(['.seen', 'sample.node.md']); await expect(fs.readFile(file, 'utf8')).resolves.toBe('unchanged')
})
test('T-U-5B.1.32 stale, corrupt and out-of-range marks show more unread', async () => {
  const dir = await folder(); await markRead(dir, 'human:one', 'nod_111111', 0)
  expect(firstUnreadIndex(await readMarks(dir, 'human:one'), 'nod_111111', 4)).toBe(1)
  expect(firstUnreadIndex({ nod_111111: 9 }, 'nod_111111', 4)).toBe(0)
  await fs.writeFile(path.join(dir, '.seen/human:one.json'), 'broken'); await expect(readMarks(dir, 'human:one')).resolves.toStrictEqual({})
})
test('T-U-5B.1.34 one file read serves forty visible records without history', async () => {
  const dir = await folder(); await markRead(dir, 'human:one', 'nod_111111', 1)
  const spy = vi.spyOn(fs, 'readFile'); const marks = await readMarks(dir, 'human:one')
  for (let i = 0; i < 40; i++) firstUnreadIndex(marks, `nod_${i.toString(16).padStart(6, '0')}`, 3)
  expect(spy).toHaveBeenCalledTimes(1); expect(spy.mock.calls[0][0]).toBe(path.join(dir, '.seen/human:one.json'))
})

test('shifts every reader only when removal is at or before their last-read comment', async () => {
  const dir = await folder()
  await markRead(dir, 'human:one', 'nod_111111', 1)
  await markRead(dir, 'human:two', 'nod_111111', 2)
  await markRead(dir, 'human:three', 'nod_111111', 0)
  await shiftReadMarksAfterRemoval(dir, 'nod_111111', 1)
  await expect(readMarks(dir, 'human:one')).resolves.toStrictEqual({ nod_111111: 0 })
  await expect(readMarks(dir, 'human:two')).resolves.toStrictEqual({ nod_111111: 1 })
  await expect(readMarks(dir, 'human:three')).resolves.toStrictEqual({ nod_111111: 0 })
  expect(firstUnreadIndex(await readMarks(dir, 'human:two'), 'nod_111111', 2)).toBeNull()
})
