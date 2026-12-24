// Test Plans: external-tools §4.1.2, optimization-capture §4.2.12
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ToolRecord } from '../../shared/externalTools/types'
import { createToolStore } from './toolStore'
import { exceptionRecord } from '../journal/errorRecord'

vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))

const record: ToolRecord = {
  id: 'sample', name: 'Sample', kind: 'web', url: 'http://127.0.0.1:5000/mcp',
  headers: { Authorization: { secret: true, value: 'private-value' }, Accept: { secret: false, value: 'application/json' } },
  enabled: true, signIn: 'key', actions: {},
}

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'external-tools-'))
  file = path.join(dir, 'external-tools.json')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

test('T-U-21a.1.02 round-trips tool records without persisting a value marked as secret', () => {
  createToolStore(dir).save(record)
  expect(fs.readFileSync(file, 'utf8')).not.toContain('private-value')
  expect(createToolStore(dir).get('sample')).toStrictEqual({
    ...record, headers: { Authorization: { secret: true }, Accept: { secret: false, value: 'application/json' } },
  })
})

test('T-U-21a.1.03 starts empty and backs up a corrupt file', () => {
  expect(createToolStore(dir).list()).toStrictEqual([])
  fs.writeFileSync(file, '{"version":1,')
  expect(createToolStore(dir).list()).toStrictEqual([])
  const backup = fs.readdirSync(dir).find(name => name.startsWith('external-tools.json.corrupt-'))
  expect(backup).toBeDefined()
  expect(fs.readFileSync(path.join(dir, backup!), 'utf8')).toBe('{"version":1,')
})

test('T-U-21a.1.04 preserves unknown hand-edited fields when saving a tool', () => {
  fs.writeFileSync(file, JSON.stringify({
    version: 1, notes: 'my notes', tools: [{ ...record, notes: 'tool notes' }],
  }))
  const store = createToolStore(dir)
  expect(store.get('sample')).not.toHaveProperty('notes')
  store.save({ ...record, enabled: false })
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
    notes: 'my notes', tools: [{ notes: 'tool notes', enabled: false }],
  })
})

test('keeps its current state when an atomic write fails', () => {
  const store = createToolStore(dir)
  store.save(record)
  fs.unlinkSync(file)
  fs.mkdirSync(file)
  expect(() => store.save({ ...record, enabled: false })).toThrow()
  expect(store.get('sample')?.enabled).toBe(true)
})

test('T-U-24.1.56 keeps the file system failure as the cause when the tool list cannot be saved', () => {
  const unwritable = path.join(dir, 'blocker')
  fs.writeFileSync(unwritable, '')
  const failure = (() => { try { createToolStore(unwritable).save(record) } catch (error) { return error } })()
  expect(failure).toBeInstanceOf(Error)
  expect(exceptionRecord(failure).causes?.[0]).toMatchObject({ code: expect.stringMatching(/^E[A-Z]+$/) })
})
