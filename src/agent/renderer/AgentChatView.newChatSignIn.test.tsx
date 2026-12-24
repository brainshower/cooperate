// A new chat on a joined screen whose model the server has no sign-in for
// (Always-On Server REQ-012 AC2; Always-On Server Fixes Test Plan T-U-23.3.39,
// GAP-052): the chat keeps that model, asks to sign the server in, and holds
// the composer, rather than showing another of the server's models in its place.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { AuthProviderStatus, CateAgentModelRef } from '../../shared/types'
import { useServerReadinessStore } from '../../renderer/stores/serverReadinessStore'
import { useProviderReadinessStore } from '../../renderer/stores/providerReadinessStore'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { CateAgentChatView } from './AgentChatView'

const composer = vi.hoisted(() => ({ props: null as null | { heldModel?: CateAgentModelRef | null; heldSentence?: string } }))
vi.mock(import('./AgentComposer'), () => ({ CateAgentComposer: (props: { heldModel?: CateAgentModelRef | null; heldSentence?: string }) => {
  composer.props = props
  return <div>Composer</div>
} }))
vi.mock(import('../../renderer/lib/joinedServer'), () => ({ useJoinedServer: (workspaceId: string | undefined) => workspaceId === 'joined-ws' ? 'home-mac' : null }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CHATGPT = { provider: 'openai-codex', model: 'gpt-5.5' }
let host: HTMLDivElement, root: Root

function server(statuses: Array<Partial<AuthProviderStatus>>) {
  useServerReadinessStore.setState({
    servers: { 'joined-ws': { statuses: statuses as AuthProviderStatus[], verifications: {}, loaded: true } },
    joined: { 'joined-ws': true },
  })
}
const render = (wsId: string) => act(async () => { root.render(<CateAgentChatView wsId={wsId} rootPath="/repo" chatId={null} />) })
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
const row = () => host.querySelector('[data-server-sign-in]')?.textContent ?? null

beforeEach(() => {
  composer.props = null
  Object.assign(window.electronAPI, {
    authStatus: vi.fn(async () => useServerReadinessStore.getState().servers['joined-ws']?.statuses ?? []),
    authVerify: vi.fn(async (id: string) => ({ id, health: 'ok' })),
    serveSignInState: vi.fn(async () => ({ server: 'home-mac', serverHas: false, localKey: false })),
    onAuthChanged: vi.fn(() => () => {}),
  })
  useProviderReadinessStore.setState({ loaded: true, statuses: [{ id: 'anthropic', connected: true, method: 'oauth' }] as AuthProviderStatus[], ensureStarted: vi.fn() })
  useSettingsStore.setState({ agentDefaultModel: CHATGPT })
  host = document.createElement('div'); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()) })

test('the server has no sign-in for the new chat\'s model: the row asks to sign the server in, and the composer keeps the model and holds', async () => {
  server([{ id: 'anthropic', connected: true, method: 'oauth' }, { id: 'openai-codex', connected: false, method: 'oauth' }])
  await render('joined-ws')
  await settle()
  expect(row()).toContain('Sign the server in')
  expect(composer.props?.heldModel).toStrictEqual({ ...CHATGPT, method: 'oauth' })
  expect(composer.props?.heldSentence).toBe(row()!.replace('Sign the server in', '').trim())
})

test('the server signs in: the row goes and the composer is free', async () => {
  server([{ id: 'anthropic', connected: true, method: 'oauth' }, { id: 'openai-codex', connected: false, method: 'oauth' }])
  await render('joined-ws')
  await settle()
  await act(async () => server([{ id: 'anthropic', connected: true, method: 'oauth' }, { id: 'openai-codex', connected: true, method: 'oauth' }]))
  expect(row()).toBeNull()
  expect(composer.props?.heldModel).toBeNull()
})

test('the server has the model\'s sign-in: no row, nothing held', async () => {
  server([{ id: 'openai-codex', connected: true, method: 'oauth' }])
  await render('joined-ws')
  await settle()
  expect(row()).toBeNull()
  expect(composer.props?.heldModel).toBeNull()
})

test('a provider the server doesn\'t know: nothing held (the shipped fallback)', async () => {
  server([{ id: 'anthropic', connected: true, method: 'oauth' }])
  await render('joined-ws')
  await settle()
  expect(row()).toBeNull()
  expect(composer.props?.heldModel).toBeNull()
})

test('a workspace on this computer: its own sign-ins, nothing held', async () => {
  await render('local-ws')
  await settle()
  expect(row()).toBeNull()
  expect(composer.props?.heldModel ?? null).toBeNull()
})
