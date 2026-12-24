// Test Plan: extensions §4.2.7
import { expect, test } from 'vitest'
import type { CodingMessage, ToolMessage } from './codingStore'
import { groupFileActivities, fileRunSummary, groupWorkRuns, RUN_BREAKING_TOOLS } from './activityGrouping'
const tool = (id: string, path: string, name = 'read', status: ToolMessage['status'] = 'success'): ToolMessage => ({ type: 'tool', id, toolCallId: id, name, args: { path }, status })
test('groups only adjacent file operations and keeps skills, commands, and assistant text as boundaries', () => {
  const messages: CodingMessage[] = [tool('a', 'a.ts'), tool('b', 'b.ts'), { type: 'assistant', id: 'say', text: 'Now edit', streaming: false }, tool('c', 'a.ts', 'edit'), tool('d', 'b.ts'), tool('skill', '/skills/research/SKILL.md'), tool('e', 'c.ts'), tool('bash', '', 'bash')]
  const entries = groupFileActivities(messages)
  expect(entries.map(entry => entry.messages.map(msg => msg.id))).toStrictEqual([['a', 'b'], ['say'], ['c'], ['d'], ['skill'], ['e'], ['bash']])
})
test('counts normalized full paths once and retains every read range', () => {
  const entries = groupFileActivities([tool('a', 'src/a.ts'), tool('b', '/ws/src/./a.ts'), tool('c', 'other/a.ts')])
  expect(entries).toHaveLength(1)
  expect(fileRunSummary(entries[0].messages as ToolMessage[], '/ws')).toMatchObject({ fileCount: 2, callCount: 3 })
  expect(entries[0].messages.map(msg => msg.id)).toStrictEqual(['a', 'b', 'c'])
})
test('aggregates failures and edits while using actual pending/running status', () => {
  const a = { ...tool('a', 'a.ts', 'edit'), diff: { path: 'a.ts', oldString: 'old', newString: 'new\nnext' } }
  const b = tool('b', 'b.ts', 'edit', 'error')
  const c = tool('c', 'c.ts', 'edit', 'pending')
  expect(fileRunSummary([a, b, c], '/ws')).toMatchObject({ fileCount: 3, failures: 1, running: true, additions: 2, deletions: 1 })
})

test('counts home-relative and absolute references as the same file outside a home workspace', () => {
  expect(fileRunSummary([tool('a', '~/notes/a.md'), tool('b', '/fixture/local-account/notes/a.md')], '/Volumes/work', '/fixture/local-account').fileCount).toBe(1)
})

const artifactTool = (id: string, name: string): ToolMessage => ({ type: 'tool', id, toolCallId: id, name, args: { artifact: 'art_1a2b3c' }, status: 'success', result: JSON.stringify({ ok: true, id: 'art_1a2b3c' }) })
const breaks = (message: CodingMessage) => message.type === 'tool' && RUN_BREAKING_TOOLS.has(message.name)
const shape = (messages: CodingMessage[]) => groupWorkRuns(groupFileActivities(messages), breaks)
  .map(item => item.kind === 'run' ? item.steps.map(step => step.entry.messages[0].id) : item.entry.messages[0].id)

test('T-U-039 artifact_open and artifact_show stand on their own; the other artifact tools fold into the work run', () => {
  expect(RUN_BREAKING_TOOLS.has('artifact_open')).toBe(true)
  // Video Support DGAP-018: captured frames never fold into a Worked run.
  expect(RUN_BREAKING_TOOLS.has('media_frame')).toBe(true)
  expect(RUN_BREAKING_TOOLS.has('artifact_show')).toBe(true)
  for (const name of ['artifact_create', 'artifact_screenshot', 'artifact_list', 'artifact_changes', 'artifact_rename']) expect(RUN_BREAKING_TOOLS.has(name), name).toBe(false)
  expect(shape([
    artifactTool('create', 'artifact_create'), tool('bash1', '', 'bash'), artifactTool('shot', 'artifact_screenshot'), artifactTool('open', 'artifact_open'),
    artifactTool('list', 'artifact_list'), artifactTool('changes', 'artifact_changes'), artifactTool('rename', 'artifact_rename'), artifactTool('show', 'artifact_show'),
    { type: 'assistant', id: 'say', text: 'Done', streaming: false },
  ])).toStrictEqual([['create', 'bash1', 'shot'], 'open', ['list', 'changes', 'rename'], 'show', 'say'])
})

test('T-U-039 a card between two single steps leaves each as its own row, never a run of one', () => {
  expect(shape([tool('bash1', '', 'bash'), artifactTool('open', 'artifact_open'), artifactTool('shot', 'artifact_screenshot')])).toStrictEqual(['bash1', 'open', 'shot'])
})

