import { test, type Page } from '@playwright/test'

export async function dockNavigator(page: Page, input: 'click' | 'keyboard' = 'click'): Promise<void> {
  await test.step('dock the Navigator back', async () => {
    const button = page.getByRole('button', { name: 'Dock back', exact: true })
    const closed = page.waitForEvent('close')
    const action = input === 'click' ? button.click() : button.press('Enter')
    await Promise.all([closed, action.catch((error: unknown) => {
      // Dock Back can dispose the sidebar before Playwright receives the input acknowledgement.
      if (!(error instanceof Error) || !error.message.includes('Target page, context or browser has been closed')) throw error
    })])
  }, { box: true })
}
