// Remote Connection — the chat list after connect and after a reload, the trust prompt, Remove and Set up — Phase 23, sub-phase 1 (REQ-001, REQ-002, REQ-003, REQ-004, REQ-007)
// Test Plan: remote-connection §4.1, §4.2, §4.3.3
// One app per test (fixtures/remote-connection.ts: a fresh profile and home), connecting
// workspaces to the E2E loopback server (`e2e@cate-e2e-loopback`): the app's own connect
// path and server program, with only the transport not SSH. Server folders are temp
// folders seeded with a chat list before connecting. The Server section is in the
// workspace switcher (the workspace name in the nav), Build Spec §C-3; Remove's
// confirmation is the app's ConfirmDialog (§C-4); the card is Build Spec §C-1.
import { currentWorkspaceButton } from './fixtures/switcher-app'
import { test, expect } from '@playwright/test'
import { BRAND } from '../src/shared/brand'
import { card, chatRow, connectLoopback, fill, launchRemoteFixture, SERVER_LABEL, startConnect, text, type RemoteFixture } from './fixtures/remote-connection'

let f: RemoteFixture

test.beforeEach(async () => {
  f = await launchRemoteFixture()
})

test.afterEach(async () => {
  await f?.close()
})

test('T-E-23.1.01 the sidebar lists a server\'s saved chats within 5 s of each of three connects, and a server with no chat list shows "No chats yet"', async () => {
  test.setTimeout(180_000)
  // Three connects in a row (REQ-001 AC1), each a new workspace on a folder with two saved chats.
  for (const n of [1, 2, 3]) {
    await test.step(`connect ${n}: both saved chats are listed`, async () => {
      const root = f.serverFolder([{ id: `chat-${n}-a`, title: `Plan ${n}` }, { id: `chat-${n}-b`, title: `Review ${n}` }])
      await connectLoopback(f.page, root)
      await expect(chatRow(f.page, `chat-${n}-a`)).toContainText(`Plan ${n}`, { timeout: 5_000 })
      await expect(chatRow(f.page, `chat-${n}-b`)).toContainText(`Review ${n}`, { timeout: 5_000 })
    })
  }

  await test.step('a server folder with no chat list shows the empty state, not "Loading chats…"', async () => {
    await connectLoopback(f.page, f.serverFolder())
    await expect(f.page.locator('[data-nav-chats-empty]')).toHaveText(text.nav.noChats, { timeout: 5_000 })
    await expect(f.page.locator('[data-nav-chats-loading]')).toHaveCount(0)
    await expect(f.page.locator('[data-nav-chats] [data-chat-row]')).toHaveCount(0)
  })
})

test('T-E-23.1.02 a reload while the server is connected shows the workspace connected within 3 s, with no connection card, and its chats listed', async () => {
  const root = f.serverFolder([{ id: 'chat-a', title: 'Release plan' }, { id: 'chat-b', title: 'Bug triage' }])
  const { workspaceId } = await connectLoopback(f.page, root)
  await expect(chatRow(f.page, 'chat-a')).toBeVisible()
  // The workspace's layout is saved (autosave, kept with the history) before the
  // reload, as it is for anyone who has been using it for a moment: a reload restores from there.
  const rootPath = await f.page.evaluate(id => window.__cateE2E!.workspaceList().find(item => item.id === id)!.rootPath, workspaceId)
  await expect.poll(async () => (await f.page.evaluate(root => window.electronAPI.workspaceReopenInfo([root]), rootPath)).servers.filter(server => !!server.snapshot).map(server => server.rootPath), { timeout: 30_000 }).toContain(rootPath)

  // Every card the reloaded page ever mounts is recorded from its first script on,
  // so a card shown for a moment and then removed still counts.
  await f.page.addInitScript(() => {
    const seen: string[] = []
    ;(window as unknown as { __cardsSeen: string[] }).__cardsSeen = seen
    new MutationObserver(() => {
      for (const node of document.querySelectorAll<HTMLElement>('[data-runtime-card]')) seen.push(node.dataset.runtimeCard ?? '')
    }).observe(document, { childList: true, subtree: true })
  })
  // Force Reload (⌘⇧R) is the window's reloadIgnoringCache. The clock starts at the reload.
  const loaded = f.page.waitForEvent('domcontentloaded')
  const reloadedAt = Date.now()
  await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reloadIgnoringCache())
  await loaded

  await expect(chatRow(f.page, 'chat-a')).toContainText('Release plan', { timeout: 3_000 })
  await expect(chatRow(f.page, 'chat-b')).toContainText('Bug triage', { timeout: 3_000 })
  expect(Date.now() - reloadedAt).toBeLessThan(3_000)
  expect(await f.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId)).toBe('connected')
  await expect(card(f.page)).toHaveCount(0)
  expect(await f.page.evaluate(() => (window as unknown as { __cardsSeen: string[] }).__cardsSeen)).toEqual([])
})

