// Workspace fixture — opening a folder with or without a trust prompt
// NO-TRACE: Fixture contract exercised by agent-activity-rows.spec.ts and agent-restart-history.spec.ts.

import { expect, test, vi } from 'vitest'
import type { Locator, Page } from 'playwright'
import { trustAndOpenWorkspace } from './workspace-trust'

const workspace = '/synthetic/workspace'

function pageWithTrustPrompt(opened: Promise<boolean>, shown: Promise<void>, click: Locator['click']) {
  return {
    evaluate: vi.fn<Page['evaluate']>().mockReturnValue(opened),
    getByRole: () => ({ waitFor: () => shown, click }),
  }
}

test('accepts a visible trust prompt so the workspace can open', async () => {
  const opened = Promise.withResolvers<boolean>()
  const click = vi.fn<Locator['click']>().mockImplementation(async () => opened.resolve(true))
  const page = pageWithTrustPrompt(opened.promise, Promise.resolve(), click)

  await trustAndOpenWorkspace(page, workspace)

  expect(click).toHaveBeenCalledExactlyOnceWith()
})

test('returns when an already trusted workspace opens without clicking a prompt', async () => {
  const shown = Promise.withResolvers<void>()
  const click = vi.fn<Locator['click']>()
  const page = pageWithTrustPrompt(Promise.resolve(true), shown.promise, click)

  await trustAndOpenWorkspace(page, workspace)
  shown.resolve()
  await shown.promise

  expect(click).not.toHaveBeenCalled()
})

test('reports that the workspace did not open when the app declines the request', async () => {
  const shown = Promise.withResolvers<void>()
  const page = pageWithTrustPrompt(Promise.resolve(false), shown.promise, vi.fn<Locator['click']>())

  await expect(trustAndOpenWorkspace(page, workspace)).rejects.toThrow(`Workspace did not open: ${workspace}`)
})

test('propagates the failure when the visible trust prompt cannot be clicked', async () => {
  const opened = Promise.withResolvers<boolean>()
  const failure = new Error('Trust button became disabled')
  const click = vi.fn<Locator['click']>().mockRejectedValue(failure)
  const page = pageWithTrustPrompt(opened.promise, Promise.resolve(), click)

  await expect(trustAndOpenWorkspace(page, workspace)).rejects.toThrow(failure)
})

test('propagates the error from the workspace-open request', async () => {
  const shown = Promise.withResolvers<void>()
  const failure = new Error('Renderer disconnected while opening workspace')
  const page = pageWithTrustPrompt(Promise.reject(failure), shown.promise, vi.fn<Locator['click']>())

  await expect(trustAndOpenWorkspace(page, workspace)).rejects.toThrow(failure)
})
