// Which entry Settings → Extensions should scroll to when it next shows: set by
// a card's Manage button, taken once by the list.
import { create } from 'zustand'

/** The element id of one extension's entry in Settings → Extensions. */
export function extensionEntryId(extensionId: string): string {
  return `extension-entry-${extensionId}`
}

export const useExtensionEntryFocus = create<{ extensionId: string | null }>(() => ({ extensionId: null }))

export function requestExtensionEntry(extensionId: string): void {
  useExtensionEntryFocus.setState({ extensionId })
}

export function clearExtensionEntryRequest(): void {
  useExtensionEntryFocus.setState({ extensionId: null })
}
