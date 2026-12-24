import { expect } from '@playwright/test'
import type { Page } from 'playwright'

/** A stalled frame is still animating; fail on timeout rather than returning mid-glide. */
export async function settleCamera(page: Page) {
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.cameraAnimating()), {
    timeout: 10_000,
    intervals: [50, 100, 200],
    message: 'canvas camera must finish its pending animation frames',
  }).toBe(false)
  return page.evaluate(() => window.__cateE2E!.viewport())
}
