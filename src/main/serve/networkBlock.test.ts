// T-U-23.3.09 — whether a failed connection was clearly blocked by this
// computer's operating system from its home network, per platform, each variant
// run on either machine (Always-On Server Fixes REQ-008 AC1, AC5, AC6; Spec §7.4).
// Test Plan §4.3.2 (PV).
import { describe, expect, it } from 'vitest'
import { openSshFailure } from '../runtime/transports/sshTransport'
import { CLEAR_BLOCK_MS, classifyConnectFailure, connectFailureFact, connectPlatform, isHomeNetworkAddress, networkBlockOf, serverRequestBlock, type ConnectFailureFact } from './networkBlock'

const noRoute = (address: string, elapsedMs = 3): ConnectFailureFact => ({
  address,
  detail: `ssh: connect to host ${address} port 22: No route to host`,
  elapsedMs,
})

const HOME = ['10.0.0.2', '172.16.4.1', '172.31.255.9', '192.168.1.10', '169.254.3.7', 'fe80::1c2b:3aff:fe4d:5e6f', 'fd12:3456:789a::1', 'mac-mini.local']
const NOT_HOME = ['100.101.102.103', '8.8.8.8', '172.32.0.1', 'mac-mini.example.com', 'mac-mini', '2001:db8::1']

describe('T-U-23.3.09 macOS: an immediate "no route" to a home-network address is a block', () => {
  it.each(HOME)('%s is a home-network address, and an immediate "no route" to it is blocked', (address) => {
    expect(isHomeNetworkAddress(address)).toBe(true)
    expect(classifyConnectFailure('darwin', noRoute(address))).toStrictEqual({ kind: 'local-network-blocked', platform: 'darwin' })
  })

  it('the errno code reads as OpenSSH\'s words do', () => {
    expect(classifyConnectFailure('darwin', { address: '192.168.1.5', detail: 'connect EHOSTUNREACH 192.168.1.5:22', elapsedMs: 2 })).toStrictEqual({ kind: 'local-network-blocked', platform: 'darwin' })
  })

  it('the address OpenSSH names is the one judged, so an alias that resolved to a home address counts', () => {
    expect(classifyConnectFailure('darwin', { address: 'home-mac', detail: 'ssh: connect to host 192.168.1.10 port 22: No route to host', elapsedMs: 4 }).kind).toBe('local-network-blocked')
    expect(classifyConnectFailure('darwin', { address: '192.168.1.10', detail: 'ssh: connect to host vpn.example.com port 22: No route to host', elapsedMs: 4 }).kind).toBe('unclear')
  })
})

describe('T-U-23.3.09 macOS: anything else is unclear, so today\'s card shows (AC5)', () => {
  it.each(NOT_HOME)('a public, Tailscale or DNS address (%s) is unclear', (address) => {
    expect(isHomeNetworkAddress(address)).toBe(false)
    expect(classifyConnectFailure('darwin', noRoute(address)).kind).toBe('unclear')
  })

  it('a "no route" that took longer than the threshold is unclear; one at the threshold is a block', () => {
    expect(classifyConnectFailure('darwin', noRoute('192.168.1.5', CLEAR_BLOCK_MS + 1)).kind).toBe('unclear')
    expect(classifyConnectFailure('darwin', noRoute('192.168.1.5', CLEAR_BLOCK_MS)).kind).toBe('local-network-blocked')
  })

  it('a "no route" whose time to fail is unknown is unclear', () => {
    const { elapsedMs: _none, ...unknownTime } = noRoute('192.168.1.5')
    expect(classifyConnectFailure('darwin', unknownTime).kind).toBe('unclear')
  })

  it.each([
    'ssh: connect to host 192.168.1.5 port 22: Operation timed out',
    'ssh: connect to host 192.168.1.5 port 22: Host is down',
    'ssh: connect to host 192.168.1.5 port 22: Connection refused',
    'ssh: connect to host 192.168.1.5 port 22: Network is unreachable',
  ])('"%s", even at once to a home address, is unclear', (detail) => {
    expect(classifyConnectFailure('darwin', { address: '192.168.1.5', detail, elapsedMs: 3 }).kind).toBe('unclear')
  })
})

