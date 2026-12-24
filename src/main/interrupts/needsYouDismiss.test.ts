// Test Plan: panel-consistency §4.3.2
import { afterEach, expect, vi, test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterruptStore } from './interruptStore'
import { dismissNeedsYou } from './needsYouDismiss'
const dirs: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dismiss-')); dirs.push(dir)
  const store = createInterruptStore({ userData: dir, now: () => 100 })
  const create = (panel = 'one') => store.create({ actor: { id: 'actor', displayName: 'Agent', kind: 'agent', color: '#123' }, workspaceId: 'ws', askerPanelId: panel, source: 'cate-ask', reason: 'disambiguate-input', payload: { questions: [{ text: 'Ready?' }] } })
  return { store, create, dir }
}
test('T-U-021 T-U-022 snapshots all pending including merged askers and preserves future and resolved requests', () => {
  const { store, create } = fixture()
  const first = create(), second = create(), other = create('other'), resolved = create(); store.clear(resolved.id)
  let arrived: string | undefined
  store.subscribe((_, event) => { if (event === 'updated' && !arrived) { arrived = 'creating'; arrived = create().id } })
  const clear = vi.fn(() => expect(store.get(second.id)?.seenAt).toBe(100))
  expect(dismissNeedsYou(store, r => r.askerPanelId === 'one', clear)).toStrictEqual({ seen: [first.id, second.id], failed: [] })
  expect(clear).toHaveBeenCalledExactlyOnceWith()
  for (const id of [first.id, second.id]) expect(store.get(id)).toMatchObject({ state: 'pending', seenAt: 100 })
  expect(store.get(other.id)?.seenAt).toBeUndefined(); expect(store.get(arrived!)?.seenAt).toBeUndefined(); expect(store.get(arrived!)?.mergedInto).toBeUndefined(); expect(store.get(resolved.id)?.seenAt).toBeUndefined()
  store.dispose()
})
test('T-U-023 T-U-028 write failure preserves the failed alert and never clears the question', () => {
  const { store, create } = fixture(); const first = create(), second = create()
  const mark = store.markSeen; vi.spyOn(store, 'markSeen').mockImplementation(id => { if (id === second.id) throw new Error('disk full'); mark(id) })
  const clear = vi.fn()
  expect(dismissNeedsYou(store, () => true, clear)).toStrictEqual({ seen: [first.id], failed: [second.id] })
  expect(clear).not.toHaveBeenCalled(); expect(store.get(second.id)?.seenAt).toBeUndefined(); store.dispose()
})
