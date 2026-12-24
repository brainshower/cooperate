// Test Plan: phase-5-multi-agent-research §4.1
import { readFileSync } from 'node:fs'
import { applyBrandTokens } from '../../shared/brand'
import { afterEach, expect, vi, test } from 'vitest'
import install from '../../agent/extensions/cooperate-lock/index'

type Tool = { name: string; execute: (id: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<{ content: Array<{ text: string }>; details: unknown }> }
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })
test('T-U-5.1.07 registers exactly three tools and preserves host success and rejection JSON', async () => {
  const registered: Tool[] = []
  install({ registerTool: (tool: Tool) => registered.push(tool) } as never)
  expect(registered.map((tool) => tool.name)).toStrictEqual(['lock_acquire', 'lock_release', 'lock_list'])
  vi.stubEnv('COOPERATE_API', 'http://127.0.0.1:123')
  vi.stubEnv('COOPERATE_TOKEN', 'secret-test')
  for (const result of [{ ok: true, lock: { id: 'lck_one' } }, { code: 'lock-held-by-other', message: 'held' }]) {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ result })))
    vi.stubGlobal('fetch', fetch)
    for (const tool of registered) {
      const response = await tool.execute('call', { resource: 'x' })
      expect(response.details).toStrictEqual(result)
      expect(JSON.parse(response.content[0].text)).toStrictEqual(result)
      expect(fetch).toHaveBeenLastCalledWith('http://127.0.0.1:123', expect.objectContaining({ headers: { Authorization: 'Bearer secret-test', 'Content-Type': 'application/json' }, body: JSON.stringify({ method: `cate.lock.${tool.name.slice(5)}`, args: { resource: 'x' } }) }))
    }
  }
  const source = readFileSync(new URL('../../agent/extensions/cooperate-lock/index.ts', import.meta.url), 'utf8')
  expect(source.match(/^import.*pi-coding-agent.*$/gm)).toStrictEqual(["import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'"])
})
test('T-U-5.1.09 documents the CATE tools convention, eight names, bundles and no registry', () => {
  const skill = applyBrandTokens(readFileSync(new URL('../../../resources/skills/cooperate-cli/SKILL.md', import.meta.url), 'utf8'))
  expect(skill).toContain('## CATE tools convention')
  for (const name of ['cooperate-browser', 'cooperate-terminal', 'cooperate-editor', 'cooperate-coding-agent', 'cooperate-document', 'cooperate-lock', 'cooperate-kanban', 'cooperate-todo']) expect(skill).toContain(`| ${name} |`)
  expect(skill.replace(/\s+/g, ' ')).toContain('There is no registry and no `cooperate tools list` verb.')
  expect(skill).toContain('external:<name>')
})
