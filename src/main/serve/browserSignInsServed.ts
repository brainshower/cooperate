// =============================================================================
// The saved website sign-ins of a joined screen's workspace (Remote Works Like
// Local REQ-038; configuration-ownership Q-2): the `browserSignIns` service. The
// browser runs here, so its saved sign-ins are this app's; a screen lists and
// changes them, and a page of the screen's workspace is filled from them here.
//
//   - `list()`: the saved sign-ins, origin and user name only (never a password).
//   - `status()`: whether this computer can keep a password safely, and how many are kept.
//   - `importRows(rows, skipped)`: sign-ins the screen read (its own Chrome profile or a
//     Chrome CSV export on its computer), kept here, encrypted as an import here is.
//   - `remove(id)`, `clear()`.
//   - `suggestions(panelId)`: the saved sign-ins for the page that panel shows here.
//   - `fill(panelId, credentialId, targetId)`: fills the page here; the password never
//     leaves this computer. Only from the screen in control (INV-06: it types on the page).
//
// The list is changed from any screen, as the server's S settings are (Q-28).
// Plain node: the store and the pages are injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import type { BrowserCredentialSuggestion } from '../../shared/types'
import { englishT } from '../../shared/i18n'

/** A sign-in read on the screen, to be kept here. */
export interface SignInRow {
  origin: string
  signonRealm: string
  username: string
  usernameElement: string
  passwordElement: string
  password: string
}

export interface ServedBrowserSignIns {
  list(): Promise<BrowserCredentialSuggestion[]>
  status(): Promise<{ secureStorageAvailable: boolean; importedCount: number }>
  importRows(rows: SignInRow[], skipped: number): Promise<{ imported: number; skipped: number; total: number }>
  remove(id: string): Promise<void>
  clear(): Promise<void>
  suggestions(url: string): Promise<BrowserCredentialSuggestion[]>
  /** Fills the page with web contents `contentsId` (at `url` now) with the sign-in `credentialId`. */
  fill(contentsId: number, url: string, credentialId: string, targetId: string): Promise<unknown>
}

export class SignInsRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

const MAX_ROWS = 20_000

function rowOf(value: unknown): SignInRow | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const text = (key: string) => typeof row[key] === 'string' ? row[key] as string : ''
  if (!text('origin') || !text('password')) return null
  return { origin: text('origin'), signonRealm: text('signonRealm'), username: text('username'), usernameElement: text('usernameElement'), passwordElement: text('passwordElement'), password: text('password') }
}

/** The sign-ins service of one screen: pages of its own workspace only. */
export function createBrowserSignInsService({ signIns, page, mayChange }: {
  signIns: ServedBrowserSignIns
  /** The page a panel of the screen's workspace shows here, or null. */
  page(panelId: string): { contentsId: number; url: string } | null
  mayChange(): boolean
}) {
  const pageOf = (panelId: unknown) => {
    const shown = typeof panelId === 'string' && panelId ? page(panelId) : null
    if (!shown) throw new SignInsRefusal('not-open', englishT('main:serve.browserNotOpen'))
    return shown
  }
  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      switch (method) {
        case 'list': return signIns.list()
        case 'status': return signIns.status()
        case 'importRows': {
          const given = Array.isArray(args[0]) ? args[0].slice(0, MAX_ROWS) : []
          const rows = given.map(rowOf)
          const kept = rows.filter((row): row is SignInRow => row !== null)
          const skipped = (typeof args[1] === 'number' && Number.isInteger(args[1]) && args[1] >= 0 ? args[1] : 0) + rows.length - kept.length
          return signIns.importRows(kept, skipped)
        }
        case 'remove': if (typeof args[0] === 'string') await signIns.remove(args[0]); return null
        case 'clear': await signIns.clear(); return null
        case 'suggestions': return signIns.suggestions(pageOf(args[0]).url)
        case 'fill': {
          const shown = pageOf(args[0])
          if (!mayChange()) throw new SignInsRefusal('not-in-control', englishT('main:serve.notInControl'))
          const [, credentialId, targetId] = args
          if (typeof credentialId !== 'string' || typeof targetId !== 'string') return { error: 'credential-not-found' }
          return signIns.fill(shown.contentsId, shown.url, credentialId, targetId)
        }
      }
      throw new SignInsRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `browserSignIns.${method}` }))
    },
  }
}
