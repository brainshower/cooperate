import { englishT } from '../../shared/i18n'
import { applyBrandTokens } from '../../shared/brand'
import path from 'node:path'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { writeJsonAtomic } from '../../main/writeJsonAtomic'
import { AGENT_DIR } from '../../shared/brandFolders'

export function profileFolder(userData: string): string {
  return path.join(userData, AGENT_DIR, 'profile')
}

async function readIfPresent(file: string): Promise<Buffer | undefined> {
  try {
    return await fs.readFile(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

const hash = (content: Buffer): string => createHash('sha256').update(content).digest('hex')

/** Refresh only untouched defaults; edits, deletions and unseeded files belong to the user. */
export async function seedProfile(userData: string, sourceDir: string, warn: (message: string) => void = console.warn): Promise<void> {
  const folder = profileFolder(userData)
  const recordPath = path.join(folder, '.seed.json')
  const previous = await readIfPresent(recordPath)
  let record: Record<string, string> = {}
  if (previous) {
    try {
      const parsed = JSON.parse(previous.toString('utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.values(parsed).some(value => typeof value !== 'string')) {
        throw new Error(englishT('agent:agentProfileSeed.invalidRecord'))
      }
      record = parsed
    } catch {
      warn(`[profile] invalid seed record: ${recordPath}; treating it as empty`)
    }
  }
  const roles = await fs.readdir(path.join(sourceDir, 'agents'), { withFileTypes: true })
  const files = ['SYSTEM.md', ...roles
    .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .map(entry => `agents/${entry.name}`)]
  let wroteFile = false

  for (const relative of files) {
    const destination = path.join(folder, relative)
    const current = await readIfPresent(destination)
    const seededHash = record[relative]
    if (current === undefined) {
      if (seededHash !== undefined) continue
    } else if (seededHash === undefined || hash(current) !== seededHash) {
      continue
    }

    // Fill brand tokens before hashing, so a rename refreshes untouched
    // defaults and still leaves edited files alone.
    const bundled = Buffer.from(applyBrandTokens(await fs.readFile(path.join(sourceDir, relative), 'utf8')))
    await fs.mkdir(path.dirname(destination), { recursive: true })
    await fs.writeFile(destination, bundled)
    record[relative] = hash(bundled)
    wroteFile = true
  }

  if (wroteFile) await writeJsonAtomic(recordPath, record)
}
