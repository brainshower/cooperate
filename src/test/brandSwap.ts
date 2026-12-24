// =============================================================================
// Registry swap for tests (Phase 20 Test Plan §1.2). A test proves a name comes
// from the brand registry by loading the module under test with nonsense values
// and asserting the nonsense appears where the old literal was:
//
//   vi.resetModules()
//   vi.doMock('../shared/brand', () => swappedBrandModule())   // path relative to the test
//   const mod = await import('./moduleUnderTest')
//
// Each value is distinct and spelled so it can't occur by accident.
// =============================================================================

import { mkdirSync, mkdtempSync, readdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { applyBrandTokens as realApplyBrandTokens, BRAND as REAL_BRAND } from '../shared/brand'

export const SWAPPED_PINNED = {
  appId: 'zz.swapped.app',
  userDataDirName: 'ZzUserData',
  homeDirName: '.zzhome',
  projectDirName: '.zzfolder',
  agentDirName: 'zzagent',
  cliCommand: 'zzcmd',
  envPrefix: 'ZZ_',
  skillPrefix: 'zzskill-',
  addonPrefix: 'zzaddon-',
  hookMarker: 'zzhook',
  extensionGlobal: 'zzglobal',
  extensionParamPrefix: 'zzparam',
  startPageScheme: 'zzstart',
  artifactScheme: 'zz-artifact',
  mediaScheme: 'zz-media',
  runtimeLocatorScheme: 'zz-runtime',
  themeFileSuffix: 'zz-theme',
  actorHeader: 'X-Zz-Actor-Token',
  cliMarkerHeader: 'X-Zz-Client',
  toolCallHeader: 'X-Zz-Tool-Call',
} as const satisfies Record<keyof typeof REAL_BRAND.pinned, string>

export const SWAPPED_BRAND = { ...REAL_BRAND, pinned: { ...SWAPPED_PINNED } } as typeof REAL_BRAND

/** `{{brand.<path>}}` tokens filled from the swapped registry. */
export function swappedApplyBrandTokens(text: string): string {
  return text.replace(/\{\{brand\.([\w.]+)\}\}/g, (token, keyPath: string) => {
    const value = keyPath.split('.').reduce<unknown>(
      (node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined),
      SWAPPED_BRAND,
    )
    return typeof value === 'string' ? value : token
  })
}

/** A stand-in for `src/shared/brand` whose registry holds the swapped names. */
export function swappedBrandModule(): { BRAND: typeof REAL_BRAND; applyBrandTokens: typeof realApplyBrandTokens } {
  return { BRAND: SWAPPED_BRAND, applyBrandTokens: swappedApplyBrandTokens }
}

/**
 * A stand-in app folder for a registry swap: `resources/skills/<swapped skill prefix><slug>`
 * and `src/agent/extensions/<swapped add-on prefix><slug>` link to the real
 * bundled folders (named with the registry's current prefixes), so code that
 * resolves a bundled skill or add-on by its configured name finds it. Point
 * `app.getAppPath()` at the returned folder; remove it when done.
 */
export function swappedAppRoot(repo = process.cwd()): string {
  const root = mkdtempSync(path.join(tmpdir(), 'brand-swap-app-'))
  const link = (from: string, to: string, prefix: string, swapped: string): void => {
    mkdirSync(path.join(root, to), { recursive: true })
    for (const entry of readdirSync(path.join(repo, from), { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue
      symlinkSync(path.join(repo, from, entry.name), path.join(root, to, `${swapped}${entry.name.slice(prefix.length)}`), 'dir')
    }
  }
  link(path.join('resources', 'skills'), path.join('resources', 'skills'), REAL_BRAND.pinned.skillPrefix, SWAPPED_PINNED.skillPrefix)
  link(path.join('src', 'agent', 'extensions'), path.join('src', 'agent', 'extensions'), REAL_BRAND.pinned.addonPrefix, SWAPPED_PINNED.addonPrefix)
  return root
}
