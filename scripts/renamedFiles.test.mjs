// Phase 20 (CoOperate Rename), REQ-027 criteria 2 and 3. Test Plan: cooperate-rename
// T-U-20.2.03: repo files named after a renamed item carry the registry's name:
// the bundled skill and add-on folders, the CLI launchers and the theme
// examples; no tracked file outside docs/ is still named with an old value.
// T-U-20.2.04: the app's seeded skill copies under cate/.codex/skills/ are not
// tracked, and git ignores them.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BRAND } from './brand.mjs'
import { readRenamedValues } from './brandNameMatcher.mjs'

const APP = path.resolve(import.meta.dirname, '..')
const git = (...args) => execFileSync('git', args, { cwd: APP, encoding: 'utf8' })
// The history-free export preview exercises the on-disk naming cases before git init.
const haveGit = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: APP, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true'
  } catch {
    return false
  }
})()
const OLD = readRenamedValues().old
const { skillPrefix, addonPrefix, cliCommand, themeFileSuffix } = BRAND.pinned

/** Slugs of the bundled skills and add-ons, read from the repo folders. */
function bundledSlugs() {
  const slugs = (dir, prefix) => readdirSync(path.join(APP, dir), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
    .map((entry) => entry.name.slice(prefix.length))
  return [...new Set([...slugs('resources/skills', skillPrefix), ...slugs('src/agent/extensions', addonPrefix)])]
}

/**
 * Tracked paths (relative to cate/) named with an old value: a folder named
 * `<old prefix><bundled slug>`, a launcher `bin/<old command>[.cmd]`, a file
 * ending `.<old theme suffix>.json`, or anything under a folder named like the
 * old project folder. docs/ is history and is not searched.
 */
export function pathsNamedWithOldValues(paths, slugs = bundledSlugs()) {
  const oldFolder = new Set(slugs.flatMap((slug) => [`${OLD.skillPrefix}${slug}`, `${OLD.addonPrefix}${slug}`]))
  return paths.filter((file) => {
    if (file.startsWith('docs/')) return false
    const parts = file.split('/')
    const name = parts.at(-1)
    if (parts.slice(0, -1).some((folder) => oldFolder.has(folder) || folder === OLD.projectDirName)) return true
    if (parts.at(-2) === 'bin' && (name === OLD.cliCommand || name === `${OLD.cliCommand}.cmd`)) return true
    return name.endsWith(`.${OLD.themeFileSuffix}.json`)
  })
}

describe('T-U-20.2.03 repo files carry the new names', () => {
  it('T-U-20.2.03 skill and add-on folders, CLI launchers and theme examples are named from the registry', () => {
    const skills = readdirSync(path.join(APP, 'resources', 'skills')).filter((name) => existsSync(path.join(APP, 'resources', 'skills', name, 'SKILL.md')))
    expect(skills.length).toBeGreaterThanOrEqual(8)
    expect(skills.filter((name) => !name.startsWith(skillPrefix))).toStrictEqual([])
    const addons = readdirSync(path.join(APP, 'src/agent/extensions')).filter((name) => existsSync(path.join(APP, 'src/agent/extensions', name, 'package.json')))
    expect(addons.length).toBeGreaterThanOrEqual(19)
    expect(addons.filter((name) => !name.startsWith(addonPrefix))).toStrictEqual([])
    expect(readdirSync(path.join(APP, 'src/cli/bin')).sort()).toStrictEqual([cliCommand, `${cliCommand}.cmd`])
    const themes = readdirSync(path.join(APP, `resources/skills/${skillPrefix}theme/examples`))
    expect(themes.length).toBeGreaterThanOrEqual(2)
    expect(themes.filter((name) => !name.endsWith(`.${themeFileSuffix}.json`))).toStrictEqual([])
  })

  it.skipIf(!haveGit)('T-U-20.2.03 no tracked file outside docs/ is named with an old value', () => {
    const tracked = git('ls-files').split('\n').filter(Boolean)
    expect(tracked.length).toBeGreaterThan(1000)
    expect(pathsNamedWithOldValues(tracked)).toStrictEqual([])
  })

  it('T-U-20.2.03 an old-named skill, add-on, launcher, theme example or project folder is reported; docs/ and internal code names are not', () => {
    const planted = [
      `resources/skills/${OLD.skillPrefix}cli/SKILL.md`,
      `src/agent/extensions/${OLD.addonPrefix}lock/index.ts`,
      `src/cli/bin/${OLD.cliCommand}`,
      `src/cli/bin/${OLD.cliCommand}.cmd`,
      `resources/skills/${skillPrefix}theme/examples/night.${OLD.themeFileSuffix}.json`,
      `e2e/fixtures/workspace/${OLD.projectDirName}/workspace.json`,
    ]
    const fine = [
      `docs/skills/${OLD.skillPrefix}cli/SKILL.md`,
      'src/shared/extension-host-api.d.ts',
      'e2e/fixtures/workspace-cli-terminal.ts',
      'src/agent/main/codingManager.ts',
      `resources/skills/${skillPrefix}cli/SKILL.md`,
    ]
    expect(pathsNamedWithOldValues([...planted, ...fine], ['cli', 'lock', 'theme'])).toStrictEqual(planted)
  })
})

describe.skipIf(!haveGit)('T-U-20.2.04 seeded skill copies are not tracked', () => {
  it('T-U-20.2.04 no bundled skill is tracked under .codex/skills/, old or new name', () => {
    const tracked = git('ls-files', '.codex/skills').split('\n').filter(Boolean)
    const seeded = new Set(bundledSlugs().flatMap((slug) => [`${OLD.skillPrefix}${slug}`, `${skillPrefix}${slug}`]))
    expect(tracked.filter((file) => seeded.has(file.split('/')[2]))).toStrictEqual([])
  })

  it('T-U-20.2.04 git ignores any skill the app seeds there', () => {
    for (const name of [`${skillPrefix}cli`, `${OLD.skillPrefix}cli`, `${skillPrefix}research`]) {
      // check-ignore exits 0 and prints the path when it is ignored.
      expect(git('check-ignore', '--no-index', `.codex/skills/${name}/SKILL.md`).trim(), name).toBe(`.codex/skills/${name}/SKILL.md`)
    }
  })
})
