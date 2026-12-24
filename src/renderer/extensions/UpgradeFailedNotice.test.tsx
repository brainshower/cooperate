// @vitest-environment jsdom
// Extensions REQ-035.1 – .3, .7 (Build Spec C-15): the notice for an item whose
// upgrade failed.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const chat = vi.hoisted(() => ({ deliver: vi.fn(async (_target: unknown, _text: string) => true) }))
vi.mock(import('./askAgentToFixExtension'), async original => ({ ...await original<typeof import('./askAgentToFixExtension')>(), deliverToBuildChat: chat.deliver }))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import type { UpgradeFailureNotice } from '../../shared/extensionData'
import { t } from '../../shared/i18n'
import { NOTICE_FADE_IN_MS, NOTICE_FADE_OUT_MS, NOTICE_HOLD_MS } from '../ui/TransientNotice'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { UpgradeFailedNoticeHost } from './UpgradeFailedNotice'
import { createHost, extensionView, installBridge, resetWindow, type Bridge } from './extensionPanelHarness'

const host = createHost()
let bridge: Bridge
const failure = (overrides: Partial<UpgradeFailureNotice> = {}): UpgradeFailureNotice => ({
  workspaceId: 'ws', itemId: 'itm_1a2b3c', itemName: 'Q1 planning', extensionId: 'sticky-board', extensionName: 'Sticky Board', kindLabel: 'board',
  recordPlural: 'notes', version: 4, fromFormat: 1, toFormat: 2, error: 'upgrade.js: note.colour is missing', ...overrides,
})
const notices = () => [...document.querySelectorAll('[data-upgrade-failed-notice]')]
const buttons = (notice: Element) => [...notice.querySelectorAll('button')]
async function open(workspaceId: string | null = 'ws') { await host.render(<UpgradeFailedNoticeHost workspaceId={workspaceId} />); await host.settle() }
const FIX = t('extensions:notice.fix'), DISMISS = t('extensions:notice.dismiss')

beforeEach(() => { bridge = installBridge(); resetWindow(); chat.deliver.mockReset(); chat.deliver.mockResolvedValue(true) })
afterEach(() => { host.reset(); vi.useRealTimers() })

