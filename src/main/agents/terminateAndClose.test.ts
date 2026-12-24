import { expect, vi, test } from 'vitest'
import { terminateAndClose } from './terminateAndClose'

function fixture() {
  const events: string[] = []
  const deps = {
    hosts: vi.fn(async () => ['larry']),
    check: vi.fn(async (_panel: string, _preflight: boolean): Promise<{ code: string; message: string } | undefined> => undefined),
    terminate: vi.fn(async () => { events.push('terminated'); return { ended: ['worker'], panelsKept: [], cardsReleased: [] } }),
    close: vi.fn(async () => { events.push('closed'); return { ok: true } }),
  }
  return { deps, events }
}
test('preflights then stops and closes, returning confirmed closure separately', async () => {
  const f = fixture()
  await expect(terminateAndClose(f.deps)).resolves.toMatchObject({ ended: ['worker'], panelsClosed: ['larry'], hostPanelsKept: [] })
  expect(f.events).toStrictEqual(['terminated', 'closed'])
  expect(f.deps.check.mock.calls).toStrictEqual([['larry', true], ['larry', false]])
})
test('refuses before stopping when the human owns the host', async () => {
  const f = fixture(); f.deps.check.mockResolvedValue({ code: 'panel-not-owned', message: 'Owned by human' })
  await expect(terminateAndClose(f.deps)).resolves.toMatchObject({ ok: false, code: 'panel-not-owned' })
  expect(f.deps.terminate).not.toHaveBeenCalled()
})
test('reports partial success if ownership changes after termination', async () => {
  const f = fixture(); f.deps.check.mockResolvedValueOnce(undefined).mockResolvedValue({ code: 'panel-not-owned', message: 'Transferred' })
  await expect(terminateAndClose(f.deps)).resolves.toMatchObject({ ended: ['worker'], panelsClosed: [], hostPanelsKept: [{ panelId: 'larry', reason: 'panel-not-owned' }] })
  expect(f.deps.close).not.toHaveBeenCalled()
})
test('does not equate canceled closure with success', async () => {
  const f = fixture(); f.deps.close.mockResolvedValue({ error: 'close-cancelled' } as never)
  await expect(terminateAndClose(f.deps)).resolves.toMatchObject({ panelsClosed: [], hostPanelsKept: [{ panelId: 'larry', reason: 'close-cancelled' }] })
})
test('closes an already-ended host and tolerates a previously removed panel', async () => {
  const f = fixture(); f.deps.terminate.mockResolvedValue({ ended: [], panelsKept: [], cardsReleased: [] })
  await expect(terminateAndClose(f.deps)).resolves.toMatchObject({ ended: [], panelsClosed: ['larry'] })
  f.deps.hosts.mockResolvedValue([])
  await expect(terminateAndClose(f.deps)).resolves.toMatchObject({ ended: [], panelsClosed: [] })
})
