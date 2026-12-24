import path from 'node:path'
import { lstat } from 'node:fs/promises'
import readme from './journalAssets/README.md?raw'
import toolInstructions from './journalAssets/toolInstructions.md?raw'
import { CONTENT_TREES, JOURNAL_DIRECTORIES, checkJournalDirectories, ensureChildDirectory, listDirectory, missingFile, readOptional, writeAtomically } from './journalFiles'
import { buildKindsMd, buildSchema, SCHEMA_VERSION } from './kinds'

async function readJournalReadme(root: string): Promise<string | undefined> {
  const readmePath = path.join(root, 'README.md')
  const entry = await lstat(readmePath).catch(error => {
    if (!missingFile(error)) throw error
    return undefined
  })
  if (entry && !entry.isFile()) throw new Error('journal-path-conflict')
  const oldReadme = await readOptional(readmePath)
  if (oldReadme !== undefined && !oldReadme.startsWith('# Harness Journal\n') && !/^Schema version \d+\s*$/i.test(oldReadme)) {
    throw new Error('journal-path-conflict')
  }
  return oldReadme
}

export async function checkJournalFolder(root: string): Promise<string | undefined> {
  const oldReadme = await readJournalReadme(root)
  await checkJournalDirectories(root)
  if (oldReadme === undefined) {
    for (const name of JOURNAL_DIRECTORIES) {
      if ((await listDirectory(path.join(root, name))).length) throw new Error('journal-path-conflict')
    }
  }
  return oldReadme
}

export async function prepareJournalFolder(root: string, hasTool = false): Promise<boolean> {
  const readmePath = path.join(root, 'README.md')
  const oldReadme = await checkJournalFolder(root)
  const readmeVersion = Number(oldReadme?.match(/Schema version (\d+)/i)?.[1])
  const [schemaDir, index] = await Promise.all([
    ensureChildDirectory(root, 'schema'),
    ensureChildDirectory(root, 'index'),
    ensureChildDirectory(root, 'tools'),
    ...CONTENT_TREES.map(name => ensureChildDirectory(root, name))
  ])
  await ensureChildDirectory(index, 'live')

  const schemaPath = path.join(schemaDir, 'events.schema.json')
  const oldSchema = await readOptional(schemaPath)
  let schemaVersion = 0
  try { schemaVersion = Number(JSON.parse(oldSchema ?? '{}')['x-cooperate']?.schemaVersion) }
  catch { /* Replace damaged documentation. */ }
  if (schemaVersion > SCHEMA_VERSION || readmeVersion > SCHEMA_VERSION) return false

  const nextReadme = readme.replace('{version}', String(SCHEMA_VERSION)) + (hasTool ? toolInstructions : '')
  const nextSchema = JSON.stringify(buildSchema(), null, 2) + '\n'
  const kindsPath = path.join(schemaDir, 'kinds.md')
  const kinds = buildKindsMd()
  await Promise.all([
    oldReadme !== nextReadme && writeAtomically(readmePath, nextReadme),
    oldSchema !== nextSchema && writeAtomically(schemaPath, nextSchema),
    (await readOptional(kindsPath)) !== kinds && writeAtomically(kindsPath, kinds)
  ])
  return true
}
