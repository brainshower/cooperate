// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ReleaseOwnerRow from './ReleaseOwnerRow'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })
it('T-U-5B.3.49 owner roles populate, default model follows role, submission requires both and Escape cancels locally', async () => {
  const onSend = vi.fn(), onCancel = vi.fn(), panelKey = vi.fn()
  const teamSpawnOptions = vi.fn().mockResolvedValue({
    roles: [{ name: 'researcher', model: 'provider/research' }, { name: 'writer' }],
    models: [{ provider: 'provider', id: 'research', label: 'Research' }, { provider: 'provider', id: 'default', label: 'Default' }],
    defaultModel: 'provider/default',
  })
  vi.stubGlobal('electronAPI', { teamSpawnOptions })
  await act(async () => root.render(<section onKeyDown={panelKey}><ReleaseOwnerRow workspaceId="ws" onSend={onSend} onCancel={onCancel} /></section>))
  expect(teamSpawnOptions).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws' })
  const role = host.querySelector<HTMLSelectElement>('[aria-label="Owner role"]')!
  const model = host.querySelector<HTMLSelectElement>('[aria-label="Owner model"]')!
  const submit = host.querySelector<HTMLButtonElement>('[type="submit"]')!
  const change = (select: HTMLSelectElement, value: string) => act(() => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect([...role.options].map(option => option.value)).toStrictEqual(['researcher', 'writer'])
  expect(role.value).toBe('researcher'); expect(model.value).toBe('provider/research'); expect(submit.disabled).toBe(false)
  change(model, 'provider/research'); expect(submit.disabled).toBe(false)
  change(role, 'researcher'); expect(model.value).toBe('provider/research'); expect(submit.disabled).toBe(false)
  change(model, ''); expect(submit.disabled).toBe(true)
  change(role, 'writer'); expect(model.value).toBe('provider/default'); expect(submit.disabled).toBe(false)
  act(() => submit.click())
  expect(onSend).toHaveBeenCalledExactlyOnceWith('writer', 'provider/default')
  onSend.mockClear()
  act(() => role.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(onCancel).toHaveBeenCalledTimes(1); expect(onSend).not.toHaveBeenCalled(); expect(panelKey).not.toHaveBeenCalled()
})
it('prefers Pi role defaults and shared primary token on either surface', async () => {
  window.electronAPI.teamSpawnOptions = vi.fn().mockResolvedValue({ roles: [{ name: 'other', host: 'claude' }, { name: 'researcher', host: 'pi', model: 'test/default' }], defaultModel: 'test/fallback', models: [{ provider: 'test', id: 'default', label: 'Default' }] })
  const onSend = vi.fn()
  for (const surface of ['map', 'board'] as const) {
    await act(async () => root.render(<ReleaseOwnerRow key={surface} workspaceId="ws" surface={surface} onSend={onSend} onCancel={() => {}} />))
    expect(host.textContent).toContain(`This ${surface}'s previous owner is no longer running`)
    expect(host.querySelector<HTMLSelectElement>('[aria-label="Owner role"]')?.value).toBe('researcher')
    expect(host.querySelector<HTMLSelectElement>('[aria-label="Owner model"]')?.value).toBe('test/default')
    const send = host.querySelector<HTMLButtonElement>('[type="submit"]')!
    expect(send.disabled).toBe(false); expect(send.style.color).toBe('var(--text-on-accent)'); expect(send.style.background).toBe(surface === 'map' ? 'var(--panel-map)' : 'var(--panel-kanban)')
    expect(host.querySelectorAll('select.appearance-none')).toHaveLength(2)
    act(() => send.click())
    expect(onSend).toHaveBeenLastCalledWith('researcher', 'test/default')
  }
})
