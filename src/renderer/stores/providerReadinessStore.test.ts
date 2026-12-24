// Tests for the pure state→UI mapping that drives every provider-readiness
// consumer. The React hooks are thin wrappers over this; the mapping is where the
// logic lives, so it's tested directly.

import { describe, it, expect, vi, test } from 'vitest'
import { deriveReadiness, deriveCateAgentGate, useProviderReadinessStore } from './providerReadinessStore'
import { readinessScopeOf, serverSignInModel, useServerReadinessStore } from './serverReadinessStore'
import type { ProviderVerification } from '../../shared/types'

const ok: ProviderVerification = { id: 'openai', health: 'ok' }
const reauth: ProviderVerification = { id: 'anthropic', health: 'needsReauth', error: 'expired' }
const errored: ProviderVerification = { id: 'openai', health: 'error', error: '401' }

describe(deriveReadiness, () => {
  it('is loading until provider status resolves', () => {
    expect(deriveReadiness(false, false, false, false, undefined, undefined).kind).toBe('loading')
  })

  it('is noProvider when nothing is connected', () => {
    const r = deriveReadiness(true, false, false, false, undefined, undefined)
    expect(r.kind).toBe('noProvider')
    expect(r.message).toMatch(/connect an ai model/i)
  })

  it('is noModel when providers exist but none is selected', () => {
    expect(deriveReadiness(true, true, false, false, undefined, undefined).kind).toBe('noModel')
  })

  it('is noModel when the selected model\'s provider is no longer connected and the model isn\'t given', () => {
    // hasModel true but providerConnected false, with no model to name.
    expect(deriveReadiness(true, true, true, false, 'openai', undefined).kind).toBe('noModel')
  })

  // Always-On Server Fixes REQ-005 AC1, AC3; DGAP-010 (option A, Matt's ruling, 2026-12-11).
  it('DGAP-010 a kept model whose provider has no key here names the missing key, never "No model selected."', () => {
    const r = deriveReadiness(true, true, true, false, 'openai', undefined, { provider: 'openai', method: 'api_key' })
    expect(r).toMatchObject({ kind: 'noKey', providerId: 'openai', message: 'No OpenAI API key on this computer.' })
    // A model with no method on record reads as a key too.
    expect(deriveReadiness(true, true, true, false, 'openai', undefined, { provider: 'openai' }).message).toBe('No OpenAI API key on this computer.')
  })

  it('DGAP-010 a kept subscription model with no sign-in here names the subscription', () => {
    const r = deriveReadiness(true, true, true, false, 'anthropic', undefined, { provider: 'anthropic', method: 'oauth' })
    expect(r.kind).toBe('noKey')
    expect(r.message).toMatch(/^This computer isn't signed in to your .+ subscription\.$/)
    expect(r.message).not.toContain('{{')
  })

  it('DGAP-010 no model chosen stays noModel; nothing connected stays noProvider', () => {
    expect(deriveReadiness(true, true, false, false, undefined, undefined, null).kind).toBe('noModel')
    expect(deriveReadiness(true, false, true, false, 'openai', undefined, { provider: 'openai' }).kind).toBe('noProvider')
  })

  it('is optimistically ok when connected and not yet verified', () => {
    expect(deriveReadiness(true, true, true, true, 'openai', undefined).kind).toBe('ok')
  })

  it('is ok when verification says ok', () => {
    expect(deriveReadiness(true, true, true, true, 'openai', ok).kind).toBe('ok')
  })

  it('surfaces needsReauth with the provider name', () => {
    const r = deriveReadiness(true, true, true, true, 'anthropic', reauth)
    expect(r.kind).toBe('needsReauth')
    expect(r.providerId).toBe('anthropic')
    expect(r.message).toMatch(/expired/i)
  })

  it('surfaces error with the failure detail', () => {
    const r = deriveReadiness(true, true, true, true, 'openai', errored)
    expect(r.kind).toBe('error')
    expect(r.error).toBe('401')
    expect(r.message).toMatch(/401/)
  })
})

describe(deriveCateAgentGate, () => {
  const V = (health: ProviderVerification['health']): ProviderVerification => ({ id: 'x', health })

  it('is optimistically ok before status loads', () => {
    expect(deriveCateAgentGate(false, [], {}, undefined)).toBe('ok')
  })

  it('is noProvider when nothing is connected', () => {
    expect(deriveCateAgentGate(true, [], {}, undefined)).toBe('noProvider')
  })

  it('is ok when a connected provider is unverified (optimistic)', () => {
    expect(deriveCateAgentGate(true, ['openai'], {}, undefined)).toBe('ok')
  })

  it('is ok when a connected provider verifies ok', () => {
    expect(deriveCateAgentGate(true, ['openai'], { openai: V('ok') }, undefined)).toBe('ok')
  })

  it('is needsReauth when the only connected provider needs re-auth', () => {
    expect(deriveCateAgentGate(true, ['anthropic'], { anthropic: V('needsReauth') }, undefined)).toBe('needsReauth')
  })

  it('gates on the CONFIGURED provider even when another usable one exists', () => {
    // Cate Agent is pinned to anthropic (expired); openai works but won't be used.
    const gate = deriveCateAgentGate(
      true,
      ['anthropic', 'openai'],
      { anthropic: V('needsReauth'), openai: V('ok') },
      'anthropic',
    )
    expect(gate).toBe('needsReauth')
  })

  it('falls back to any usable provider when the configured one is disconnected', () => {
    // Configured provider is gone from the connected set → auto-pick from the rest.
    const gate = deriveCateAgentGate(true, ['openai'], { openai: V('ok') }, 'anthropic')
    expect(gate).toBe('ok')
  })
})

test('keeps temporary connection errors distinct from a rejected sign-in', () => {
  expect(deriveCateAgentGate(true, ['anthropic'], { anthropic: { id: 'anthropic', health: 'error' } }, undefined)).toBe('error')
  expect(deriveCateAgentGate(true, ['anthropic', 'openai'], { anthropic: { id: 'anthropic', health: 'error' }, openai: ok }, undefined)).toBe('ok')
})


test('ignores a stale verification when a newer login invalidates readiness', async () => {
  let changed!: () => void
  let finishOld!: (value: ProviderVerification) => void
  const oldResult = new Promise<ProviderVerification>(resolve => { finishOld = resolve })
  const authVerify = vi.fn().mockReturnValueOnce(oldResult).mockResolvedValue(ok)
  vi.stubGlobal('window', { electronAPI: {
    authVerify, authStatus: async () => [], onAuthChanged: (listener: () => void) => { changed = listener },
  } })
  try {
    const store = useProviderReadinessStore.getState()
    store.ensureStarted()
    const oldRequest = store.verify('openai')
    await Promise.resolve()
    changed()
    const currentRequest = store.verify('openai')
    await currentRequest
    finishOld({ id: 'openai', health: 'needsReauth' })
    await oldRequest
    expect(authVerify).toHaveBeenCalledTimes(2)
    expect(useProviderReadinessStore.getState().verifications.openai).toStrictEqual(ok)
  } finally { vi.unstubAllGlobals() }
})

// Always-On Server REQ-012 (Test Plan T-I-23.2.14): a joined workspace's chats
// use the server's sign-ins, kept apart from this computer's.
describe('a joined workspace reads the server\'s sign-ins', () => {
  it('scope: local workspaces use this computer\'s; a joined one the server\'s once connected; unknown until asked, never this computer\'s', () => {
    expect(readinessScopeOf(undefined, 'local', undefined)).toBe('')
    expect(readinessScopeOf('ws', 'local', undefined)).toBe('')
    expect(readinessScopeOf('ws', 'connected', undefined)).toBeNull()
    expect(readinessScopeOf('ws', 'connected', true)).toBe('ws')
    expect(readinessScopeOf('ws', 'reconnecting', true)).toBeNull()
    // A remote workspace with its own back end (sub-phase 1, WSL) keeps this computer's.
    expect(readinessScopeOf('ws', 'connected', false)).toBe('')
  })

  it('the C-12 row: for a subscription or key the server lacks or must renew, on a joined screen only', () => {
    const claude = { provider: 'anthropic', model: 'claude' }
    expect(serverSignInModel(true, { kind: 'noProvider' }, claude, 'oauth')).toStrictEqual({ ...claude, method: 'oauth' })
    expect(serverSignInModel(true, { kind: 'needsReauth' }, { ...claude, method: 'oauth' }, undefined)).toMatchObject({ method: 'oauth' })
    expect(serverSignInModel(true, { kind: 'noModel' }, { provider: 'openai', model: 'gpt' }, 'api_key')).toMatchObject({ method: 'api_key' })
    // DGAP-010's kind keeps the joined screen's server-key row (DGAP-004).
    expect(serverSignInModel(true, { kind: 'noKey' }, { provider: 'openai', model: 'gpt' }, 'api_key')).toMatchObject({ method: 'api_key' })
    expect(serverSignInModel(true, { kind: 'noKey' }, claude, 'oauth')).toMatchObject({ method: 'oauth' })
    expect(serverSignInModel(false, { kind: 'noProvider' }, claude, 'oauth')).toBeNull()
    expect(serverSignInModel(true, { kind: 'ok' }, claude, 'oauth')).toBeNull()
    expect(serverSignInModel(true, { kind: 'error' }, claude, 'oauth')).toBeNull()
    expect(serverSignInModel(true, { kind: 'noProvider' }, null, 'oauth')).toBeNull()
    expect(serverSignInModel(true, { kind: 'noProvider' }, { provider: 'custom-openai-x', model: 'm', method: 'custom' }, 'custom')).toBeNull()
  })

  it('the server\'s status and checks are asked with the workspace and kept apart; a refused read stays unknown', async () => {
    const authStatus = vi.fn(async (workspaceId?: string) => {
      if (workspaceId === 'gone-ws') throw new Error('not joined')
      return workspaceId ? [{ id: 'openai', connected: true, method: 'api_key' }] : []
    })
    const authVerify = vi.fn(async (providerId: string, workspaceId?: string) => ({ id: providerId, health: workspaceId ? 'ok' : 'needsReauth' }))
    const serveJoinedServer = vi.fn(async (workspaceId: string) => workspaceId === 'joined-ws' ? { server: 'me@home' } : null)
    vi.stubGlobal('window', { electronAPI: { authStatus, authVerify, serveJoinedServer, onAuthChanged: () => () => {} } })
    try {
      useProviderReadinessStore.setState({ verifications: {} })
      const store = useServerReadinessStore.getState()
      await store.checkJoined('joined-ws')
      await store.checkJoined('own-ws')
      expect(useServerReadinessStore.getState().joined).toMatchObject({ 'joined-ws': true, 'own-ws': false })
      await store.refreshServer('joined-ws')
      await store.verifyServer('joined-ws', 'openai')
      await store.refreshServer('gone-ws')
      const state = useServerReadinessStore.getState()
      expect(authStatus).toHaveBeenCalledWith('joined-ws')
      expect(authVerify).toHaveBeenCalledWith('openai', 'joined-ws')
      expect(state.servers['joined-ws']).toStrictEqual({ loaded: true, statuses: [{ id: 'openai', connected: true, method: 'api_key' }], verifications: { openai: { id: 'openai', health: 'ok' } } })
      expect(state.servers['gone-ws']).toBeUndefined()
      // This computer's own state is untouched by the server's.
      expect(useProviderReadinessStore.getState().verifications).toStrictEqual({})
    } finally { vi.unstubAllGlobals() }
  })
})
