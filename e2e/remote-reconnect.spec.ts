// Remote Connection — a dropped connection comes back on its own, and stops at "Can't reach" when sign-in is refused — Phase 23, sub-phase 1 (REQ-004, REQ-005, REQ-006)
// Test Plan: remote-connection §4.3.1, §4.3.2
// One app per test (fixtures/remote-connection.ts: a fresh profile and home), with one
// workspace connected to the E2E loopback server (`e2e@cate-e2e-loopback`). The drop and
// the failing attempts come from the main E2E hook (`runtimeE2eFault`, CATE_E2E=1 only):
// `drop` kills the live connection's server program, `failNext` makes the next attempts
// fail the way OpenSSH reports a refused connection or a refused sign-in. The schedule is
// the real one (2 s first, then 4 s, …), so these tests take a few seconds of real time.
// The card is Build Spec §C-1.
import { test, expect } from '@playwright/test'
import { card, chatRow, connectLoopback, fill, launchRemoteFixture, SERVER_LABEL, text, type RemoteFixture } from './fixtures/remote-connection'

let f: RemoteFixture
let workspaceId = ''
let runtimeId = ''

test.beforeEach(async () => {
  f = await launchRemoteFixture()
  const root = f.serverFolder([{ id: 'chat-a', title: 'Release plan' }, { id: 'chat-b', title: 'Bug triage' }])
  ;({ workspaceId, runtimeId } = await connectLoopback(f.page, root))
  await expect(chatRow(f.page, 'chat-a')).toBeVisible({ timeout: 5_000 })
})

test.afterEach(async () => {
  await f?.close()
})

/** The number of seconds the reconnecting card's countdown shows. */
async function countdown(explanation: ReturnType<typeof card>): Promise<number> {
  // NaN while it reads "Trying now…", so a poll reads again.
  return Number(/(\d+) seconds?\./.exec(await explanation.innerText())?.[1])
}
/** The reconnecting line, "The connection dropped at <time>. Next try in <seconds> seconds.", as a pattern. */
const escape = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const reconnectingLine = (seconds: string) => new RegExp(`^${text.card.reconnectingBody_other
  .split(/(\{\{\w+\}\})/).map(part => part === '{{time}}' ? '.+' : part === '{{count}}' ? seconds : escape(part)).join('')}$`)

test('T-E-23.1.05 a dropped connection shows "Reconnecting to this server…" with a countdown, then comes back without a click and the chat list is still there', async () => {
  test.setTimeout(90_000)
  // The first try (after 2 s) finds the server refusing connections, a failure that
  // keeps trying (REQ-006 AC2); the next wait (4 s) is long enough to watch it count down.
  expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'failNext', runtimeId: id, as: 'unreachable', count: 1 }), runtimeId)).toEqual({ ok: true })

  await test.step('the connection drops: the card says it is reconnecting, with the time and a countdown', async () => {
    expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })
    const reconnecting = card(f.page, 'reconnecting')
    await expect(reconnecting.locator('[data-card-title]')).toHaveText(fill(text.card.reconnecting))
    await expect(reconnecting.locator('[data-card-label]')).toHaveText(SERVER_LABEL)
    await expect(reconnecting.getByRole('button')).toHaveText([text.card.reconnectNow])
    // The second wait: "Next try in 4 seconds." (or 3, once a second has gone by).
    const explanation = reconnecting.locator('[data-card-explanation]')
    await expect(explanation).toHaveText(reconnectingLine('[34]'), { timeout: 10_000 })
    const first = await countdown(explanation)
    await expect.poll(() => countdown(explanation), { timeout: 3_000, message: 'the countdown goes down' }).toBeLessThan(first)
  })

  await test.step('the next try reaches the server: the card goes away with no click', async () => {
    await expect(card(f.page)).toHaveCount(0, { timeout: 30_000 })
    expect(await f.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId)).toBe('connected')
    await expect(chatRow(f.page, 'chat-a')).toContainText('Release plan')
    await expect(chatRow(f.page, 'chat-b')).toContainText('Bug triage')
  })
})

test('T-E-23.1.06 after a drop, a refused sign-in stops at "Can\'t reach this server", saying the server didn\'t accept this computer\'s sign-in, with Sign in again and Retry, and no countdown', async () => {
  test.setTimeout(90_000)
  // Every attempt from now on is refused at sign-in, as OpenSSH reports it.
  expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'failNext', runtimeId: id, as: 'authFailed' }), runtimeId)).toEqual({ ok: true })
  expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })

  // It tries once (reconnecting first), then stops.
  await expect(card(f.page, 'reconnecting')).toBeVisible()
  // The card's sign-in refused state (Remote Works Like Local REQ-030 AC2; Build Spec C-46):
  // S2's words in place of the reason row, Sign in again first, no Edit.
  const unreachable = card(f.page, 'signInRefused')
  await expect(unreachable.locator('[data-card-title]')).toHaveText(text.card.unreachable, { timeout: 15_000 })
  await expect(unreachable.locator('[data-card-label]')).toHaveText(SERVER_LABEL)
  await expect(unreachable.locator('[data-card-explanation]')).toHaveText(fill(text.card.signInRefusedBody, { label: SERVER_LABEL }))
  await expect(unreachable.getByRole('button')).toHaveText([text.card.signInAgain, text.card.retry])
  await expect(unreachable).not.toContainText(/Next try in/)

  // It stays stopped. With sign-in allowed again, a schedule still running would
  // reconnect on its next try (4 s later) and the card would go away.
  expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'clear', runtimeId: id }), runtimeId)).toEqual({ ok: true })
  // eslint-disable-next-line playwright/no-wait-for-timeout -- proving nothing happens: no signal exists for an attempt that must not start
  await f.page.waitForTimeout(6_000)
  await expect(card(f.page, 'signInRefused')).toBeVisible()
  expect(await f.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId)).toBe('unreachable')
})
