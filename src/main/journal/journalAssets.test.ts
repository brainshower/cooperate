// Test Plan: optimization-capture §4.1.4
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { prepareJournalFolder } from './journalAssets'
import { SCHEMA_VERSION, buildKindsMd, buildSchema } from './kinds'

test('T-U-24.1.06 installs the journal layout and upgrades assets without touching run files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-assets-'))
  try {
    await prepareJournalFolder(root)
    expect((await readdir(root)).sort()).toStrictEqual(['README.md', 'archive', 'details', 'evidence', 'flags', 'index', 'runs', 'schema', 'tools'])
    const readme = path.join(root, 'README.md')
    const schema = path.join(root, 'schema', 'events.schema.json')
    const run = path.join(root, 'runs', 'fixture.jsonl')
    const text = await readFile(readme, 'utf8')
    expect(text).toContain(`Schema version ${SCHEMA_VERSION}`)
    expect(text).toMatch(/local/i)
    expect(text).toMatch(/never.*tests/i)
    expect(JSON.parse(await readFile(schema, 'utf8'))).toStrictEqual(buildSchema())
    await expect(readFile(path.join(root, 'schema', 'kinds.md'), 'utf8')).resolves.toBe(buildKindsMd())
    await writeFile(run, 'synthetic event\n')
    await writeFile(readme, 'Schema version 0\n')
    await writeFile(schema, '{}')
    await prepareJournalFolder(root)
    await expect(readFile(readme, 'utf8')).resolves.toBe(text)
    expect(JSON.parse(await readFile(schema, 'utf8'))).toStrictEqual(buildSchema())
    const newer = `Schema version ${SCHEMA_VERSION + 1}\n`
    await writeFile(readme, newer)
    await prepareJournalFolder(root)
    await expect(readFile(readme, 'utf8')).resolves.toBe(newer)
    await expect(readFile(run, 'utf8')).resolves.toBe('synthetic event\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.06 preserves a project README when the project folder is selected', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-assets-project-'))
  const readme = path.join(root, 'README.md')
  const original = '# Synthetic project\n'
  try {
    await writeFile(readme, original)
    await expect(prepareJournalFolder(root)).rejects.toThrow('journal-path-conflict')
    await expect(readFile(readme, 'utf8')).resolves.toBe(original)
    await expect(readdir(root)).resolves.toStrictEqual(['README.md'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})


test('T-U-24.1.06 refuses an unowned reserved directory before initializing a journal', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-assets-collision-'))
  try {
    const archive = path.join(root, 'archive')
    await mkdir(archive)
    const file = path.join(archive, 'synthetic-project.txt')
    await writeFile(file, 'project data')
    await expect(prepareJournalFolder(root)).rejects.toThrow('journal-path-conflict')
    await expect(readdir(root)).resolves.toStrictEqual(['archive'])
    await expect(readFile(file, 'utf8')).resolves.toBe('project data')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.06 the README carries the tool section when the tool is installed, and a newer schema leaves the assets alone', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-assets-tool-'))
  try {
    await expect(prepareJournalFolder(root, true)).resolves.toBe(true)
    const text = await readFile(path.join(root, 'README.md'), 'utf8')
    for (const part of ['tools/journal summary', 'tools/journal findings', 'open:', 'Node 18', "CoOperate's own executable", 'tools\\journal.cmd', 'node tools/journal.mjs']) {
      expect(text).toContain(part)
    }
    await prepareJournalFolder(path.join(root))
    await expect(readFile(path.join(root, 'README.md'), 'utf8')).resolves.not.toContain('tools/journal summary')
    const schema = path.join(root, 'schema', 'events.schema.json')
    const newer = JSON.stringify({ 'x-cooperate': { schemaVersion: SCHEMA_VERSION + 1 } })
    await writeFile(schema, newer)
    const readme = await readFile(path.join(root, 'README.md'), 'utf8')
    await expect(prepareJournalFolder(root, true)).resolves.toBe(false)
    await expect(readFile(schema, 'utf8')).resolves.toBe(newer)
    await expect(readFile(path.join(root, 'README.md'), 'utf8')).resolves.toBe(readme)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.06 the journal assets are English files and no journal module imports the translation layer', async () => {
  const folder = path.dirname(new URL(import.meta.url).pathname)
  const offenders: string[] = []
  for (const name of await readdir(folder)) {
    if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue
    const source = await readFile(path.join(folder, name), 'utf8')
    for (const match of source.matchAll(/from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const specifier = match[1] ?? match[2]
      if (/(?:^|\/)i18n(?:\/index)?$|i18next|react-i18next/.test(specifier)) offenders.push(`${name} imports ${specifier}`)
    }
  }
  expect(offenders).toStrictEqual([])
  expect((await readdir(path.join(folder, 'journalAssets'))).sort()).toStrictEqual(['README.md', 'examples.json', 'kindMeanings.json', 'schemaText.json', 'toolInstructions.md'])
})
