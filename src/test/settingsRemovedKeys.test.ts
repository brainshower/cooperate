import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const THIS_TEST = path.join('src', 'test', 'settingsRemovedKeys.test.ts')

const retiredKeys = [
  'agentHookInjection',
  'fileExclusions',
  'worktreeSymlinkPaths',
  'canvasGridStyle',
  'canvasBackgroundImagePath',
  'canvasBackgroundImageOpacity',
  'voiceTurnLog',
  'cliSkillInstallEnabled',
  'browserShowBookmarksBar',
  'browserShowTabSidebar',
  'pruneCanvasBackgrounds',
  'SECTION_ALIASES',
  'resolveSettingsSection',
]
const retiredModules = [
  'CliSettings',
  'SidebarSettings',
  'FileExplorerSettings',
  'WorktreeSettings',
  'AgentHooksSettings',
  'CanvasCateAgentSettings',
]

/** Files allowed to name old keys, because their planned test is about the old keys
 *  being ignored: each hands the old values in and proves they are dropped or refused. */
const NAMES_OLD_KEYS_ON_PURPOSE: Record<string, string[]> = {
  // Old global keys handed to the workspace file reader are dropped, not carried over.
  [path.join('src', 'shared', 'workspaceConfig.test.ts')]: ['fileExclusions', 'voiceTurnLog'],
  // A settings.json holding all ten removed keys loads without them.
  [path.join('src', 'main', 'settingsFile.test.ts')]: [
    'agentHookInjection',
    'fileExclusions',
    'worktreeSymlinkPaths',
    'canvasGridStyle',
    'canvasBackgroundImagePath',
    'canvasBackgroundImageOpacity',
    'voiceTurnLog',
    'cliSkillInstallEnabled',
    'browserShowBookmarksBar',
    'browserShowTabSidebar',
  ],
  // Saving either old key is refused as an unknown key.
  [path.join('src', 'main', 'store.test.ts')]: ['fileExclusions', 'canvasBackgroundImagePath'],
  // Old global values never seed a new workspace's config.
  [path.join('src', 'main', 'workspaceConfigStore.test.ts')]: [
    'agentHookInjection',
    'fileExclusions',
    'worktreeSymlinkPaths',
  ],
  // An old switch-off value doesn't stop Pi's own skills being seeded.
  [path.join('src', 'skills', 'main', 'seedWorkspaceCliSkill.test.ts')]: ['cliSkillInstallEnabled'],
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return sources(file)
    return /\.(?:ts|tsx|mts|js|mjs)$/.test(entry.name) ? [file] : []
  })
}

const names = (source: string, key: string): boolean => new RegExp(`\\b${key}\\b`).test(source)

test('phase17 T-U-018 removed keys and aliases appear nowhere in src, E2E fixtures or demos', () => {
  // Tests are scanned too: a mock that still serves an old key makes a test pass against
  // a setting nothing reads. E2E setup is scanned because a refused settingsSet there
  // would silently weaken a test.
  const files = [...sources('src'), ...sources('e2e')].filter((file) => file !== THIS_TEST)
  expect(files.length).toBeGreaterThan(100)
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8')
    const allowed = NAMES_OLD_KEYS_ON_PURPOSE[file] ?? []
    for (const key of retiredKeys) {
      if (!allowed.includes(key)) expect(names(source, key), `${file} names ${key}`).toBe(false)
    }
  }
  for (const [file, keys] of Object.entries(NAMES_OLD_KEYS_ON_PURPOSE)) {
    const source = fs.readFileSync(file, 'utf8')
    for (const key of keys) expect(names(source, key), `${file} still needs ${key}`).toBe(true)
  }
  const shortcuts = fs.readFileSync('src/renderer/settings/ShortcutSettings.test.tsx', 'utf8')
  for (const name of retiredModules) {
    expect(fs.existsSync(`src/renderer/settings/${name}.tsx`)).toBe(false)
    expect(shortcuts).not.toContain(`./${name}`)
  }
  expect(fs.existsSync('e2e/voice-settings.demo.ts')).toBe(false)
})
