import { constants, promises as fs } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { PROJECT_DIR } from '../shared/brandFolders'
import type { ReadRecord, ProvenanceRequest } from '../shared/provenance'
import { englishT } from '../shared/i18n'

/** One host-side write per record. A leading newline seals any incomplete
 * previous write without seeking or racing another process for the tail. */
export async function provenance(
  root: string,
  request: ProvenanceRequest,
  validate: (file: string) => Promise<string>,
): Promise<ReadRecord[]> {
  const dir = path.join(await validate(root), PROJECT_DIR)
  const file = path.join(dir, 'provenance.jsonl')
  if ((await validate(dir)) !== dir || (await validate(file)) !== file) {
    throw new Error(englishT('sources:runtimeSearch.unsafeManagementFolder'))
  }
  if ('append' in request) {
    await fs.mkdir(dir, { recursive: true })
    const handle = await fs.open(
      file,
      constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600,
    )
    try {
      const line = Buffer.from('\n' + JSON.stringify(request.append) + '\n')
      const { bytesWritten } = await handle.write(line)
      if (bytesWritten !== line.length) throw new Error('EIO')
    } finally {
      await handle.close()
    }
    return []
  }
  const { chat, from, to, source } = request.list
  const records: ReadRecord[] = []
  let handle
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  try {
    for await (const line of handle.readLines({ autoClose: false })) {
      if (!line) continue
      let record: ReadRecord
      try {
        record = JSON.parse(line)
      } catch {
        continue
      }
      if (record?.v !== 1 || record.type !== 'used' || !record.chat || !record.source || typeof record.at !== 'string')
        continue
      if ((chat && record.chat.id !== chat) || (from && record.at < from) || (to && record.at > to)) continue
      if (
        source &&
        !Object.entries(source).every(([key, value]) => isDeepStrictEqual(Reflect.get(record.source, key), value))
      )
        continue
      records.push(record)
    }
  } finally {
    await handle.close()
  }
  return records.reverse().sort((a, b) => b.at.localeCompare(a.at))
}