test('T-U-039 the artifact tools read as activity, with the artifact glyph\'s family and the label when the result gives one', async () => {
  const { describeToolActivity } = await import('../../shared/agentActivity')
  expect(describeToolActivity('artifact_create', { label: 'Vendor comparison' }, { ok: true, id: 'art_1a2b3c', label: 'Vendor comparison' }))
    .toMatchObject({ family: 'artifact', runningVerb: 'Making artifact', doneVerb: 'Made artifact', subject: 'Vendor comparison' })
  expect(describeToolActivity('artifact_screenshot', { artifact: 'vendor-comparison' })).toMatchObject({ family: 'artifact', doneVerb: 'Checked artifact', subject: 'vendor-comparison' })
  expect(describeToolActivity('artifact_rename', { artifact: 'art_1a2b3c', label: 'Vendors' }, { ok: true, id: 'art_1a2b3c', label: 'Vendors' })).toMatchObject({ doneVerb: 'Renamed artifact', subject: 'Vendors' })
  expect(describeToolActivity('artifact_changes', { artifact: 'art_1a2b3c' })).toMatchObject({ family: 'artifact', doneVerb: 'Read changes to artifact' })
  expect(describeToolActivity('artifact_list')).toMatchObject({ family: 'artifact', doneVerb: 'Listed artifacts', subject: '' })
})

// -----------------------------------------------------------------------------
// Extensions REQ-011.6: the install card and the item link card stand alone.
// -----------------------------------------------------------------------------
const addResult = (requestId: string, newVersion: number) => JSON.stringify({ status: 'pending', extension: { id: 'sticky-board', name: 'Sticky Board', icon: 'note' }, installedVersion: newVersion === 1 ? null : newVersion - 1, newVersion, access: [], accessEntries: [], moreAccess: [], requestId })
const extensionTool = (id: string, name: string, result = '{}'): ToolMessage => ({ type: 'tool', id, toolCallId: id, name, args: {}, status: 'success', result })

test('T-U-032 extension_add and extension_open break the work run', () => {
  expect(RUN_BREAKING_TOOLS.has('extension_add')).toBe(true)
  expect(RUN_BREAKING_TOOLS.has('extension_open')).toBe(true)
  expect(RUN_BREAKING_TOOLS.has('data_new')).toBe(true)
  for (const name of ['extension_list', 'extension_describe', 'extension_reload', 'extension_screenshot', 'extension_logs', 'data_add', 'data_set', 'data_join']) expect(RUN_BREAKING_TOOLS.has(name), name).toBe(false)
  const messages: CodingMessage[] = [tool('a', '', 'bash'), tool('b', '', 'bash'), extensionTool('add', 'extension_add', addResult('req-1', 1)),
    tool('c', '', 'bash'), tool('d', '', 'bash'), extensionTool('open', 'extension_open'), tool('e', '', 'bash'), tool('f', '', 'bash')]
  expect(shape(messages)).toStrictEqual([['a', 'b'], 'add', ['c', 'd'], 'open', ['e', 'f']])
})

test('T-U-032 a later card for the same extension does not collapse an earlier one', () => {
  const messages: CodingMessage[] = [extensionTool('add-1', 'extension_add', addResult('req-1', 1)), tool('a', '', 'bash'), tool('b', '', 'bash'),
    extensionTool('add-2', 'extension_add', addResult('req-2', 2)), extensionTool('add-3', 'extension_add', addResult('req-3', 3))]
  expect(shape(messages)).toStrictEqual(['add-1', ['a', 'b'], 'add-2', 'add-3'])
})

test('T-U-032 the card is rebuilt from the persisted result plus the live registry', async () => {
  const { installCardResult, installCardView } = await import('./extensionInstallCardState')
  // What a reloaded chat holds: the stored result text, nothing else.
  const stored = extensionTool('add', 'extension_add', addResult('req-1', 4))
  const result = installCardResult(stored)
  expect(result).toMatchObject({ status: 'pending', extension: { id: 'sticky-board', name: 'Sticky Board', icon: 'note' }, installedVersion: 3, newVersion: 4, requestId: 'req-1' })
  const view = { id: 'sticky-board', state: 'ready', removed: false, version: 4 } as never
  const approval = (state: string) => ({ requestId: 'req-1', kind: 'replace', installedVersion: 3, newVersion: 4, accessEntries: [], state }) as never
  expect(installCardView(result!, approval('pending'), view, true)).toMatchObject({ state: 'replace', installedVersion: 3, version: 4, requestId: 'req-1' })
  expect(installCardView(result!, approval('approved'), view, true).state).toBe('ready')
  expect(installCardView(result!, approval('approved'), { ...(view as object), removed: true } as never, true).state).toBe('removed')
  expect(installCardView(result!, approval('declined'), undefined, true)).toMatchObject({ state: 'not-installed', requestId: 'req-1' })
  // Before the registry has loaded, nothing can be pressed.
  expect(installCardView(result!, undefined, undefined, false)).toMatchObject({ state: 'checking' })
  expect(installCardView(result!, undefined, undefined, false).requestId).toBeUndefined()
  expect(installCardResult({ ...stored, result: 'not a result' })).toBeNull()
})
