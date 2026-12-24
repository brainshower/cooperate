import { expect, test } from 'vitest'
import { describeToolActivity } from './agentActivity'
import { activityPath } from './activityPath'
import { cateActivityTemplates } from './agentActivityTemplates'
import { EDIT_NAMES } from './fileEditTools'

test('keeps file identity and line metadata separate from the visible filename', () => {
  expect(describeToolActivity('read', { path: '/ws/src/a.ts', offset: 12, limit: 4 })).toMatchObject({ family: 'file', runningVerb: 'Reading', doneVerb: 'Read', subject: 'a.ts', path: '/ws/src/a.ts', meta: 'L12–15', operation: 'read' })
  expect(describeToolActivity('workspace_outline', { path: '/ws/a.md' }, { sections: [{ section: 'a' }, { section: 'b' }] })).toMatchObject({ doneVerb: 'Outlined', meta: '2 sections' })
})
test('recognizes skill loads but not reads of their reference files', () => {
  expect(describeToolActivity('read', { path: '/skills/cooperate-research/SKILL.md' })).toMatchObject({ family: 'skill', subject: 'cooperate-research', doneVerb: 'Loaded skill' })
  expect(describeToolActivity('read', { path: '/skills/cooperate-research/reference.md' }).family).toBe('file')
})
test('formats search result counts, browser titles, and terminal actions', () => {
  expect(describeToolActivity('workspace_search', { query: 'price' }, { hits: [{ path: 'a' }, { path: 'a' }, { path: 'b' }], cursor: 'next' })).toMatchObject({ subject: '“price”', meta: 'workspace · 2+ files' })
  expect(describeToolActivity('browser_read', { url: 'https://example.com/path' }, { title: 'Pricing', panelId: 'p' })).toMatchObject({ family: 'browser', doneVerb: 'Read page', subject: 'Pricing' })
  expect(describeToolActivity('terminal_type', { text: 'npm run dev' }, { panelName: 'Dev server', foregroundApp: 'node' })).toMatchObject({ subject: 'Dev server · npm run dev', meta: 'node' })
})
test('designs every declared extension tool and edit alias, with a readable fallback for external tools', () => {
  for (const name of Object.keys(cateActivityTemplates)) expect(describeToolActivity(name).family, name).not.toBe('other')
  for (const name of EDIT_NAMES) expect(describeToolActivity(name, { path: 'a.ts' }).family, name).toBe('file')
  expect(describeToolActivity('github_create_issue')).toMatchObject({ family: 'other', doneVerb: 'Used', subject: 'github create issue' })
})
test('names what show_target showed: a file by its name, anything else as a panel with its own icon', () => {
  expect(describeToolActivity('show_target', { kind: 'file', id: '/ws/docs/plan.md', line: 12 })).toMatchObject({ family: 'file', runningVerb: 'Showing', doneVerb: 'Showed', subject: 'plan.md', path: '/ws/docs/plan.md', line: 12 })
  expect(describeToolActivity('show_target', { kind: 'board', id: 'brd_1', itemId: 'card_9' })).toMatchObject({ family: 'board', doneVerb: 'Showed', subject: 'a panel' })
  expect(describeToolActivity('show_target', { kind: 'panel', id: 'p1' }, { panelName: 'Dev server' })).toMatchObject({ family: 'artifact', subject: 'Dev server' })
  // The result's target wins over what the agent typed.
  expect(describeToolActivity('show_target', { kind: 'panel', id: 'p1' }, { target: { kind: 'map', id: 'map_1' } }).family).toBe('map')
  // Never the tool's code name or a blank subject.
  expect(describeToolActivity('show_target').subject).toBe('a panel')
})
test('normalizes full paths without conflating duplicate filenames or workspace prefix siblings', () => {
  expect(activityPath('/ws/src/../lib/a.ts', '/ws', '/fixture/local-account')).toMatchObject({ fullPath: '/ws/lib/a.ts', filename: 'a.ts', folder: 'lib' })
  expect(activityPath('src/a.ts', '/ws').fullPath).toBe('/ws/src/a.ts')
  expect(activityPath('/ws-other/a.ts', '/ws').folder).toBe('/ws-other')
  expect(activityPath('/fixture/local-account/Documents/a.md', '/ws', '/fixture/local-account').folder).toBe('~/Documents')
  expect(activityPath('C:\\work\\src\\a.ts', 'C:\\work').folder).toBe('src')
})

test('covers the tools actually registered by all Cate extensions', async () => {
  const names: string[] = []
  const pi = new Proxy({ registerTool: (tool: { name: string }) => names.push(tool.name) }, { get: (target, key) => key in target ? target[key as keyof typeof target] : () => {} })
  for (const extension of ['cooperate-terminal', 'cooperate-browser', 'cooperate-kanban', 'cooperate-map', 'cooperate-lock', 'cooperate-team', 'cooperate-agent-wait', 'cooperate-ask-user', 'cooperate-plan-mode', 'cooperate-workspace', 'cooperate-artifact', 'cooperate-data', 'cooperate-extensions']) {
    const { default: register } = await import(`../agent/extensions/${extension}/index.ts`)
    register(pi)
  }
  expect(names.length).toBeGreaterThan(50)
  for (const name of names) {
    expect(cateActivityTemplates, name).toBeDefined()
    expect(describeToolActivity(name).family, name).not.toBe('other')
  }
})

test('resolves home references with an authoritative home outside the workspace and retains remote routing', () => {
  expect(activityPath('~/notes/a.md', '/Volumes/work', '/fixture/local-account')).toMatchObject({ fullPath: '/fixture/local-account/notes/a.md', folder: '~/notes' })
  expect(activityPath('src/a.ts', 'cooperate-runtime://server/opt/project', '/fixture/remote-account')).toMatchObject({ fullPath: 'cooperate-runtime://server/opt/project/src/a.ts', folder: 'src' })
  expect(activityPath('~/notes/a.md', 'cooperate-runtime://server/opt/project', '/fixture/remote-account').fullPath).toBe('cooperate-runtime://server/fixture/remote-account/notes/a.md')
})
