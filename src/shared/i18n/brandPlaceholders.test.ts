// Brand names in text resources (CoOperate Rename REQ-015, REQ-016): the UI
// resources take names as placeholders, and the CLI's English-only resources
// stay outside the UI's i18next namespaces.
// Test Plan: cooperate-rename §4.2.1, cooperate-rename §4.2.2
import { describe, expect, it } from 'vitest'
import { brandVariables, createI18n, englishText, i18n, t } from './index'
import { namespaces, resources } from './resources'
import { BRAND } from '../brand'
import { AGENT_DIR, PROJECT_DIR } from '../brandFolders'
import { bundledSkillName } from '../bundledNames'
import { ENV_NAMES } from '../processEnvNames'
import { findRenamedName, renamedNamePatterns } from '../../../scripts/brandNameMatcher.mjs'
import { CLI_RESOURCES } from './cliText'
import main from './locales/en/main.json'

describe('CLI resources are not UI namespaces', () => {
  it('T-U-20.1.34 the CLI resources are not among the UI namespaces, bundles or keys', () => {
    expect(namespaces as readonly string[]).not.toContain('cli')
    expect(Object.keys(resources.en)).not.toContain('cli')
    for (const ns of namespaces) expect(resources.en[ns] as unknown, ns).not.toBe(CLI_RESOURCES)
    expect(i18n.hasResourceBundle('en', 'cli')).toBe(false)
    // The UI instance cannot reach a CLI string under any namespace.
    for (const key of ['help.main', 'errors.tryHelp', 'app.askNeedsIdentity', 'app.agentNameTaken']) {
      for (const ns of namespaces) expect(i18n.exists(`${ns}:${key}`), `${ns}:${key}`).toBe(false)
    }
    // The app-produced CLI messages moved out of the UI resources.
    expect(main).not.toHaveProperty('cli')
    expect(main).not.toHaveProperty('terminal.agentNameTaken')
  })
})

/** Every string value of a resource tree as `[key, text]`. */
function strings(node: unknown, prefix: string): Array<[string, string]> {
  if (typeof node === 'string') return [[prefix, node]]
  if (!node || typeof node !== 'object') return []
  return Object.entries(node).flatMap(([key, value]) => strings(value, prefix ? `${prefix}.${key}` : key))
}

/** Strings that may spell a renamed name, with the reason. None today. */
const ALLOWED: Record<string, string> = {}

describe('UI text names renamed items by placeholder', () => {
  const patterns = renamedNamePatterns()
  const all = namespaces.flatMap((ns) => strings(resources.en[ns], '').map(([key, text]) => [`${ns}:${key}`, text] as const))

  it('T-U-20.1.29 no string in locales/en spells cate, .cooperate, cooperate, .cooperate or a name built from them', () => {
    expect(all.length).toBeGreaterThan(1000)
    const hits = all
      .filter(([key]) => !(key in ALLOWED))
      .map(([key, text]) => [key, findRenamedName(text, patterns)?.word] as const)
      .filter(([, word]) => word)
    expect(hits).toStrictEqual([])
    for (const word of ['cate', '.cooperate', 'cooperate', '.cooperate', 'cate-agent', 'CATE_*', 'cooperate-cli']) {
      expect(patterns.map((entry) => entry.word), word).toContain(word)
    }
  })

  it('T-U-20.1.29 the matcher catches a name spelled inside markup or a path (negative control)', () => {
    for (const text of ['the <code>cate</code> command', 'outside .cooperate.', 'Saved in .cooperate/agent/AGENTS.md', '`cooperate browser read`', 'Failed to open COOPERATE_API listener', 'Bundled cooperate-cli skill']) {
      expect(findRenamedName(text, patterns), text).not.toBeNull()
    }
    for (const text of ['the <code>{{cliCommand}}</code> command', 'concatenate', 'cate.browser.open']) {
      expect(findRenamedName(text, patterns), text).toBeNull()
    }
  })

  it('T-U-20.1.29 the default variables equal the registry values, in every instance', () => {
    const registry = {
      appName: BRAND.name,
      cliCommand: BRAND.pinned.cliCommand,
      projectDir: BRAND.pinned.projectDirName,
      agentDir: BRAND.pinned.agentDirName,
      cliSkill: bundledSkillName('cli'),
      apiEnv: ENV_NAMES.API,
    }
    expect(brandVariables()).toStrictEqual(registry)
    for (const instance of [i18n, createI18n(false), createI18n(true)]) {
      expect(instance.options.interpolation?.defaultVariables).toStrictEqual(registry)
    }
    expect([PROJECT_DIR, AGENT_DIR]).toStrictEqual([BRAND.pinned.projectDirName, BRAND.pinned.agentDirName])
    const ref = { key: 'panels:extension.errors.listenerFailed', params: { detail: 'EADDRINUSE' } } as const
    const expected = `Failed to open ${ENV_NAMES.API} listener: EADDRINUSE`
    expect(t(ref.key, ref.params)).toBe(expected)
    expect(englishText(ref)).toBe(expected)
    expect(createI18n(true).t(ref.key, ref.params)).toBe(`⟦${expected}⟧`)
    expect(t('workspaceConfig:terminalAgents.errors.bundleMissing')).toBe(`Bundled ${bundledSkillName('cli')} skill not found.`)
  })

  it('T-U-20.1.29 every default variable is used by a UI string', () => {
    const defaults = new Set(Object.keys(brandVariables()))
    const used = new Set(all.flatMap(([, text]) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1])))
    for (const name of defaults) expect(used, name).toContain(name)
  })
})