describe('T-U-23.3.09 Linux (and any other platform): every input is unclear (AC6)', () => {
  const inputs: ConnectFailureFact[] = [
    ...HOME.map(address => noRoute(address)),
    ...NOT_HOME.map(address => noRoute(address)),
    noRoute('192.168.1.5', CLEAR_BLOCK_MS + 1),
    { address: '192.168.1.5', detail: 'ssh: connect to host 192.168.1.5 port 22: Operation timed out', elapsedMs: 20_000 },
    { address: '192.168.1.5', detail: 'ssh: connect to host 192.168.1.5 port 22: Connection refused', elapsedMs: 3 },
  ]
  it.each(['linux', 'win32'] as const)('%s: unclear for every one of the macOS inputs', (platform) => {
    for (const fact of inputs) expect(classifyConnectFailure(platform, fact)).toStrictEqual({ kind: 'unclear' })
    expect(networkBlockOf(platform, noRoute('192.168.1.5'))).toBeUndefined()
  })
})

describe('T-U-23.3.09 the fact a failure carries, and the platform under test', () => {
  it('OpenSSH\'s failure carries the address, its own words and the time to fail; without them, nothing', () => {
    const error = openSshFailure('ssh', 'matt@192.168.1.5', 'ssh: connect to host 192.168.1.5 port 22: No route to host\n', undefined, { address: '192.168.1.5', elapsedMs: 4 })
    expect(connectFailureFact(error)).toStrictEqual({ address: '192.168.1.5', detail: 'ssh: connect to host 192.168.1.5 port 22: No route to host', elapsedMs: 4 })
    expect(networkBlockOf('darwin', connectFailureFact(error))).toStrictEqual({ kind: 'local-network-blocked', platform: 'darwin' })
    expect(connectFailureFact(openSshFailure('ssh', 'matt@192.168.1.5', 'ssh: connect to host 192.168.1.5 port 22: No route to host'))).toBeUndefined()
  })

  it('the platform stub applies only under test, and only for a known platform', () => {
    expect(connectPlatform({ CATE_E2E: '1', CATE_E2E_CONNECT_PLATFORM: 'linux' }, 'darwin')).toBe('linux')
    expect(connectPlatform({ VITEST: 'true', CATE_E2E_CONNECT_PLATFORM: 'darwin' }, 'linux')).toBe('darwin')
    expect(connectPlatform({ CATE_E2E_CONNECT_PLATFORM: 'linux' }, 'darwin')).toBe('darwin')
    expect(connectPlatform({ CATE_E2E: '1', CATE_E2E_CONNECT_PLATFORM: 'beos' }, 'darwin')).toBe('darwin')
  })
})

// T-U-23.3.20 — [Requirements §9 item 2: Matt's ruling 2026-12-12: as built] The
// server classifies its own failed model request, by the server's platform
// (Always-On Server Fixes REQ-007 AC5). Test Plan §4.3.1 (PV, on the server's platform).
describe('T-U-23.3.20 the server\'s own failed request', () => {
  const home = 'http://192.168.1.20:8000/v1'
  it('an immediate EHOSTUNREACH to a home-network model server on a Mac server is blocked', () => {
    expect(serverRequestBlock('darwin', { address: home, errorMessage: 'connect EHOSTUNREACH 192.168.1.20:8000', elapsedMs: 5 })).toStrictEqual({ kind: 'local-network-blocked', platform: 'darwin' })
  })
  it.each([
    ['a timeout', { address: home, errorMessage: 'Request timed out.', elapsedMs: 5 }],
    ['a refusal', { address: home, errorMessage: 'connect ECONNREFUSED 192.168.1.20:8000', elapsedMs: 5 }],
    ['a slow "no route"', { address: home, errorMessage: 'connect EHOSTUNREACH 192.168.1.20:8000', elapsedMs: CLEAR_BLOCK_MS + 500 }],
    ['a public address', { address: 'https://models.example.com/v1', errorMessage: 'connect EHOSTUNREACH 93.184.216.34:443', elapsedMs: 5 }],
    ['the OpenAI client\'s bare words, with no code', { address: home, errorMessage: 'Connection error.', elapsedMs: 5 }],
    ['no time to fail', { address: home, errorMessage: 'connect EHOSTUNREACH 192.168.1.20:8000' }],
  ])('%s is unclear: no fact is sent', (_name, request) => {
    expect(serverRequestBlock('darwin', request)).toBeUndefined()
  })
  it('a Linux server is always unclear', () => {
    expect(serverRequestBlock('linux', { address: home, errorMessage: 'connect EHOSTUNREACH 192.168.1.20:8000', elapsedMs: 5 })).toBeUndefined()
  })
})
