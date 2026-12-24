// PPTX Presentations — libraries and packaging (REQ-001, REQ-002 AC2). Test Plan §4.1.1–§4.1.2.
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const CATE = join(__dirname, '../../..')
const read = (path: string) => readFileSync(join(CATE, path), 'utf8')
const require = createRequire(import.meta.url)

describe('PPTX libraries and packaging (REQ-001)', () => {
  it('T-U-001 pins pptx-ts and pptx-html to exact versions', () => {
    const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> }
    expect(pkg.devDependencies['pptx-ts']).toBe('file:vendor/pptx-ts-5.0.0-cooperate.tgz')
    const lock = JSON.parse(read('package-lock.json')).packages['node_modules/pptx-ts']
    expect(lock).toMatchObject({ version: '5.0.0', resolved: pkg.devDependencies['pptx-ts'], integrity: expect.stringMatching(/^sha512-/) })
    expect(pkg.devDependencies['pptx-html']).toBe('0.3.1')
  })

  it('T-U-004 the libraries are bundled, not shipped: they are build-time dependencies, so node_modules/pptx-ts (and its pptx-ts-upstream skill) stays out of the app', () => {
    const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string> }
    expect(pkg.dependencies['pptx-ts']).toBeUndefined()
    expect(pkg.dependencies['pptx-html']).toBeUndefined()
  })

  it('T-U-002 builds the deck worker as its own entry with both libraries bundled', () => {
    const config = read('electron.vite.config.ts')
    expect(config).toMatch(/pptxWorker: resolve\(__dirname, 'src\/main\/pptx\/pptxWorker\.ts'\)/)
    expect(config).toMatch(/externalizeDepsPlugin\(\{ exclude: \[[^\]]*'pptx-ts', 'pptx-html'\]/)
  })

  it('T-U-003 ships the library licenses and the notices of the adapted skills', () => {
    const tsLicense = read('resources/licenses/pptx-ts.txt')
    expect(tsLicense).toContain('Copyright (c) 2015-2022 Brent Ely')
    expect(tsLicense).toContain('Copyright (c) 2026 shbernal')
    expect(read('resources/licenses/pptx-html.txt')).toMatch(/MIT License[\s\S]*shbernal/)
    // The skill's design guide adapts two other skills (REQ-012 AC6): their notices ship too.
    expect(read('resources/licenses/anthropic-pptx-skill.txt')).toMatch(/slide-design\.md[\s\S]*Changes:[\s\S]*Apache License\s+Version 2\.0/)
    expect(read('resources/licenses/presentation-creator-skill.txt')).toMatch(/slide-design\.md[\s\S]*Changes:[\s\S]*MIT License[\s\S]*Copyright \(c\) 2026 Matthew Blode/)
    expect(read('electron-builder.cjs')).toContain("{ from: 'resources/licenses', to: 'licenses', filter: ['**/*'] }")
  })

  it('T-U-004 never ships or seeds pptx-ts-upstream', () => {
    expect(readdirSync(join(CATE, 'resources', 'skills'))).not.toContain('pptx-ts-upstream')
    expect(read('src/skills/main/seedWorkspaceCliSkill.ts')).not.toContain('pptx-ts-upstream')
    expect(read('electron-builder.cjs')).not.toMatch(/pptx-ts\/skills|pptx-ts-upstream/)
    const { files } = require(join(CATE, 'electron-builder.cjs')) as { files: Array<string | { from: string; to: string; filter: string[] }> }
    const included = files.filter(entry => typeof entry !== 'string' || !entry.startsWith('!'))
    const staged = process.env.CATE_PACKAGE_DIST
    expect(included).toStrictEqual([
      'package.json',
      ...(staged ? [{ from: staged, to: 'dist', filter: ['**/*'] }, 'dist/native/**/*'] : ['dist/**/*']),
    ])
  })

  it('T-U-008 the worker code has no file, process or network access of its own', () => {
    const files = ['src/main/pptx/pptxWorker.ts', ...readdirSync(join(CATE, 'src/main/pptx/worker')).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).map(f => `src/main/pptx/worker/${f}`)]
    for (const file of files) {
      const source = read(file)
      expect(source, file).not.toMatch(/from 'node:(fs|child_process|net|http|https)'/)
      expect(source, file).not.toMatch(/\bfetch\(/)
    }
  })

  it('T-U-008 the libraries\' own file and network access is shut off in the worker before any request runs', () => {
    // pptx-ts can write files, read picture paths and fetch URLs itself; the
    // worker entry locks those off once its imports have loaded (T-U-076, T-E-014).
    const entry = read('src/main/pptx/pptxWorker.ts')
    const lock = entry.indexOf('lockDownThisThread(')
    expect(lock).toBeGreaterThan(-1)
    expect(lock).toBeLessThan(entry.indexOf("port.on('message'"))
    expect(read('src/main/pptx/worker/lockdown.ts')).toMatch(/syncBuiltinESMExports/)
  })
})
