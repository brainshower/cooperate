import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, vi, test } from 'vitest'
import observe, { directFilePath, FILE_OBSERVATION_STATUS_KEY } from './index'
import { makeTestTemp } from '../../../test/testTempFolder'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }) })

test('samples direct file existence before execution and emits only private metadata', async () => {
  const root = makeTestTemp('file-hook-'); roots.push(root)
  const existing = path.join(root, 'existing.md')
  fs.writeFileSync(existing, 'sensitive content')
  const handlers = new Map<string, (event: unknown, context: unknown) => unknown>()
  observe({ on: (event: string, handler: (event: unknown, context: unknown) => unknown) => { handlers.set(event, handler) } } as never)
  const setStatus = vi.fn()
  const context = { cwd: root, ui: { setStatus } }
  handlers.get('tool_call')!({ toolCallId: 'first', toolName: 'write', input: { path: 'created.md', content: 'do not expose' } }, context)
  fs.writeFileSync(path.join(root, 'created.md'), 'do not expose')
  handlers.get('tool_call')!({ toolCallId: 'second', toolName: 'edit', input: { path: 'existing.md', edits: [] } }, context)
  expect(setStatus).toHaveBeenCalledTimes(2)
  expect(setStatus.mock.calls.map(([key, value]) => [key, JSON.parse(value)])).toStrictEqual([
    [FILE_OBSERVATION_STATUS_KEY, { toolCallId: 'first', toolName: 'write', path: path.join(root, 'created.md'), existed: false }],
    [FILE_OBSERVATION_STATUS_KEY, { toolCallId: 'second', toolName: 'edit', path: existing, existed: true }],
  ])
  expect(JSON.stringify(setStatus.mock.calls)).not.toContain('do not expose')
  expect(directFilePath('@~/note.md', root)).toBe(path.join(os.homedir(), 'note.md'))
  const quoteVariant = path.join(root, 'writer\u2019s note.md')
  fs.writeFileSync(quoteVariant, 'variant')
  expect(directFilePath("writer's note.md", root, 'read')).toBe(quoteVariant)
})
