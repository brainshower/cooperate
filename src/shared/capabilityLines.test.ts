import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { capabilityLines } from './capabilityLines'

test.each([
  ['researcher', [false, true, true, false, true, false]],
  ['planner', [false, false, true, false, false, true]],
  ['writer', [true, false, true, true, false, false]],
])('T-U-017 %s external launch capabilities match compatibility tools', (role, allowed) => {
  const source = readFileSync(new URL(`../agent/profile/agents/${role}.md`, import.meta.url), 'utf8')
  const tools = source.match(/^externalSpawnTools: (.*)$/m)![1].split(', ')
  expect(capabilityLines(tools, ['spawn']).map(line => line.allowed)).toStrictEqual(allowed)
})
test('T-U-018 actual tools and spawn grant are required; unknown tools are ignored', () => {
  expect(capabilityLines(['map_read', 'map_search', 'map_changes', 'spawn_agent', 'unknown'], []).every(line => !line.allowed)).toBe(true)
  expect(capabilityLines(['edit', 'map_apply'], []).map(line => line.allowed)).toStrictEqual([true, false, false, true, false, false])
})

test.each(['multi_edit', 'multiedit', 'multiEdit', 'MultiEdit', 'str_replace', 'str_replace_based_edit_tool', 'str_replace_editor', 'edit_file', 'editFile'])('T-U-017 %s grants file editing', tool => {
  expect(capabilityLines([tool], [])[0]).toStrictEqual({ key: 'files', label: 'Edits files', allowed: true })
})
test('T-U-018 runtime launch tools win over changed role-file tools', () => {
  const changedRole = readFileSync(new URL('../agent/profile/agents/researcher.md', import.meta.url), 'utf8').match(/^externalSpawnTools: (.*)$/m)![1].split(', ')
  const launched = ['edit', 'map_apply', 'unknown']
  expect(capabilityLines(changedRole, []).map(line => line.allowed)).not.toStrictEqual(capabilityLines(launched, []).map(line => line.allowed))
  expect(capabilityLines(launched, []).map(line => line.label)).toStrictEqual(['Edits files', "Can't use the browser", "Can't change boards", 'Changes maps', "Can't ask you", "Can't start sub-agents"])
})

test('T-U-019 an actor without a role has no Role section or capability rows', async () => {
  const React = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { OwnerCard } = await import('../renderer/panelHeader/OwnerCard')
  const { actors, board } = await import('../renderer/kanban/fixtures.test-support')
  const markup = renderToStaticMarkup(React.createElement(OwnerCard, {
    data: { actors, presentation: { dot: actors[1] }, owner: actors[1].id, creator: actors[0].id, createdAt: board.created_at, participants: [], worked: [], visibility: 'private', history: [] },
    onClose: () => {}, trigger: null,
  }))
  expect(markup).not.toContain('data-owner-section="Role"')
  expect(markup).not.toContain('data-capability-line')
})

test('native capabilities reflect inherited tools while delegation still requires a grant', () => {
  const tools = ['edit', 'browser_open', 'board_move', 'map_apply', 'ask_user', 'spawn_agent']
  expect(capabilityLines(tools, []).map(line => line.allowed)).toStrictEqual([true, true, true, true, true, false])
  expect(capabilityLines(tools, ['spawn']).map(line => line.allowed)).toStrictEqual([true, true, true, true, true, true])
})
