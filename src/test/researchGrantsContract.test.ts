// Test Plan: phase-5-multi-agent-research §4.3
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { expect, test } from 'vitest'
import panelsResources from '../shared/i18n/locales/en/panels.json'
import { partitionFor } from '../shared/browserPartition'

const root = resolve(__dirname, '../..')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')
test('T-U-5.3.11 preserves the partition bytes and jar indicator copy from d440bf07', () => {
  expect(partitionFor()).toBe('persist:browser-shared')
  expect(partitionFor(undefined, 'research')).toBe('persist:browser-research')
  expect(partitionFor('socks5://proxy:1080', 'research')).toBe('persist:browser-proxy-86dh0k')
  // The jar indicator copy lives in the English resources; the panel holds keys.
  const panel = [panelsResources.browser.jar.agent.tooltip, panelsResources.browser.jar.signedIn.tooltip, panelsResources.browser.jar.proxy.tooltip]
  for (const copy of [
    'Agent jar — separate cookies, no saved logins. Click to use your signed-in session in this panel.',
    'Signed-in session — shares the logins you created by hand. Click to use the Agent jar in this panel.',
    'Proxy session — a panel behind a proxy gets its own session, which overrides both cookie jars.',
  ]) expect(panel).toContain(copy)
})

test('T-U-5.3.12 documents the shared grant and forbids cookie borrowing host/CLI verbs (REQ-047)', () => {
  // Phase 12 D2: the agent-facing copy lives in the cooperate-browser section.
  for (const path of ['resources/skills/cooperate-cli/SKILL.md', 'src/agent/extensions/cooperate-browser/index.ts']) {
    const source = read(path)
    expect(source).toContain('Every agent-opened panel shares one Agent jar.')
    expect(source).toContain('A human login there serves every present and future agent until signed out in Browser settings.')
    expect(source).toContain('There is no verb to borrow, copy or merge cookies.')
  }
  const files = (dir: string): string[] => readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? files(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`])
  for (const path of [...files('src/main/extensions'), ...files('src/cli')].filter(path => path.endsWith('.ts') && !path.includes('.test.'))) {
    const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node) => {
      // Examine actual dispatch names rather than comments teaching the prohibition.
      if (ts.isStringLiteralLike(node) && (/^cate\.[\w.]+$/.test(node.text) || ts.isCaseClause(node.parent))) {
        expect(node.text, path).not.toMatch(/jar.*(borrow|copy|merge)|cookie.*(borrow|export)/i)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
})
