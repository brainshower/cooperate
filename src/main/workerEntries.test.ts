// Worker scripts — what each one loads
// NO-TRACE: A build rule for every worker entry, with no plan case.

// The scripts the app runs in worker threads. A worker of the packaged app can't load Electron
// (a source checkout can: node_modules has a package by that name), so nothing a worker loads
// may ask for it, or for the log, which does.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { expect, test } from 'vitest'

/** Every worker script of the build, by its entry in electron.vite.config.ts. */
const WORKERS = ['src/main/extensions/extensionArchiveWorker.ts', 'src/main/pptx/pptxWorker.ts', 'src/main/sources/sourceParseWorker.ts', 'src/main/sources/sourceWriteWorker.ts', 'src/main/journal/journalSourceMapWorker.ts']

function packagesLoadedBy(entry: string): string[] {
  const { metafile } = buildSync({ entryPoints: [resolve(entry)], bundle: true, write: false, metafile: true, packages: 'external', platform: 'node', format: 'cjs', logLevel: 'error' })
  return [...new Set(Object.values(metafile.outputs).flatMap(output => output.imports.map(imported => imported.path)))]
}

test.each(WORKERS)('%s loads neither Electron nor the log', entry => {
  expect(packagesLoadedBy(entry).filter(name => /^electron(-log)?(\/|$)/.test(name))).toStrictEqual([])
})

test('every worker script of the build is checked', () => {
  const entries = [...readFileSync(resolve('electron.vite.config.ts'), 'utf8').matchAll(/'(src\/main\/[^']*Worker\.ts)'/g)].map(match => match[1])
  expect(entries.sort()).toStrictEqual([...WORKERS].sort())
})
