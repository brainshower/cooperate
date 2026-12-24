import fs from 'fs/promises'
import path from 'path'
import { writeTextAtomic } from '../writeJsonAtomic'
import { KeyedLock } from '../keyedLock'
import { requireBoardPath } from './paths'
import { badArgs } from './errors'

import type { ReadMarks } from '../../shared/readMarks'
export { firstUnreadIndex } from '../../shared/readMarks'
export type { ReadMarks } from '../../shared/readMarks'
const lock = new KeyedLock()
function markPath(folder: string, actor: string): string {
  if (!/^[a-zA-Z0-9:_-]+$/.test(actor)) badArgs('Invalid read-mark actor')
  return path.join(folder, '.seen', `${actor}.json`)
}
export async function readMarks(folder: string, actor: string): Promise<ReadMarks> {
  const file = markPath(folder, actor)
  await requireBoardPath(folder, file)
  try {
    const value = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([id, index]) => /^(crd|nod)_[0-9a-f]{6}$/.test(id) && Number.isSafeInteger(index) && (index as number) >= 0)) as ReadMarks
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return {}; throw error }
}
export async function markRead(folder: string, actor: string, id: string, index: number): Promise<void> {
  if (!/^(crd|nod)_[0-9a-f]{6}$/.test(id) || !Number.isSafeInteger(index) || index < 0) badArgs('Invalid read mark')
  const file = markPath(folder, actor)
  await lock.run(file, async () => {
    const marks = await readMarks(folder, actor)
    marks[id] = index
    await requireBoardPath(folder, file)
    await writeTextAtomic(file, JSON.stringify(marks))
  })
}

/** Keep every reader's last-read position aligned when an earlier comment disappears. */
export async function shiftReadMarksAfterRemoval(folder: string, id: string, index: number): Promise<void> {
  const directory = path.join(folder, '.seen')
  await requireBoardPath(folder, directory)
  let files: string[]
  try { files = await fs.readdir(directory) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
  for (const filename of files) {
    if (!/^[a-zA-Z0-9:_-]+\.json$/.test(filename)) continue
    const actor = filename.slice(0, -5)
    const file = markPath(folder, actor)
    await lock.run(file, async () => {
      const marks = await readMarks(folder, actor)
      const mark = marks[id]
      if (mark === undefined || mark < index) return
      if (mark === 0) delete marks[id]
      else marks[id] = mark - 1
      await requireBoardPath(folder, file)
      await writeTextAtomic(file, JSON.stringify(marks))
    })
  }
}
