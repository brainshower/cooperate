// Test Plan: pi-agent-panel §4.1.13
import { expect, test } from 'vitest'
import { readdirSync, existsSync } from 'node:fs'
import { toolActivity } from './agentActivity'
import { cateActivityTemplates } from './agentActivityTemplates'
import { BRAND } from './brand'
test('T-U-028 enumerates actual registrations from every Cate extension and validates kinds', async () => {
  const registered: string[] = []
  const api = { registerTool: (tool: { name: string }) => registered.push(tool.name), on: () => {}, registerCommand: () => {}, registerFlag: () => {} }
  for (const slug of readdirSync('src/agent/extensions').filter(name => name.startsWith(BRAND.pinned.addonPrefix))) {
    if (!existsSync(`src/agent/extensions/${slug}/index.ts`)) continue
    const extension = await import(`../agent/extensions/${slug}/index.ts`)
    extension.default(api)
  }
  expect(registered.length).toBeGreaterThan(40)
  // The capture wrapper preserves Bash's built-in activity classification.
  expect(registered).toContain('bash')
  expect(toolActivity('bash', { command: 'pwd' }).activityKind).toBe('terminal')
  for (const name of registered.filter(name => name !== 'bash')) {
    expect(cateActivityTemplates[name]?.template, name).toBeTruthy()
    expect(['file', 'search', 'browser', 'terminal', 'board', 'map', 'wait', 'tool', 'question', 'thinking', 'reply', 'error', 'result']).toContain(cateActivityTemplates[name]?.kind)
  }
})