describe('the failed-upgrade notice', () => {
  it('T-U-093 says what could not be updated and that nothing changed, with Ask the agent to fix and Dismiss', async () => {
    bridge.failures = [failure()]
    await open()
    expect(notices()).toHaveLength(1)
    const [title, line] = [...notices()[0].querySelectorAll('p')].map(p => p.textContent)
    expect(title).toBe("Couldn't update “Q1 planning” for the new Sticky Board.")
    expect(title).toBe(t('extensions:notice.title', { item: 'Q1 planning', name: 'Sticky Board' }))
    expect(line).toBe('Its notes are unchanged. You can read them, but not change them until this is fixed.')
    expect(buttons(notices()[0]).map(button => button.textContent)).toEqual(['Ask the agent to fix', 'Dismiss'])
    expect(notices()[0].getAttribute('role')).toBe('alert')
    expect(notices()[0].querySelector('svg')!.getAttribute('class')).toContain('text-[var(--status-failed)]')
  })

  it('T-U-093 the two buttons are the notice\'s own: a filled Ask the agent to fix, and Dismiss as an outlined button in the primary text colour', async () => {
    bridge.failures = [failure()]
    await open()
    const [fix, dismiss] = buttons(notices()[0]).map(button => button.className.split(/\s+/))
    for (const name of ['h-8', 'rounded-[7px]', 'bg-primary-fill', 'px-[12px]', 'py-[7px]', 'text-[12px]', 'font-semibold', 'text-inverse']) expect(fix, name).toContain(name)
    for (const name of ['h-8', 'rounded-[7px]', 'border', 'border-strong', 'bg-transparent', 'px-[11px]', 'py-[6px]', 'text-[12px]', 'text-primary']) expect(dismiss, name).toContain(name)
    // Not the dialog buttons' padding, and Dismiss is not a bare text link.
    for (const classes of [fix, dismiss]) expect(classes).not.toContain('px-[13px]')
    expect(dismiss).not.toContain('text-secondary')
    expect(dismiss).not.toContain('font-semibold')
    // Both keep the focus ring.
    for (const classes of [fix, dismiss]) expect(classes).toContain('focus-visible:outline-[var(--border-focus)]')
  })

  it('T-U-093 a failure shown is reported as shown, so it is not shown again after a restart', async () => {
    bridge.failures = [failure()]
    await open()
    expect(bridge.api.extensionUpgradeFailures).toHaveBeenCalledWith('ws')
    expect(bridge.api.extensionUpgradeNoticeShown).toHaveBeenCalledWith('ws', 'itm_1a2b3c')
    // After a restart the main process no longer lists it.
    host.reset()
    bridge.failures = []
    await open()
    expect(notices()).toHaveLength(0)
  })

  it('T-U-093 a failure that happens while the window is open shows at once, and once per item per failed version', async () => {
    await open()
    expect(notices()).toHaveLength(0)
    act(() => { bridge.upgradeFailed(failure()) })
    act(() => { bridge.upgradeFailed(failure()) })
    expect(notices()).toHaveLength(1)
    expect(bridge.api.extensionUpgradeNoticeShown).toHaveBeenCalledWith('ws', 'itm_1a2b3c')
    // The next version failing for the same item is its own notice.
    act(() => { bridge.upgradeFailed(failure({ version: 5 })) })
    expect(notices()).toHaveLength(2)
  })

  it('T-U-093 another workspace’s failure is not shown in this window, nor reported as shown', async () => {
    await open()
    act(() => { bridge.upgradeFailed(failure({ workspaceId: 'other' })) })
    expect(notices()).toHaveLength(0)
    expect(bridge.api.extensionUpgradeNoticeShown).not.toHaveBeenCalled()
  })

  it('T-U-093 a window with no workspace asks for nothing and shows nothing', async () => {
    await open(null)
    expect(bridge.api.extensionUpgradeFailures).not.toHaveBeenCalled()
    expect(notices()).toHaveLength(0)
  })

  it('T-U-093 Ask the agent to fix sends a message naming the extension, the item, the versions and the error to the building chat, and removes the notice', async () => {
    resetWindow({ installed: [extensionView({ buildChat: 'cate-agent:ws:cate-direct:c1' })] })
    bridge.failures = [failure()]
    await open()
    await host.click(host.button(FIX))
    await host.settle()
    expect(chat.deliver).toHaveBeenCalledWith({ workspaceId: 'ws', name: 'Sticky Board', buildChat: 'cate-agent:ws:cate-direct:c1' },
      "Sticky Board version 4 couldn't update “Q1 planning” from format 1 to format 2: upgrade.js: note.colour is missing. Please fix it.")
    expect(notices()).toHaveLength(0)
  })

  it('T-U-093 a message that could not be sent says so, and the notice comes back', async () => {
    chat.deliver.mockResolvedValue(false)
    bridge.failures = [failure()]
    await open()
    await host.click(host.button(FIX))
    await host.settle()
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ state: 'error', lead: t('extensions:menu.failed.fixLead') })
    expect(notices()).toHaveLength(1)
  })

  it('T-U-093 Dismiss removes the notice and sends nothing', async () => {
    bridge.failures = [failure()]
    await open()
    await host.click(host.button(DISMISS))
    expect(notices()).toHaveLength(0)
    expect(chat.deliver).not.toHaveBeenCalled()
  })

  it('T-U-155 the notice stays open past every transient-notice timeout, until a button is pressed', async () => {
    vi.useFakeTimers()
    bridge.failures = [failure()]
    await host.render(<UpgradeFailedNoticeHost workspaceId="ws" />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(notices()).toHaveLength(1)
    await act(async () => { await vi.advanceTimersByTimeAsync((NOTICE_FADE_IN_MS + NOTICE_HOLD_MS + NOTICE_FADE_OUT_MS) * 20) })
    expect(notices()).toHaveLength(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60 * 1000) })
    expect(notices()).toHaveLength(1)
    await host.click(host.button(DISMISS))
    expect(notices()).toHaveLength(0)
  })

  it('T-U-155 two failures stack, the newer below, and each is dismissed by itself', async () => {
    bridge.failures = [failure(), failure({ itemId: 'itm_ffffff', itemName: 'Retro' })]
    await open()
    expect(notices().map(notice => notice.getAttribute('data-upgrade-failed-notice'))).toEqual(['itm_1a2b3c', 'itm_ffffff'])
    const stack = document.querySelector('[data-upgrade-failed-notices]')!
    expect(stack.className).toContain('bottom-4')
    expect(stack.className).toContain('right-4')
    expect(stack.className).toContain('flex-col')
    await host.click(buttons(notices()[0])[1])
    expect(notices().map(notice => notice.getAttribute('data-upgrade-failed-notice'))).toEqual(['itm_ffffff'])
    expect(notices()[0].textContent).toContain('Retro')
  })
})
