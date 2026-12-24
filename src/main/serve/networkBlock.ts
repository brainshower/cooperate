// =============================================================================
// Whether this computer's operating system blocked a connection to its home
// network (Always-On Server Fixes REQ-007 AC5, REQ-008; Spec §7.4). PQ-3, as
// Matt narrowed it on 2026-12-10: the new "macOS is blocking" wording shows only
// when the block is clear; every other failure keeps today's card.
//
// The rule is per platform, behind one interface, so a Linux variant (a
// firewall's refusal, for example) can be added without touching the macOS one:
//   - macOS: an immediate "no route to host" (EHOSTUNREACH) to a home-network
//     address. A Local Network block fails at once; a Mac that is asleep or off
//     on the same network takes longer, says "Host is down", or times out
//     (ASSUMPTION-02, unconfirmed on real hardware: task A0.4).
//   - Linux (and any other platform): always unclear for now.
//
// Plain node: no Electron, no I/O. The connection's platform is the one making
// the connection (this computer for a Connect, the server for its own requests,
// REQ-008 AC8, REQ-007 AC5).
// =============================================================================

import { isIP } from 'node:net'
import type { NetworkBlock } from '../../shared/types'
import type { ServePlatformName } from './platform'

export type { NetworkBlock }

/** What one failed connection tells: the address it tried, the failure's text
 *  (OpenSSH's output, or a request's error with its code), and how long it took
 *  to fail when that could be measured. */
export interface ConnectFailureFact {
  address: string
  detail: string
  elapsedMs?: number
}

export type ConnectFailureClass = { kind: 'local-network-blocked'; platform: 'darwin' } | { kind: 'unclear' }

/**
 * "At once": a Local Network block is refused by the system before any packet
 * leaves, in a few milliseconds. An asleep or absent Mac on the same network
 * gives "Host is down" or a timeout after seconds of ARP. One named place, set by
 * reasoning (task A0.4 could not measure a real block on a dev copy, which macOS
 * counts as Electron, not CoOperate); confirm in T-M-23.3.04 and change here.
 */
export const CLEAR_BLOCK_MS = 1_000

/** The failure says "no route to host" (OpenSSH's words, or the errno's code). */
const NO_ROUTE = /no route to host|EHOSTUNREACH/i

function ipv4Parts(address: string): number[] | null {
  if (isIP(address) !== 4) return null
  return address.split('.').map(Number)
}

/**
 * A home-network address (REQ-008 AC1): a private IPv4 address (10/8, 172.16/12,
 * 192.168/16), a link-local IPv4 (169.254/16) or IPv6 (fe80::/10) address, an
 * IPv6 unique local address (fc00::/7), or a `.local` name. A Tailscale address
 * (100.64/10), any other public address and any other name are not.
 */
export function isHomeNetworkAddress(raw: string): boolean {
  const address = raw.trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase()
  if (!address) return false
  const v4 = ipv4Parts(address)
  if (v4) {
    const [a, b] = v4
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  }
  if (isIP(address) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address)
    if (mapped) return isHomeNetworkAddress(mapped[1])
    const first = parseInt(address.split(':')[0] || '0', 16)
    return (first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00
  }
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.local\.?$/.test(address)
}

/** The address OpenSSH names in its own message ("connect to host X port 22"),
 *  which is the one it really tried (an alias resolved); else the one given. */
export function addressTried(fact: ConnectFailureFact): string {
  const named = /connect to (?:host|address) (\S+) port \d+/i.exec(fact.detail)
  return named ? named[1] : fact.address
}

type Classifier = (fact: ConnectFailureFact) => ConnectFailureClass

const UNCLEAR: ConnectFailureClass = { kind: 'unclear' }

const darwin: Classifier = (fact) => {
  if (!NO_ROUTE.test(fact.detail)) return UNCLEAR
  if (fact.elapsedMs === undefined || fact.elapsedMs > CLEAR_BLOCK_MS) return UNCLEAR
  return isHomeNetworkAddress(addressTried(fact)) ? { kind: 'local-network-blocked', platform: 'darwin' } : UNCLEAR
}

/** Linux has no Local Network permission; a firewall's refusal may be added here later. */
const linux: Classifier = () => UNCLEAR

const CLASSIFIERS: Record<ServePlatformName, Classifier> = { darwin, linux }

/** How a failed connection made on `platform` reads. Any platform but macOS is linux's (unclear). */
export function classifyConnectFailure(platform: ServePlatformName | NodeJS.Platform, fact: ConnectFailureFact): ConnectFailureClass {
  return (platform === 'darwin' ? CLASSIFIERS.darwin : CLASSIFIERS.linux)(fact)
}

/** What the card, the dot and the dialog get: the block and its platform, or nothing. */
export function networkBlockOf(platform: ServePlatformName | NodeJS.Platform, fact: ConnectFailureFact | undefined): NetworkBlock | undefined {
  if (!fact) return undefined
  const found = classifyConnectFailure(platform, fact)
  return found.kind === 'local-network-blocked' ? { kind: found.kind, platform: found.platform } : undefined
}

type Env = Record<string, string | undefined>

/**
 * The platform that makes this computer's connections. Under test only
 * (`CATE_E2E=1` or Vitest), `CATE_E2E_CONNECT_PLATFORM=linux|darwin` stands in
 * for it, so both variants run on either machine (Test Plan §1.2, PV).
 */
export function connectPlatform(env: Env = process.env, platform: NodeJS.Platform = process.platform): ServePlatformName | NodeJS.Platform {
  const stub = env.CATE_E2E_CONNECT_PLATFORM
  if ((env.CATE_E2E === '1' || !!env.VITEST) && (stub === 'darwin' || stub === 'linux')) return stub
  return platform
}

/** The fact a failure carries, when its transport attached one. */
export function connectFailureFact(error: unknown): ConnectFailureFact | undefined {
  const fact = (error as { connectFailure?: unknown } | null | undefined)?.connectFailure as Partial<ConnectFailureFact> | undefined
  if (!fact || typeof fact.address !== 'string' || typeof fact.detail !== 'string') return undefined
  return { address: fact.address, detail: fact.detail, ...(typeof fact.elapsedMs === 'number' ? { elapsedMs: fact.elapsedMs } : {}) }
}

/** Attach a fact to a failure (the transport that knows the address and time does). */
export function withConnectFailure<E extends Error>(error: E, fact: ConnectFailureFact): E {
  return Object.assign(error, { connectFailure: fact })
}

/**
 * The server's classification of its own failed model request (REQ-007 AC5,
 * `[Requirements §9 item 2: Matt's ruling 2026-12-12: as built]`), by the server's
 * platform, from what it has: the request's error text, the model server's
 * address, and the time from the answer's start to its failure when the message
 * carries one. With no code in the text, or no time, it is unclear.
 */
export function serverRequestBlock(platform: ServePlatformName | NodeJS.Platform, request: { address: string; errorMessage: string; elapsedMs?: number }): NetworkBlock | undefined {
  let host = request.address
  try { host = new URL(request.address).hostname } catch { /* a bare host */ }
  return networkBlockOf(platform, { address: host, detail: request.errorMessage, ...(request.elapsedMs !== undefined ? { elapsedMs: request.elapsedMs } : {}) })
}
