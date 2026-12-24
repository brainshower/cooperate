// =============================================================================
// A joined workspace with more than one address (Always-On Server REQ-004 AC3):
// each address is a JoinTransport of its own; Connect tries them in the saved
// order (the last that worked first) and uses the first that answers. An
// address that can't be reached, or that reaches another server (AC4), is
// passed over; any other outcome (not running there, an update needed, the
// folder refused) is the server's answer and ends the search.
//
// After `launch` it behaves as the transport that answered, and reports the
// address that worked so the workspace's entry can put it first.
// =============================================================================

import { MessageError } from '../../../shared/i18n/messageError'
import type { RuntimeServerInfo, ServerAddress } from '../../../shared/types'
import { firstAnswering } from '../../../shared/workspaceEntry'
import { DIFFERENT_SERVER } from '../../serve/joinFailure'
import type { RuntimeChannel, RuntimeTransport } from './transport'

export interface AddressTransport {
  address: ServerAddress
  transport: RuntimeTransport
}

/** Whether a failed attempt moves on to the next address. */
export function addressFallsThrough(error: unknown): 'unreachable' | 'other-server' | false {
  const code = (error as { code?: unknown } | null)?.code
  if (code === DIFFERENT_SERVER) return 'other-server'
  // The shell couldn't reach the server or sign in there (sshTransport.ts
  // `openSshFailure`), or couldn't run at all.
  if (typeof code === 'string' && code.startsWith('ssh-')) return 'unreachable'
  if (!(error instanceof MessageError)) return 'unreachable'
  return false
}

export class AddressesTransport implements RuntimeTransport {
  readonly kind = 'server'
  private answered: AddressTransport | null = null

  constructor(private readonly candidates: readonly AddressTransport[]) {}

  /** The addresses in the order they're tried (tests). */
  get addresses(): ServerAddress[] {
    return this.candidates.map(candidate => candidate.address)
  }

  async bootstrap(): Promise<void> {}

  async launch(): Promise<RuntimeChannel> {
    const byAddress = new Map(this.candidates.map(candidate => [candidate.address, candidate]))
    const { address, result } = await firstAnswering(
      this.candidates.map(candidate => candidate.address),
      address => byAddress.get(address)!.transport.launch(),
      addressFallsThrough,
    )
    this.answered = byAddress.get(address)!
    // The others opened nothing that lasts; release their shells.
    for (const candidate of this.candidates) if (candidate !== this.answered) void candidate.transport.dispose().catch(() => {})
    return result
  }

  serverInfo(): RuntimeServerInfo | null {
    return this.answered?.transport.serverInfo?.() ?? null
  }

  async dispose(): Promise<void> {
    await Promise.all(this.candidates.map(candidate => candidate.transport.dispose().catch(() => {})))
  }
}
