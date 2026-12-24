// Test Plans: video-support §4.5.5, pptx-presentations §4.2.8, cooperate-rename §4.1.8, external-tools §4.4.1
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
import { readdirSync } from 'node:fs'
import { sleepConfigurationSupported, sleepUnsupportedReason, SLEEP_SAFE_EXTENSIONS, SLEEP_UNAUDITED_EXTENSIONS } from './sleepConfiguration'
import { BRAND } from '../../shared/brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../../test/brandSwap'

test('keeps unknown extension state awake while allowing audited bundled extensions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sleep-config-'))
  const home = path.join(root, '.cooperate/agent')
  try {
    await mkdir(path.join(home, 'extensions/cooperate-plan-mode'), { recursive: true })
    await writeFile(path.join(home, 'settings.json'), JSON.stringify({ packages: [] }))
    await expect(sleepConfigurationSupported(root, home)).resolves.toBe(true)
    await writeFile(path.join(home, 'extensions/custom.ts'), '// in-memory state')
    await expect(sleepConfigurationSupported(root, home)).resolves.toBe(false)
    await rm(path.join(home, 'extensions/custom.ts'))
    await writeFile(path.join(home, 'settings.json'), JSON.stringify({ packages: ['npm:custom-state'] }))
    await expect(sleepConfigurationSupported(root, home)).resolves.toBe(false)
    await writeFile(path.join(home, 'settings.json'), '{}')
    await mkdir(path.join(root, '.pi/extensions'), { recursive: true })
    await writeFile(path.join(root, '.pi/extensions/custom.ts'), '// state')
    await expect(sleepConfigurationSupported(root, home)).resolves.toBe(false)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('makes every bundled extension an explicit sleep decision', () => {
  const bundled = readdirSync(path.join(__dirname, '..', 'extensions'), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
  const undecided = bundled.filter(name => !SLEEP_SAFE_EXTENSIONS.has(name) && !SLEEP_UNAUDITED_EXTENSIONS.has(name))
  expect(undecided, 'add each to SLEEP_SAFE_EXTENSIONS (audited) or SLEEP_UNAUDITED_EXTENSIONS').toStrictEqual([])
})

test('ignores stray dotfiles, honours extra allowed names, and says why a chat stays awake', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sleep-config-'))
  const home = path.join(root, '.cooperate/agent')
  try {
    await mkdir(path.join(home, 'extensions/cooperate-team'), { recursive: true })
    await writeFile(path.join(home, 'extensions/.DS_Store'), '')
    await expect(sleepUnsupportedReason(root, home)).resolves.toBeNull()
    await writeFile(path.join(home, 'extensions/scripted.ts'), '')
    await expect(sleepUnsupportedReason(root, home)).resolves.toContain('scripted.ts')
    await expect(sleepUnsupportedReason(root, home, ['scripted.ts'])).resolves.toBeNull()
    await rm(path.join(home, 'extensions/scripted.ts'))
    await writeFile(path.join(home, 'settings.json'), JSON.stringify({ packages: ['npm:pi-mcp-adapter@0.0.1'] }))
    await expect(sleepUnsupportedReason(root, home)).resolves.toContain('pi-mcp-adapter@0.0.1')
  } finally { await rm(root, { recursive: true, force: true }) }
})

// Video Support Test Plan §4.5.5 (REQ-021 AC3).
test('T-U-047 (Video Support) cooperate-media is sleep-safe and installed with the other bundled extensions', async () => {
  const { readFileSync } = await import('node:fs')
  expect(SLEEP_SAFE_EXTENSIONS.has('cooperate-media')).toBe(true)
  const manager = readFileSync(path.join(__dirname, 'codingManager.ts'), 'utf8')
  const installer = readFileSync(path.join(__dirname, 'installMedia.ts'), 'utf8')
  expect(installer).toContain("createBundledExtensionInstaller('media'")
  // Installed in the launch sequence, beside the browser tools.
  expect(manager).toMatch(/await installBrowserExtension\(runtime, cwd\)\s+await installMediaExtension\(runtime, cwd\)/)
  const pkg = JSON.parse(readFileSync(path.join(__dirname, '..', 'extensions', 'cooperate-media', 'package.json'), 'utf8'))
  expect(pkg.pi.extensions).toStrictEqual(['./index.ts'])
})

// PPTX Presentations Test Plan §4.2.8 (REQ-011 AC5).
test('T-U-061 cooperate-pptx is sleep-safe and installed with the other bundled extensions', async () => {
  const { readFileSync } = await import('node:fs')
  expect(SLEEP_SAFE_EXTENSIONS.has('cooperate-pptx')).toBe(true)
  const manager = readFileSync(path.join(__dirname, 'codingManager.ts'), 'utf8')
  expect(readFileSync(path.join(__dirname, 'installPptx.ts'), 'utf8')).toContain("createBundledExtensionInstaller('pptx'")
  expect(manager).toMatch(/await installMediaExtension\(runtime, cwd\)\s+await installPptxExtension\(runtime, cwd\)/)
  const pkg = JSON.parse(readFileSync(path.join(__dirname, '..', 'extensions', 'cooperate-pptx', 'package.json'), 'utf8'))
  expect(pkg.pi.extensions).toStrictEqual(['./index.ts'])
})

// CoOperate Rename Test Plan §4.1.8 (REQ-008 AC2).
test('T-U-20.1.18 every bundled add-on folder slug is in the sleep lists under the configured add-on prefix', async () => {
  const current = BRAND.pinned.addonPrefix
  const slugs = readdirSync(path.join(__dirname, '..', 'extensions'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith(current))
    .map(entry => entry.name.slice(current.length))
  expect(slugs.length).toBeGreaterThan(15)
  vi.resetModules()
  vi.doMock(import('../../shared/brand'), () => swappedBrandModule())
  try {
    const swapped = await import('./sleepConfiguration')
    const listed = [...swapped.SLEEP_SAFE_EXTENSIONS, ...swapped.SLEEP_UNAUDITED_EXTENSIONS]
    expect(listed.every(name => name.startsWith(SWAPPED_PINNED.addonPrefix)), listed.join(', ')).toBe(true)
    expect(slugs.filter(slug => !listed.includes(`${SWAPPED_PINNED.addonPrefix}${slug}`))).toStrictEqual([])
    expect(listed.filter(name => name.startsWith('cate-'))).toStrictEqual([])

    const root = await mkdtemp(path.join(os.tmpdir(), 'sleep-config-swap-'))
    const home = path.join(root, 'agent')
    try {
      await mkdir(path.join(home, 'extensions', `${SWAPPED_PINNED.addonPrefix}team`), { recursive: true })
      await expect(swapped.sleepUnsupportedReason(root, home)).resolves.toBeNull()
      // A folder under the old prefix is not a known add-on any more: the chat stays awake.
      await mkdir(path.join(home, 'extensions', 'cooperate-team'), { recursive: true })
      await expect(swapped.sleepUnsupportedReason(root, home)).resolves.toContain('cooperate-team')
      await rm(path.join(home, 'extensions', 'cooperate-team'), { recursive: true })
      // An unaudited bundled add-on keeps it awake too.
      await mkdir(path.join(home, 'extensions', `${SWAPPED_PINNED.addonPrefix}voice`), { recursive: true })
      await expect(swapped.sleepUnsupportedReason(root, home)).resolves.toContain(`${SWAPPED_PINNED.addonPrefix}voice`)
    } finally { await rm(root, { recursive: true, force: true }) }
  } finally {
    vi.doUnmock('../../shared/brand')
    vi.resetModules()
  }
})

test('T-U-21a.4.01 the externally hosted tools extension is sleep-safe', () => {
  expect(SLEEP_SAFE_EXTENSIONS.has(`${BRAND.pinned.addonPrefix}tools`)).toBe(true)
})
