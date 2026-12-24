// A file read or write is counted by its kind, never its path (REQ-073 AC1).
// Test Plan: journal-improvements §3.1
import { expect, test } from 'vitest'
import { FILE_KINDS, fileKindOf } from './fileKinds'

const ws = '/synthetic/home/project'

test('T-U-24.3.16 a file is counted by its kind: CoOperate\'s own files by name or type, anything else as a workspace file', () => {
  expect(fileKindOf(`${ws}/.cooperate/session.json`)).toBe('session.json')
  expect(fileKindOf(`${ws}/.cooperate/session.json.bak`)).toBe('session.json')
  expect(fileKindOf(`${ws}/.cooperate/workspace.json`)).toBe('workspace.json')
  expect(fileKindOf(`${ws}/.cooperate/chats.json`)).toBe('chats.json')
  expect(fileKindOf(`${ws}/.cooperate/boards/todo-0000000001/k#000001-synthetic-card.card.md`)).toBe('board card')
  expect(fileKindOf(`${ws}/.cooperate/boards/todo-0000000001/board.yaml`)).toBe('board')
  expect(fileKindOf(`${ws}/.cooperate/boards/todo-0000000001/.history/2026-12-17.jsonl`)).toBe('board history')
  expect(fileKindOf(`${ws}/.cooperate/boards/registry.json`)).toBe('board')
  expect(fileKindOf(`${ws}/.cooperate/maps/synthetic-map/map.json`)).toBe('map')
  expect(fileKindOf(`${ws}/.cooperate/artifacts/synthetic/index.html`)).toBe('artifact')
  expect(fileKindOf(`${ws}/.cooperate/agent/sessions/synthetic/chat.jsonl`)).toBe('agent session')
  expect(fileKindOf(`${ws}/.cooperate/agent/settings.json`)).toBe('agent settings')
  expect(fileKindOf(`${ws}/.cooperate/extensions/synthetic/data.json`)).toBe('extension data')
  expect(fileKindOf(`${ws}/.cooperate/unknown-synthetic-name.json`)).toBe('project state file')
  expect(fileKindOf(`${ws}/notes/synthetic.md`)).toBe('workspace file')
  expect(fileKindOf('C:\\synthetic\\project\\.cooperate\\session.json')).toBe('session.json')
  expect(fileKindOf(undefined)).toBe('unknown')
  expect(fileKindOf(42)).toBe('unknown')
})

test('T-U-24.3.16 the kinds are a closed list, and none is a path', () => {
  const odd = ['/', '', '.cooperate', `${ws}/.cooperate/../../etc/passwd`, `${ws}/.cooperate/boards/x/y/z/secret-name.txt`, 'relative/name.md', `${ws}/.cooperate/${'a'.repeat(300)}.json`]
  for (const path of odd) {
    const kind = fileKindOf(path)
    expect(FILE_KINDS as readonly string[], path).toContain(kind)
    expect(kind).not.toMatch(/[/\\]/)
  }
  for (const kind of FILE_KINDS) expect(kind).not.toMatch(/[/\\]/)
})
