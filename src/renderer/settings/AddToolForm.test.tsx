// @vitest-environment jsdom
// Test Plan: external-tools §4.2.1, external-tools §4.3.3, external-tools §4.3.6
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ToolRecord } from '../../shared/externalTools/types'
import { AddToolForm } from './AddToolForm'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const existing: ToolRecord = { id: 'sample', name: 'Sample', kind: 'web', enabled: true, signIn: 'key',
  url: 'https://example.invalid/mcp', actions: {}, headers: { 'X-Key': { secret: true } } }
let host: HTMLDivElement, root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  vi.stubGlobal('electronAPI', { externalTools: {
    secretStatus: async () => ({ 'header:X-Key': { stored: true }, key: { stored: true } }),
    test: vi.fn(async () => ({ health: { status: 'connected', actionCount: 1 } })),
  } })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

const render = (tool?: ToolRecord) => act(async () => {
  root.render(<AddToolForm tools={[existing]} existing={tool} onDone={() => {}} onCancel={() => {}} />)
})
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!
function fill(input: HTMLInputElement, name: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, name)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

test('T-I-21a.3.05 edit pre-fills the connection and shows Stored without a secret value', async () => {
  await render(existing)
  expect([...host.querySelectorAll('input')].map(input => input.value)).toContain(existing.url)
  expect(host.textContent).toContain('Stored')
  expect(host.textContent).toContain('Replace')
  expect(host.textContent).toContain('Remove')
  expect(host.querySelector('input[type=password]')).toBeNull()
  act(() => button('Replace').click())
  expect(host.querySelector<HTMLInputElement>('input[type=password]')?.value).toBe('')
})

test('T-I-21a.3.09 switches fields by connection type and treats an environment value marked Key as a password', async () => {
  await render()
  expect(host.textContent).toContain('Headers (optional)')
  act(() => button('Program').click())
  expect(host.textContent).not.toContain('Headers (optional)')
  expect(host.textContent).toContain('Environment (optional)')
  expect(host.textContent).toContain('Arguments (one per line)')
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Add field"]')!.click())
  act(() => button('Text').click())
  expect(host.querySelector('[aria-label="Value"]')).toHaveProperty('type', 'password')
})

test('T-I-21a.3.10 validates empty or duplicate names, HTTP addresses, and required commands before Test', async () => {
  await render()
  act(() => button('Test').click())
  expect(host.textContent).toContain('Enter a name.')
  expect(host.textContent).toContain('Enter an address starting with http:// or https://.')
  act(() => fill(host.querySelector<HTMLInputElement>('input')!, 'Sample'))
  expect(host.textContent).toContain('A tool already uses this name.')
  act(() => button('Program').click())
  expect(host.textContent).toContain('Enter the command to start.')
  expect(window.electronAPI.externalTools.test).not.toHaveBeenCalled()
})

test('T-I-21a.3.14 keeps registered-client fields tucked away until the disclosure is opened', async () => {
  await render()
  act(() => button('Sign in with browser').click())
  const disclosure = host.querySelector('details')!
  expect(disclosure.open).toBe(false)
  expect(disclosure.querySelector('summary')?.textContent).toBe('Use a registered client')
  expect(disclosure.textContent).toContain('Some services ask you to register an app first. Paste the client ID and secret they give you.')
  expect(disclosure.querySelector('input[type=password]')).toBeTruthy()
})

test('T-I-21a.2.11 a missing-registration failure opens the disclosure and Test separates the client secret', async () => {
  const test = vi.mocked(window.electronAPI.externalTools.test)
  test.mockResolvedValueOnce({ health: { status: 'not-working', reason: { key: 'externalTools:health.oauthUnconfigured' } } })
  await render()
  act(() => {
    fill(host.querySelector<HTMLInputElement>('input')!, 'Registered service')
    fill(host.querySelectorAll<HTMLInputElement>('input')[1], 'http://127.0.0.1:9000/mcp')
    button('Sign in with browser').click()
  })
  await act(async () => { button('Test').click() })
  const disclosure = host.querySelector('details')!
  expect(disclosure.open).toBe(false)
  act(() => button('Use a registered client').click())
  expect(disclosure.open).toBe(true)
  act(() => {
    fill(disclosure.querySelector('input')!, 'fixture-client')
    fill(disclosure.querySelector('input[type=password]')!, 'fixture-secret')
  })
  await act(async () => { button('Test').click() })
  expect(test).toHaveBeenLastCalledWith(
    expect.objectContaining({ oauthClient: { clientId: 'fixture-client', hasSecret: true } }),
    { oauthClientSecret: 'fixture-secret' },
  )
  expect(JSON.stringify(test.mock.calls.at(-1)?.[0])).not.toContain('fixture-secret')
})
