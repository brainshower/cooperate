import type { Locator, Page } from 'playwright'

type WorkspacePage = Pick<Page, 'evaluate'> & {
  getByRole(...args: Parameters<Page['getByRole']>): Pick<Locator, 'click' | 'waitFor'>
}

/** Open a fixture workspace, accepting trust only when the app asks for it. */
export async function trustAndOpenWorkspace(page: WorkspacePage, folder: string): Promise<void> {
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), folder)
  const trustButton = page.getByRole('button', { name: 'Trust and open', exact: true })
  const first = await Promise.race([
    opened.then(() => 'opened' as const),
    trustButton.waitFor({ state: 'visible' }).then(() => 'prompt' as const),
  ])
  if (first === 'prompt') await trustButton.click()
  if (!await opened) throw new Error(`Workspace did not open: ${folder}`)
}
