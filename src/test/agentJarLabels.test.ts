// Test Plan: phase-4-ask-channel §4.2
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import settingsResources from '../shared/i18n/locales/en/settings.json'
import panelsResources from '../shared/i18n/locales/en/panels.json'
import { BROWSER_PARTITION, browserPartitionKind, DEFAULT_BROWSER_JAR, RESEARCH_PARTITION } from '../shared/browserPartition'

const root = resolve(__dirname, '../..')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')

function sourceFile(path: string): ts.SourceFile {
  return ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
}

function stringLiterals(path: string): string[] {
  const values: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) values.push(node.text)
    ts.forEachChild(node, visit)
  }
  visit(sourceFile(path))
  return values
}

function resourceValues(node: unknown): string[] {
  if (typeof node === 'string') return [node]
  return node && typeof node === 'object' ? Object.values(node).flatMap(resourceValues) : []
}

describe('Agent jar labels', () => {
  it('T-U-4.2.03 relabels user-facing jar copy and preserves partition literals', () => {
    // The session pill copy lives in the English resources; the panel holds keys.
    const browserPanel = [
      ...stringLiterals('src/renderer/panels/BrowserPanel.tsx'),
      ...resourceValues(panelsResources.browser),
    ]
    // Settings copy lives in the English resources; the component holds keys.
    const browserSettings = [
      ...stringLiterals('src/renderer/settings/BrowserSettings.tsx'),
      ...resourceValues(settingsResources.browser),
    ]
    const notifications = stringLiterals('src/main/ipc/notifications.ts')

    expect(browserPanel).toContain('Agent')
    expect(browserPanel).toContain('Agent jar — separate cookies, no saved logins. Click to use your signed-in session in this panel.')
    expect(browserPanel).toContain('Signed-in session — shares the logins you created by hand. Click to use the Agent jar in this panel.')
    expect(browserSettings).toContain("Clear the AI's browser")
    expect(browserSettings).toContain("Clear the AI's browser…")

    for (const value of [...browserPanel, ...browserSettings, ...notifications]) {
      if (value !== 'research') expect(value).not.toMatch(/\bresearch\b/i)
    }

    expect(BROWSER_PARTITION).toBe('persist:browser-shared')
    expect(RESEARCH_PARTITION).toBe('persist:browser-research')
    expect(DEFAULT_BROWSER_JAR).toBe('authenticated')
    expect(browserPartitionKind()).toBe('authenticated')
    expect(browserPartitionKind(undefined, 'research')).toBe('research')
    expect(browserPartitionKind('socks5://proxy:1080', 'research')).toBe('proxy')
  })
})
