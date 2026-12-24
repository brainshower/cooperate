// Test Plan: optimization-capture §4.7.1
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

test('T-U-24.2.23 the main bundle supplies the exact reader and launcher bytes to the writer', async () => {
  const { journalToolsAsset } = await import('./journalToolsAsset')
  const files = [
    ['harness-journal.mjs', journalToolsAsset.script],
    ['harness-journal-launcher.sh', journalToolsAsset.sh],
    ['harness-journal-launcher.cmd', journalToolsAsset.cmd]
  ] as const
  for (const [file, text] of files) {
    const source = await readFile(new URL('../../../scripts/' + file, import.meta.url))
    expect(Buffer.from(text).equals(source), file).toBe(true)
  }
  const schemaVersion = /\bSCHEMA_VERSION\s*=\s*(\d+)/.exec(journalToolsAsset.script)?.[1]
  expect(journalToolsAsset.schemaVersion).toBe(Number(schemaVersion))
  expect(journalToolsAsset.executable).toBe(process.execPath)
})

// The import structure (REQ-051 AC2, REQ-063 AC7): outside tests, only journalToolsAsset.ts (the
// main bundle) and the CLI's `dev journal` command import scripts/harness-*. Other build helpers
// under scripts/ may be imported.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]([^'"]+)['"]/g
const ALLOWED = new Set(['src/main/journal/journalToolsAsset.ts', 'src/cli/devJournal.ts'])

function harnessImporters(files: Array<{ file: string; text: string }>, root: string): string[] {
  const found: string[] = []
  for (const { file, text } of files) {
    if (/\.test\.(ts|tsx|mts|mjs)$/.test(file)) continue
    for (const [, spec] of text.matchAll(SPECIFIER)) {
      const target = spec.startsWith('.') ? path.relative(root, path.resolve(root, path.dirname(file), spec)).split(path.sep).join('/') : spec
      if (/^scripts\/harness-/.test(target) && !ALLOWED.has(file)) found.push(`${file} → ${spec}`)
    }
  }
  return found
}

async function sourceFiles(root: string) {
  const out: Array<{ file: string; text: string }> = []
  for (const entry of await readdir(path.join(root, 'src'), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(ts|tsx|mts|mjs|js|cjs)$/.test(entry.name)) continue
    const full = path.join(entry.parentPath, entry.name)
    out.push({ file: path.relative(root, full).split(path.sep).join('/'), text: await readFile(full, 'utf8') })
  }
  return out
}

test('T-U-24.2.23 outside tests, only journalToolsAsset.ts and the dev journal command import scripts/harness-*', async () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const files = await sourceFiles(root)
  expect(files.length).toBeGreaterThan(500)
  expect(harnessImporters(files, root)).toStrictEqual([])
  // Both allowed importers are found by the same scan, so a scan that sees nothing can't pass.
  const seen = files.filter(({ file, text }) => ALLOWED.has(file) && /scripts\/harness-journal/.test(text)).map(({ file }) => file).sort()
  expect(seen).toStrictEqual([...ALLOWED].sort())
})

test('T-U-24.2.23 prove-fail: a stand-in module importing the reader or the extractor is reported; tests and other build helpers are not', () => {
  const root = '/made-up/app'
  expect(harnessImporters([
    { file: 'src/main/journal/standIn.ts', text: "import { main } from '../../../scripts/harness-journal.mjs'" },
    { file: 'src/renderer/standIn.tsx', text: "const tool = await import('../../scripts/harness-episodes.mjs')" },
    { file: 'src/main/standIn.cjs', text: "const x = require('../../scripts/harness-journal-launcher.sh')" },
    { file: 'src/main/journal/standIn.test.ts', text: "import { main } from '../../../scripts/harness-journal.mjs'" },
    { file: 'src/renderer/lib/perf/perfClient.ts', text: "import { median } from '../../../../scripts/perf/perfStats.mjs'" },
    { file: 'src/cli/devJournal.ts', text: "const tool = await import('../../scripts/harness-journal.mjs')" }
  ], root)).toStrictEqual([
    "src/main/journal/standIn.ts → ../../../scripts/harness-journal.mjs",
    "src/renderer/standIn.tsx → ../../scripts/harness-episodes.mjs",
    "src/main/standIn.cjs → ../../scripts/harness-journal-launcher.sh"
  ])
})
