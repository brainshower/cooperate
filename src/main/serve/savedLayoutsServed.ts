// =============================================================================
// The server's saved layouts for a joined screen (Always-On Server REQ-022 AC1,
// Parked 27 option A): the `savedLayouts` service.
//
// One list, the server app's own (`layouts.json`): every screen sees it and
// changes it, as the server's own window does; no computer keeps a list or an
// override of its own while joined. Applying a layout is the screen's: it
// `load`s the snapshot and lays it out on the workspace's canvas, which reaches
// the server through the live layout (REQ-019, in control only).
//
//   - `list()`: the names.
//   - `load(name)`: the snapshot, or null.
//   - `save(name, layout)` / `delete(name)`: changed here, the server's own
//     Layouts menu included; any screen, in control or not (as settings, Q-28).
//
// Every screen gets `SERVE_SAVED_LAYOUTS_EVENT` when the list changes (from any
// screen, the server's own window, or a hand edit of the file) and asks again.
//
// Plain node: the list is injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'

/** The event a screen gets when the server's saved layouts changed. */
export const SERVE_SAVED_LAYOUTS_EVENT = 'serve:savedLayouts'

export interface ServedSavedLayouts {
  list(): string[]
  load(name: string): unknown
  /** Saves here and refreshes this app's own Layouts menu. */
  save(name: string, layout: unknown): void
  delete(name: string): void
  /** Told after every change of the list, until the returned stop. */
  subscribe(listener: () => void): () => void
}

export class SavedLayoutsRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

function nameOf(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new SavedLayoutsRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: 'savedLayouts' }))
  return value
}

/** The saved-layouts service of one screen. */
export function createSavedLayoutsService(layouts: ServedSavedLayouts) {
  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      if (method === 'list') return layouts.list()
      if (method === 'load') return layouts.load(nameOf(args[0])) ?? null
      if (method === 'save') {
        const layout = args[1]
        if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw new SavedLayoutsRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: 'savedLayouts.save' }))
        layouts.save(nameOf(args[0]), layout)
        return layouts.list()
      }
      if (method === 'delete') {
        layouts.delete(nameOf(args[0]))
        return layouts.list()
      }
      throw new SavedLayoutsRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `savedLayouts.${method}` }))
    },
    subscribe(listener: () => void): () => void {
      return layouts.subscribe(listener)
    },
  }
}