test('T-E-23.1.03 the trust prompt for a server folder shows the server as entered and the folder\'s path, and no internal address', async () => {
  const root = f.serverFolder([{ id: 'chat-a', title: 'Release plan' }])
  const connecting = startConnect(f.page, root)

  const prompt = f.page.getByRole('dialog').filter({ hasText: text.trust.title })
  await expect(prompt).toBeVisible({ timeout: 15_000 })
  await expect(prompt.locator('[data-trust-server]')).toHaveText(SERVER_LABEL)
  await expect(prompt.locator('[data-trust-folder]')).toHaveText(root)
  await expect(prompt).toContainText(text.trust.bodyRemote)
  await expect(prompt).not.toContainText(`${BRAND.pinned.runtimeLocatorScheme}://`)
  await expect(prompt).not.toContainText('srv_')

  // Trusting it opens the folder.
  await prompt.getByRole('button', { name: text.trust.trustAndOpen }).click()
  expect((await connecting).ok).toBe(true)
  await expect(chatRow(f.page, 'chat-a')).toBeVisible({ timeout: 5_000 })
})

test('T-E-23.1.04 Remove in the workspace menu\'s Server section, once confirmed, leaves the "isn\'t set up" card, and Set up connects again', {
  annotation: { type: 'requirement', description: 'REQ-007: When the user confirms server removal from the workspace menu, the app shall offer setup again.' },
}, async () => {
  test.setTimeout(120_000)
  const root = f.serverFolder([{ id: 'chat-a', title: 'Release plan' }])
  const { workspaceId } = await connectLoopback(f.page, root)
  // The copy this computer set up on the server.
  expect(f.serverCopies()).not.toHaveLength(0)

  await test.step('open the workspace menu: its Server section names the server and offers Remove', async () => {
    await currentWorkspaceButton(f.page).click({ button: 'right' })
    const section = f.page.getByTestId('workspace-menu-server')
    await expect(section.getByTestId('workspace-menu-server-heading')).toHaveText(`${text.server.heading} · ${SERVER_LABEL}`)
    await section.getByTestId('workspace-action-server-remove').click()
  })

  await test.step('confirm Remove', async () => {
    const confirm = f.page.getByRole('dialog').filter({ hasText: fill(text.server.removeTitle, { label: SERVER_LABEL }) })
    await expect(confirm).toContainText(fill(text.server.removeBody))
    await expect(confirm).toContainText(fill(text.server.removeBodyAfter))
    await confirm.getByRole('button', { name: text.server.removeConfirm, exact: true }).click()
  })

  await test.step('the card says it isn\'t set up, with Set up, and the copy is gone from the server', async () => {
    const missing = card(f.page, 'missing')
    await expect(missing.locator('[data-card-title]')).toHaveText(fill(text.card.missing), { timeout: 30_000 })
    await expect(missing.locator('[data-card-label]')).toHaveText(SERVER_LABEL)
    await expect(missing.locator('[data-card-explanation]')).toHaveText(fill(text.card.missingBody))
    await expect(missing.getByRole('button')).toHaveText([text.card.setUp])
    expect(f.serverCopies()).toEqual([])
  })

  await test.step('Set up connects again', async () => {
    await card(f.page, 'missing').getByRole('button', { name: text.card.setUp }).click()
    await expect(card(f.page)).toHaveCount(0, { timeout: 60_000 })
    expect(await f.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId)).toBe('connected')
    await expect(chatRow(f.page, 'chat-a')).toBeVisible({ timeout: 5_000 })
  })
})
