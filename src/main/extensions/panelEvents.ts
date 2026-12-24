// =============================================================================
// Events the host sends to extension panels (Extensions Requirements REQ-021,
// REQ-032): a change to the panel's open item, a record to land on, a change of
// context. A panel subscribes per topic through its preload; the host sends to
// the panels a predicate picks.
// =============================================================================

import type { WebContents } from 'electron'
import { CATE_HOST_EVENT } from '../../shared/ipc-channels'

export const PANEL_TOPICS = ['data.change', 'panel.record', 'panel.revealRecord', 'panel.context', 'theme.change'] as const
export type PanelTopic = (typeof PANEL_TOPICS)[number]
export const isPanelTopic = (topic: unknown): topic is PanelTopic => (PANEL_TOPICS as readonly unknown[]).includes(topic)

export interface PanelSubscriber {
  wc: Pick<WebContents, 'send' | 'isDestroyed'>; extensionId: string; workspaceId: string; panelId: string; topic: PanelTopic
  /** A joined screen's panel, followed for it on this app (Always-On Server REQ-030). */
  screen?: true
}

const subscribers = new Set<PanelSubscriber>()
const subscribedListeners = new Set<(subscriber: PanelSubscriber) => void>()

/** Hear each new subscription, to send a panel what it should have heard before its page could listen. */
export function onPanelSubscribed(listener: (subscriber: PanelSubscriber) => void): () => void {
  subscribedListeners.add(listener)
  return () => { subscribedListeners.delete(listener) }
}

export function subscribePanel(subscriber: PanelSubscriber): void {
  for (const existing of subscribers) {
    if (existing.wc === subscriber.wc && existing.panelId === subscriber.panelId && existing.topic === subscriber.topic) return
  }
  subscribers.add(subscriber)
  for (const listener of subscribedListeners) listener(subscriber)
}

/** Drop a guest's subscriptions: all of them, or one panel's, or one topic's. */
export function unsubscribePanel(wc: PanelSubscriber['wc'], panelId?: string, topic?: string): void {
  for (const subscriber of [...subscribers]) {
    if (subscriber.wc !== wc) continue
    if (panelId && subscriber.panelId !== panelId) continue
    if (topic && subscriber.topic !== topic) continue
    subscribers.delete(subscriber)
  }
}

/** Send one event to every subscribed panel `to` accepts. Returns how many it was sent to. */
export function sendToPanels(topic: PanelTopic, payload: unknown, to: (panel: { extensionId: string; workspaceId: string; panelId: string }) => boolean): number {
  let sent = 0
  for (const subscriber of [...subscribers]) {
    if (subscriber.topic !== topic || !to(subscriber)) continue
    if (subscriber.wc.isDestroyed()) { subscribers.delete(subscriber); continue }
    try { subscriber.wc.send(CATE_HOST_EVENT, { panelId: subscriber.panelId, topic, payload }); sent++ } catch { subscribers.delete(subscriber) }
  }
  return sent
}

/** The joined screens' panels following `topic` that `to` accepts, once each (no event is sent). */
export function screenPanelSubscribers(topic: PanelTopic, to: (panel: { extensionId: string; workspaceId: string; panelId: string }) => boolean): Array<{ extensionId: string; workspaceId: string; panelId: string }> {
  const found = new Map<string, { extensionId: string; workspaceId: string; panelId: string }>()
  for (const { extensionId, workspaceId, panelId, topic: followed, screen } of subscribers) {
    if (!screen || followed !== topic || !to({ extensionId, workspaceId, panelId })) continue
    found.set(`${workspaceId} ${panelId} ${extensionId}`, { extensionId, workspaceId, panelId })
  }
  return [...found.values()]
}

/** For tests. */
export function clearPanelSubscribers(): void { subscribers.clear() }
