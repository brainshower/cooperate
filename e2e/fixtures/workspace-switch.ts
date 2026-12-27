// Moving between workspaces when a window holds one (One Workspace per Window REQ-001):
// `openInstead` closes the window's workspace and opens another in its place, and
// `openInNewWindow` opens a folder in a window of its own, both answering the trust
// question when it is asked. The picker's own gestures are in workspace-chooser.ts.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { E2E_TIMEOUT_30000_MS } from './timeouts'

const trustButton = (page: Page) => page.getByTestId('workspace-trust-open')

/** Resolves with `opening`, answering "Trust and open" if the app asks before it settles. */
async function trustIfAsked<T>(page: Page, opening: Promise<T>): Promise<T> {
  const settled = opening.then(() => false, () => false)
  const asked = trustButton(page).waitFor({ timeout: E2E_TIMEOUT_30000_MS }).then(() => true, () => false)
  if (await Promise.race([settled, asked])) await trustButton(page).click()
  return opening
}

/** Close the window's workspace, its layout saved, and open the folder `root` in the same
 *  window. Pass the `id` it had before to come back to a workspace opened (and trusted)
 *  earlier; a new folder goes through the app's trust question. Returns its id. */
export async function openInstead(page: Page, root: string, workspace: { id?: string; name?: string } = {}): Promise<string> {
  return test.step('close this workspace and open another in its place', async () => {
    const id = await trustIfAsked(page, page.evaluate(async ({ root, id, name }) => {
      const harness = window.__cateE2E!
      await harness.closeWorkspace()
      const added = harness.addWorkspace(name, id && root, id)
      await harness.selectWorkspace(added)
      if (!id && !await harness.setWorkspaceRoot(root)) throw new Error(`Workspace did not open: ${root}`)
      return added
    }, { root, ...workspace }))
    await expect.poll(() => page.evaluate(() => {
      const harness = window.__cateE2E!
      return harness.workspaceList().find(item => item.id === harness.selectedWorkspaceId())?.rootPath
    })).toBe(root)
    return id
  }, { box: true })
}

/** Open the folder `root` in a window of its own, as opening a folder does while this window
 *  has a workspace. Returns that window once its workspace is showing. */
export async function openInNewWindow(app: ElectronApplication, from: Page, root: string): Promise<Page> {
  return test.step('open another workspace in a window of its own', async () => {
    const opened = app.waitForEvent('window', { predicate: page => page.url().includes('type=main') })
    const { newWindows, failures } = await from.evaluate(rootPath => window.electronAPI.workspacesOpen({
      entries: [{ kind: 'history', rootPath }], target: 'new-window',
    }), root)
    expect(failures).toStrictEqual([])
    expect(newWindows).toBe(1)
    const page = await opened
    const showing = page.waitForFunction(rootPath => {
      const harness = window.__cateE2E
      return harness?.ready === true && harness.workspaceList().find(item => item.id === harness.selectedWorkspaceId())?.rootPath === rootPath
    }, root, { timeout: E2E_TIMEOUT_30000_MS })
    await trustIfAsked(page, showing)
    return page
  }, { box: true })
}
