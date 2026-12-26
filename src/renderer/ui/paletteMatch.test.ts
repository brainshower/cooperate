// Command palette — prefix matching, spelling, ranking and related families
// Test Plan: hotkey-review §4.3
import { expect, test } from 'vitest'
import { matchCommands, paletteFamilies, recentCommands, rememberCommand } from './paletteMatch'

const examples = ['New Terminal', 'Zoom to Fit All Windows', 'New Agent Chat', 'Show or Hide Files', 'Bigger Interface']
  .map(title => ({ id: title, title, aliases: title === 'Bigger Interface' ? 'text size' : '' }))
const find = (query: string) => matchCommands(examples, query, []).map(item => item.title)

// Requirement: REQ-016 AC1. Each prefix shall match any word in any order.
test.each([['term',0], ['fit zoom',1], ['zoom fit',1], ['new chat',2], ['chat new',2], ['files',3], ['text size',4]] as const)(
  'T-U-27C.2.01 matches the prefixes in %s', (query, index) => {
    expect(find(query)).toStrictEqual([examples[index].title])
  })

// Requirement: REQ-016 AC1. A substring inside a word shall be ignored.
test('T-U-27C.2.02 does not match inside a word', () => {
  expect(find('ile')).toStrictEqual([])
  expect(find('erminal')).toStrictEqual([])
})

// Requirement: REQ-016 AC1. Unmatched words shall exclude the command.
test('T-U-27C.2.03 requires every word even when others match', () => {
  expect(find('chat zzz new')).toStrictEqual([])
  expect(find('chat new')).toStrictEqual(['New Agent Chat'])
})

// Requirement: REQ-016 AC4. Long prefixes shall allow a single edit.
test('T-U-27C.2.04 one insertion, deletion, substitution or swap in five or more letters', () => {
  const inputs = ['termminal', 'termnal', 'texminal', 'temrinal', 'temri']
  expect(inputs.map(query => find(query))).toStrictEqual(inputs.map(() => ['New Terminal']))
  expect(find('temrinalx')).toStrictEqual([])
  expect(find('temr')).toStrictEqual([])
})

// Requirement: REQ-017 AC1. Direct first-word matches shall precede later words, aliases and spelling corrections.
test('T-U-27C.3.01 ranks equally recent labels by match quality', () => {
  const rows = ['Tools', 'Temrinal', 'Open Terminal', 'Terminal Window'].map(title => ({ title, id: title, aliases: 'terminal' }))
  const results = matchCommands(rows, 'terminal', []).map(item => item.title)
  expect(results.slice(0,2)).toStrictEqual(['Terminal Window', 'Open Terminal'])
  expect(results.indexOf('Temrinal')).toBeGreaterThan(results.indexOf('Open Terminal'))
  expect(results.indexOf('Tools')).toBeGreaterThan(results.indexOf('Open Terminal'))
})

// Requirement: REQ-017 AC2. Equal scores shall use recent commands then stable catalogue order.
test('T-U-27C.3.02 keeps the same ties through subsequent keystrokes', () => {
  const rows = ['New Terminal','New Browser','New Document'].map(title => ({ title, id: title }))
  const inputs = ['n','ne','new']
  expect(inputs.map(prefix => matchCommands(rows, prefix, ['New Browser']))).toStrictEqual(inputs.map(() => [rows[1],rows[0],rows[2]]))
})

// Requirement: REQ-017 AC3. Empty queries shall lead with up to five distinct recent actions.
test('T-U-27C.3.03 limits recent actions and restores the remaining order', () => {
  const rows = 'abcdefg'.split('').map(id => ({ id, title: id }))
  const values = new Map<string,string>()
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
  for (const id of 'abcdefc') rememberCommand(id, storage)
  expect(recentCommands(storage)).toStrictEqual(['c','f','e','d','b'])
  expect(matchCommands(rows, '', recentCommands(storage)).map(c => c.id)).toStrictEqual(['c','f','e','d','b','a','g'])
})

// Requirement: REQ-017 AC4. Recents shall persist only in the current device's storage.
test('T-U-27C.3.04 stores only command IDs locally and tolerates unavailable storage', () => {
  const values = new Map<string,string>()
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
  rememberCommand('toggleSidebar', storage)
  expect([...values.values()]).toStrictEqual(['["toggleSidebar"]'])
  expect(recentCommands({ getItem: () => null })).toStrictEqual([])
  expect(recentCommands({ getItem: () => 'broken' })).toStrictEqual([])
})

// Requirement: REQ-018 AC1. Commands shall belong to at most one family.
test('T-U-27C.4.01 families include zoom and arrangements without duplicate membership', () => {
  const commands = Object.values(paletteFamilies).flat()
  expect(commands).toContain('zoomToPointer')
  expect(commands).toContain('fitToContents')
  expect(commands).not.toContain('fitSection')
  expect(new Set(commands).size).toBe(commands.length)
})
