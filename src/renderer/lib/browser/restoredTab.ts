import type { BrowserTab } from '../../../shared/types'

// One shot, tied to the hydrated tab object. Nothing is written to the snapshot.
const restored = new WeakSet<BrowserTab>()
export function markRestoredTab(tab: BrowserTab): void { restored.add(tab) }
export function takeRestore(tab: BrowserTab | undefined, url: string): boolean {
  return !!tab && restored.delete(tab) && tab.url === url
}
