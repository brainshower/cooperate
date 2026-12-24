// The voice point: where a voice conversation's activity lines start and end.
// Shared by toolbar-voice.spec.ts (Toolbar and Sidebar T-E-003) and
// show-related-voice.spec.ts (Window Relations B-E cases).
import { expect } from '@playwright/test'
import type { Page } from 'playwright'
import { launchSwitcherFixture, type SwitcherFixture } from './switcher-app'
import { addAccess, injectOverviews, overview, resource, relations, openView, pulsesOf, AGENT_COLORS } from './show-related'

export type Point = { x: number; y: number }
export type Box = { left: number; top: number; right: number; bottom: number }
export const VOICE_COLOR = AGENT_COLORS[3]
export const rgb = (hex: string) => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`
export const boxOf = (page: Page, selector: string): Promise<Box | null> => page.evaluate(sel => {
  const r = document.querySelector(sel)?.getBoundingClientRect()
  return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null
}, selector)
/** The canvas toolbar's Voice button: the bar is horizontal at the fixture's window size. */
export const voiceButton = (page: Page) => page.locator('[data-toolbar-layout="horizontal"] [data-toolbar-voice]')
export const iconBox = (page: Page) => boxOf(page, '[data-toolbar-layout="horizontal"] [data-toolbar-voice]')
export const mid = (b: Box): Point => ({ x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 })
export const close = (a: Point, b: Point, within = 1.5) => Math.hypot(a.x - b.x, a.y - b.y) <= within
/** Whether a screen point lies on the box's border, within 1.5 px. */
export const onBorder = (p: Point, b: Box) => {
  const inX = p.x >= b.left - 1.5 && p.x <= b.right + 1.5, inY = p.y >= b.top - 1.5 && p.y <= b.bottom + 1.5
  return (inY && (Math.abs(p.x - b.left) <= 1.5 || Math.abs(p.x - b.right) <= 1.5)) || (inX && (Math.abs(p.y - b.top) <= 1.5 || Math.abs(p.y - b.bottom) <= 1.5))
}

export interface VoicePointFixture {
  f: SwitcherFixture
  editor: { panelId: string; nodeId: string }
  ws: string
  actorId: string
  /** The voice conversation writes to the editor again: one pulse. */
  write: () => Promise<void>
}

/** A canvas editor and an injected voice conversation that has written to it once
 *  already, with Show agent activity on and Voice closed. The caller closes `f`. */
export async function seedVoicePoint(at: Point = { x: 120, y: 160 }): Promise<VoicePointFixture> {
  const f = await launchSwitcherFixture()
  const editor = await f.editor(at)
  const ws = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const actorId = `cate-agent:${ws}:cate-direct:voice-relations`
  const voiceOverview = overview(actorId, '', ws, { resources: [resource(editor.panelId, { type: 'editor', access: 'write' })] }, VOICE_COLOR)
  voiceOverview.actor = { ...voiceOverview.actor, panelId: undefined, voice: true }
  await injectOverviews(f.app, ws, [voiceOverview])
  await addAccess(f.app, ws, actorId, `panel:${editor.panelId}`, 'write')
  // Voice closed: its button shows in the toolbar.
  await f.page.evaluate(() => { window.__cateE2E!.setSidebarHidden('right', false); window.__cateE2E!.clearPanelFocus() })
  await expect(voiceButton(f.page)).toBeVisible()
  await expect(voiceButton(f.page)).toHaveAttribute('aria-pressed', 'false')
  await openView(f.page)
  await expect.poll(() => relations(f.page).then(v => v?.connections.map(c => c.key))).toEqual([`${actorId}|voice->${editor.nodeId}`])
  // The write before turning on is the baseline.
  expect(await pulsesOf(f.page)).toEqual([])
  return { f, editor, ws, actorId, write: () => addAccess(f.app, ws, actorId, `panel:${editor.panelId}`, 'write') }
}

/** The newest pulse's ends once the overlay has drawn it and they have settled. */
export async function settledEnds(page: Page): Promise<{ from: Point; to: Point }> {
  let last = ''
  let ends: { from: Point; to: Point } | null = null
  await expect.poll(async () => {
    const pulse = (await pulsesOf(page)).at(-1)
    ends = pulse?.space === 'screen' ? pulse.ends : null
    const now = JSON.stringify(ends); const same = !!ends && now === last; last = now
    return same
  }, { intervals: [100] }).toBe(true)
  return ends!
}
