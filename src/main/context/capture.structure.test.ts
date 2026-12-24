// T-U-021 (INV-01) and T-U-042 (INV-08) — read the capture modules' source:
// nothing retains a payload (no fs, logger or telemetry imports, no writes)
// and nothing registers an OS-global shortcut.
// Test Plan: context-service §4.1.9, context-service §4.1.23
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

function sourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    return entry.isDirectory() ? sourceFiles(file) : [file]
  }).filter((file) => /\.(?:ts|tsx)$/.test(file) && !/\.test\.tsx?$/.test(file))
}

const CAPTURE_MODULES = [
  path.join(ROOT, 'src/shared/contextCapture.ts'),
  ...sourceFiles(path.join(ROOT, 'src/renderer/context')),
  ...sourceFiles(path.join(ROOT, 'src/main/context')),
]

const RETENTION_IMPORTS = [
  /from\s+['"](?:node:)?fs(?:\/promises)?['"]/,
  /from\s+['"][^'"]*\/logger['"]/,
  /from\s+['"]electron-log/,
  /from\s+['"][^'"]*\/analytics['"]/,
  /from\s+['"][^'"]*sentry[^'"]*['"]/,
  /from\s+['"][^'"]*jsonStateFile['"]/,
  /from\s+['"][^'"]*jsonFileStore['"]/,
  /from\s+['"][^'"]*settingsFile['"]/,
]

describe('capture modules', () => {
  it('lists the feature\'s modules', () => {
    expect(CAPTURE_MODULES.length).toBeGreaterThan(10)
  })

  for (const file of CAPTURE_MODULES) {
    const relative = path.relative(ROOT, file)
    const source = fs.readFileSync(file, 'utf8').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')

    it(`T-U-021 ${relative} imports no fs, logger or telemetry module and writes nothing`, () => {
      for (const pattern of RETENTION_IMPORTS) expect(source, `${relative} matches ${pattern}`).not.toMatch(pattern)
      expect(source).not.toMatch(/\bwriteFile(?:Sync)?\s*\(/)
      expect(source).not.toMatch(/\blocalStorage\b/)
      expect(source).not.toMatch(/\bsessionStorage\b/)
      expect(source).not.toMatch(/\bconsole\.(?:log|info|debug|warn)\s*\(/)
      expect(source).not.toMatch(/\btrackFeatureUsed\b/)
    })

    it(`T-U-042 ${relative} never imports or calls globalShortcut`, () => {
      expect(source).not.toMatch(/\bglobalShortcut\b/)
    })
  }

  it('T-U-042 no module in the feature\'s main, renderer or preload surface uses globalShortcut', () => {
    const extra = [
      path.join(ROOT, 'src/main/menu.ts'),
      path.join(ROOT, 'src/main/webSecurity.ts'),
      path.join(ROOT, 'src/preload/index.ts'),
      path.join(ROOT, 'src/renderer/hooks/useShortcuts.ts'),
      path.join(ROOT, 'src/shared/shortcutPlatform.ts'),
    ].filter((file) => fs.existsSync(file))
    for (const file of extra) {
      expect(fs.readFileSync(file, 'utf8'), path.relative(ROOT, file)).not.toMatch(/\bglobalShortcut\b/)
    }
  })
})
