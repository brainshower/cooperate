// Test Plan: phase-5-multi-agent-research §4.3
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { createInterruptStore, type InterruptStore } from './interruptStore'
import { createDeferral, NOTIFICATION_DEFERRAL_MS } from './deferral'
import { makeTestTemp } from '../../test/testTempFolder'

let dir: string
let store: InterruptStore
const actor = { id: 'worker', displayName: 'Worker', kind: 'agent' as const, color: '#123456' }
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  dir = makeTestTemp('deferral-')
  store = createInterruptStore({ userData: dir, validateAcquire: () => ({ surfaceId: 'panel', site: 'example.com' }) })
})
afterEach(() => { store.dispose(); vi.useRealTimers(); fs.rmSync(dir, { recursive: true, force: true }) })

test('T-U-5.3.08 holds active banners until a workspace breakpoint or exactly seven minutes; rows surface immediately', () => {
  const deliver = vi.fn()
  const queue = createDeferral({ get: store.get, deliver, held: store.setDeferredUntil })
  const first = store.create({ actor, workspaceId: 'w', source: 'cate-ask', payload: { message: 'First?' } })
  queue.enqueue(first, true)
  expect(store.get(first.id)).toMatchObject({ firstSurfacedAt: Date.now(), deferredUntil: Date.now() + NOTIFICATION_DEFERRAL_MS })
  expect(store.listPending()).toHaveLength(1)
  queue.breakpoint('other'); expect(deliver).not.toHaveBeenCalled()
  queue.breakpoint('w'); queue.breakpoint('w')
  expect(deliver).toHaveBeenCalledTimes(1)
  const second = store.create({ actor, workspaceId: 'w', source: 'cate-ask', payload: { message: 'Second?' } })
  queue.enqueue(second, true)
  vi.advanceTimersByTime(NOTIFICATION_DEFERRAL_MS - 1); expect(deliver).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(1); expect(deliver).toHaveBeenCalledTimes(2)
  queue.breakpoint('w'); expect(deliver).toHaveBeenCalledTimes(2)
  queue.dispose()
})

test('T-U-5.3.08 bypasses timeSensitive and unfocused records, never delivers passive, merged, suppressed or resolved records', () => {
  const deliver = vi.fn()
  const queue = createDeferral({ get: store.get, deliver, held: store.setDeferredUntil })
  const ask = (message: string) => store.create({ actor, workspaceId: 'w', source: 'cate-ask', payload: { message } })
  queue.enqueue(ask('Unfocused'), false)
  const acquire = store.create({ actor, workspaceId: 'w', source: 'cate-ask', reason: 'acquire', surfaceId: 'panel', payload: { message: 'Login' } })
  queue.enqueue(acquire, true)
  const passive = store.create({ actor, workspaceId: 'w', source: 'notify', reason: 'inform', payload: { message: 'FYI' } })
  queue.enqueue(passive, true)
  const merged = store.create({ actor, workspaceId: 'w', source: 'cate-ask', payload: { message: 'Merged child' }, mergedInto: acquire.id })
  queue.enqueue(merged, true)
  const suppressed = store.create({ actor, workspaceId: 'w', source: 'cate-ask', payload: { message: 'Suppressed pending record' }, suppressed: true })
  queue.enqueue(suppressed, true)
  expect(merged.state).toBe('pending')
  expect(suppressed.state).toBe('pending')
  const resolved = ask('Resolved while held')
  queue.enqueue(resolved, true); store.resolve(resolved.id, 'accept')
  const cancelled = ask('Cancelled while held')
  queue.enqueue(cancelled, true); queue.cancel(cancelled.id)
  vi.advanceTimersByTime(NOTIFICATION_DEFERRAL_MS)
  queue.breakpoint('w')
  expect(deliver.mock.calls.map(([r]) => r.id)).toStrictEqual([expect.any(String), acquire.id])
  expect(deliver).toHaveBeenCalledTimes(2)
  queue.dispose()
})

test('T-U-5.3.08 exports one seven-minute constant and uses it for the deadline and timer (REQ-045)', () => {
  const sourceRoot = path.resolve(__dirname, '../..')
  const sourceFiles = (directory: string): string[] => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name)
    return entry.isDirectory() ? sourceFiles(full) : /\.tsx?$/.test(entry.name) && !entry.name.includes('.test.') ? [full] : []
  })
  const declarations = sourceFiles(sourceRoot).flatMap(file => {
    const source = fs.readFileSync(file, 'utf8')
    return [...source.matchAll(/export\s+const\s+NOTIFICATION_DEFERRAL_MS\b/g)].map(() => file)
  })
  expect(declarations).toStrictEqual([path.join(__dirname, 'deferral.ts')])
  expect(NOTIFICATION_DEFERRAL_MS).toBe(7 * 60 * 1000)
  const source = ts.createSourceFile('deferral.ts', fs.readFileSync(declarations[0], 'utf8'), ts.ScriptTarget.Latest, true)
  let timeoutUsesConstant = false
  let deadlineUsesConstant = false
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'setTimeout') {
      timeoutUsesConstant = node.arguments[1]?.getText(source) === 'NOTIFICATION_DEFERRAL_MS'
    }
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'deadline') {
      deadlineUsesConstant = node.initializer !== undefined && ts.isBinaryExpression(node.initializer)
        && node.initializer.operatorToken.kind === ts.SyntaxKind.PlusToken
        && node.initializer.right.getText(source) === 'NOTIFICATION_DEFERRAL_MS'
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  expect(timeoutUsesConstant).toBe(true)
  expect(deadlineUsesConstant).toBe(true)
})
