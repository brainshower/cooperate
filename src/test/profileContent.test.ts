// Test Plan: phase-3b-pi-runtime §4.4
import { applyBrandTokens, BRAND } from '../shared/brand'
import { t } from '../shared/i18n'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

const root = resolve(__dirname, '../..')
const profile = 'src/agent/profile'
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')
function files(path: string): string[] {
  return readdirSync(resolve(root, path), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? files(`${path}/${entry.name}`) : [`${path}/${entry.name}`])
}
function literals(source: string): string[] {
  const result: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) result.push(node.text)
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('source.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX))
  return result
}
const roleFiles = () => files(`${profile}/agents`).filter(path => path.endsWith('.md'))

describe('knowledge-work profile content', () => {
  it('T-U-3b.4.01 ships the identity, tools and complete ask_user guidance', () => {
    // The shipped file names the product with a token, filled when it is seeded.
    const system = applyBrandTokens(read(`${profile}/SYSTEM.md`))
    expect(system).toContain('knowledge-work')
    for (const forbidden of ['coding assistant', 'coding agent harness', 'README', 'docs/', 'examples/']) {
      expect(system).not.toContain(forbidden)
    }
    // Phase 12 D1: the base prompt names the surfaces and which tool fits which
    // job; each tool family's rules travel with its extension (D2).
    for (const tool of ['bash', 'curl', 'ask_user', 'set_goal', 'spawn_agent', 'map_list', 'cooperate context']) expect(system).toContain(`\`${tool}`)
    for (const surface of ['Browser', 'To-do board', 'Maps', 'Terminals', 'Workers', `${BRAND.name} CLI`, 'canvas', 'panels']) expect(system).toContain(surface)
    for (const heading of ['## How you work', '## Your surfaces', '## Choosing tools', '## Keep what you have', '## Working with the human', '## Finishing']) expect(system).toContain(heading)
    expect(system).not.toMatch(/\b(CRITICAL|ALWAYS|MUST)\b/)
    expect(system).toContain('ask for it back with `ask_user` (`reason: claim-return-request`)')
  })

  it('T-U-3b.4.02 keeps first-paragraph prompt sentences out of all Cate Agent TypeScript', () => {
    const paragraph = applyBrandTokens(read(`${profile}/SYSTEM.md`)).trim().split(/\n\s*\n/)[0]
    const sentences = paragraph.match(/[^.!?]+[.!?](?:\s|$)/g)!.map(text => text.trim())
    expect(sentences.length).toBeGreaterThan(0)
    for (const path of files('src/agent').filter(path => /\.tsx?$/.test(path))) {
      for (const sentence of sentences) expect(read(path), relative(root, resolve(root, path))).not.toContain(sentence)
    }
  })

  it('T-U-3b.4.03 packages the profile as agent-profile in extraResources', () => {
    const { extraResources } = createRequire(import.meta.url)('../../electron-builder.cjs')
    expect(extraResources).toContainEqual(expect.objectContaining({ from: 'src/agent/profile', to: 'agent-profile' }))
    const startup = read('src/main/index.ts')
    expect(startup).toMatch(/findSourceDir\(\[\s*path.join\(app.getAppPath\(\), 'src', 'agent', 'profile'\),\s*path.join\(process.resourcesPath \?\? '', 'agent-profile'\),\s*\]\)/)
    const seedOffset = startup.indexOf("await seedProfile(app.getPath('userData'), profileSource,")
    expect(seedOffset).toBeGreaterThanOrEqual(0)
    expect(seedOffset).toBeLessThan(startup.indexOf('registerOAuthFlows()', startup.indexOf('app.whenReady()')))
  })

  it('AUX-3b.4.04 continues whenReady initialization after any profile seeding failure', async () => {
    const block = read('src/main/index.ts').split('app.whenReady().then(async () => {')[1].split('  // Phase 0 perf marker')[0]
    expect(block).toContain('await seedProfile(')
    expect(block).toContain('registerOAuthFlows()')
    // Execute the actual startup prefix with the external boundaries injected.
    const start = new Function('app', 'process', 'path', 'findSourceDir', 'seedProfile', 'log', 'registerOAuthFlows', 'configureOptimizationCapture', 'getSettingSync', `return (async () => {${block}})()`)
    for (const failure of [new Error('EACCES profile'), new Error('EISDIR profile'), null]) {
      const error = vi.fn()
      const continued = vi.fn()
      const seed = vi.fn(async () => { if (failure) throw failure })
      await expect(start({ getAppPath: () => '/app', getPath: () => '/user-data' }, { resourcesPath: '/resources' },
        { join: (...parts: string[]) => parts.join('/') }, () => failure ? '/bundle' : null,
        seed, { error, warn: vi.fn() }, continued, vi.fn(), vi.fn())).resolves.toBeUndefined()
      expect(continued).toHaveBeenCalledExactlyOnceWith()
      expect(error).toHaveBeenCalledExactlyOnceWith('[profile] seeding failed: %O', failure ?? expect.any(Error))
    }
  })

  it('T-U-3b.4.09 bundles exactly the new roles and removes the old role directory', () => {
    expect(readdirSync(resolve(root, `${profile}/agents`)).sort()).toStrictEqual(['planner.md', 'researcher.md', 'writer.md'])
    expect(existsSync(resolve(root, 'src/agent/extensions/cate-subagent/agents'))).toBe(false)
    const bundledMarkdown = files(profile).filter(path => path.endsWith('.md'))
    expect(bundledMarkdown.some(path => /\/(scout|worker)\.md$/.test(path))).toBe(false)
  })

  it('T-U-3b.4.10 gives every role its exact name and tool set without pinning a model', () => {
    for (const path of roleFiles()) {
      const text = read(path)
      expect(text).toMatch(/^---\n[\s\S]*?\n---\n/)
      const metadata = Object.fromEntries(text.split('---')[1].trim().split('\n').map(line => {
        const colon = line.indexOf(':')
        return [line.slice(0, colon), line.slice(colon + 1).trim()]
      }))
      const stem = path.split('/').at(-1)!.slice(0, -3)
      expect(metadata.name).toBe(stem)
      expect(metadata.description.length).toBeGreaterThan(0)
      expect(metadata).not.toHaveProperty('model')
      expect(metadata.tools).toBe(stem === 'writer' ? 'read, write, edit, bash, grep, find, ls' : 'read, grep, find, ls')
    }
  })

  it('T-U-3b.4.11 describes knowledge work in every role', () => {
    for (const path of roleFiles()) {
      for (const forbidden of ['codebase', 'call sites', 'implementation plan', 'coding task', 'code changes']) {
        expect(read(path).toLowerCase()).not.toContain(forbidden)
      }
    }
  })

  it('T-U-3b.4.29 documents the folder, four seeding rules and one role per file', () => {
    const readme = applyBrandTokens(read(`${profile}/README.md`))
    for (const text of [`userData/${BRAND.pinned.agentDirName}/profile/`, 'one role per file', 'Missing and never seeded', 'Present and byte-equal', 'Present and different', 'Absent but seeded before', 'UI arrives in Phase 5']) expect(readme).toContain(text)
  })

  it('T-U-3b.4.31 preserves coding orchestration labels alongside Phase 9 activity metadata', () => {
    // Phase 9 intentionally changes these modules: exported activity metadata
    // and the six-state runtime contract are covered by their behavioral suites.
    for (const extension of ['cooperate-ask-user', 'cooperate-team', 'cooperate-browser']) {
      expect(read(`src/agent/extensions/${extension}/index.ts`)).toContain("export { activityTemplates } from './activity'")
      expect(files(`src/agent/extensions/${extension}`)).toContain(`src/agent/extensions/${extension}/activity.ts`)
    }
    // The labels live in the English resources; the cards name them by key.
    const labelBaselines: Record<string, Array<[key: 'chat:codingAgent.fallbackName' | 'chat:codingAgent.fallbackTask', label: string]>> = {
      'src/agent/renderer/ChatOrchestrationToolCard.tsx': [['chat:codingAgent.fallbackName', 'Coding agent']],
      'src/agent/renderer/ChatCodingAgentCard.tsx': [['chat:codingAgent.fallbackTask', 'Coding task'], ['chat:codingAgent.fallbackName', 'Coding agent']],
    }
    for (const [path, labels] of Object.entries(labelBaselines)) {
      const used = literals(read(path))
      for (const [key, label] of labels) {
        expect(used, path).toContain(key)
        expect(t(key), key).toBe(label)
      }
    }
  })
})
