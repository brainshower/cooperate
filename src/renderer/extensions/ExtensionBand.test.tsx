// @vitest-environment jsdom
// Extensions REQ-018.9 (Build Spec C-7): one read-only band at a time.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BRAND } from '../../shared/brand'
import type { InterruptedChangeNotice, ItemSourceRow, ReadOnlyReason } from '../../shared/extensionData'
import { t } from '../../shared/i18n'
import { bandReason, ExtensionBand } from './ExtensionBand'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
const onRestore = vi.fn()
async function render(reasons: Array<ReadOnlyReason | null>) {
  await act(async () => { root.render(<ExtensionBand reasons={reasons} kindLabel="board" extensionName="Sticky Board" onRestore={onRestore} />) })
}
const bands = () => [...host.querySelectorAll('[data-extension-band]')]
afterEach(() => { act(() => root.unmount()); root = createRoot(host); onRestore.mockClear() })

describe('the read-only band', () => {
  it('T-U-152 an item both archived and saved by a newer version shows only the newer-version band', async () => {
    await render(['archived', 'newer-version'])
    expect(bands()).toHaveLength(1)
    expect(bands()[0].getAttribute('data-extension-band')).toBe('newer-version')
    expect(bands()[0].textContent).toBe(t('extensions:bands.newerVersion', { kind: 'board', name: 'Sticky Board' }))
    expect(host.querySelector('button')).toBeNull()
    expect(bandReason(['archived', 'newer-version'])).toBe('newer-version')
  })

  it('T-U-152 once the newer-version reason clears, the archived band shows, with Restore', async () => {
    await render(['archived', 'newer-version'])
    await render(['archived', null])
    expect(bands()).toHaveLength(1)
    expect(bands()[0].getAttribute('data-extension-band')).toBe('archived')
    expect(bands()[0].querySelector('p')!.textContent).toBe('This board is archived.')
    await act(async () => { host.querySelector('button')!.click() })
    expect(host.querySelector('button')!.textContent).toBe('Restore')
    expect(onRestore).toHaveBeenCalledTimes(1)
  })

  it('T-U-152 the order is newer version, then the failed upgrade, then archived, whatever order they are given in', () => {
    expect(bandReason(['archived', 'upgrade-failed', 'newer-version'])).toBe('newer-version')
    expect(bandReason(['archived', 'upgrade-failed'])).toBe('upgrade-failed')
    expect(bandReason(['upgrade-failed', 'newer-version'])).toBe('newer-version')
    expect(bandReason(['archived'])).toBe('archived')
  })

  it('T-U-152 with no reason there is no band', async () => {
    await render([null])
    expect(bands()).toHaveLength(0)
    expect(bandReason([null, undefined])).toBeNull()
  })

  it('T-U-152 the failed-upgrade band has the Requirements’ words and no button', async () => {
    await render(['upgrade-failed', 'archived'])
    expect(bands()[0].textContent).toBe("This board couldn't be updated for the new Sticky Board. You can read it, but not change it until this is fixed.")
    expect(host.querySelector('button')).toBeNull()
  })
})

describe('the missing-source band', () => {
  it('T-U-016 one missing source of several reads as the Requirements say, path and full stops included', async () => {
    const row: ItemSourceRow = { id: 'calls', kind: 'file', title: 'Call log', meaning: 'Calls made', path: '/Users/sam/Shared/Sales/calls.csv', state: 'missing',
      access: 'read-write', canWrite: true, formats: ['csv'], unavailableActions: ['Logging calls'] }
    await act(async () => { root.render(<ExtensionBand reasons={[]} kindLabel="board" extensionName="CRM" missing={[row]} sourceTarget={{ workspaceId: 'ws', itemId: 'crm_1' }} />) })
    const lines = [...bands()[0].querySelectorAll('p')].map(p => p.textContent)
    expect(lines).toStrictEqual(["Call log can't be found. It was at /Users/sam/Shared/Sales/calls.csv.", 'Logging calls is unavailable.'])
    expect(host.querySelector('button')!.textContent).toBe('Locate…')
  })
})

describe('the band about a change stopped part way through', () => {
  const one: InterruptedChangeNotice = { change: 'ch_00000000000000a1', files: ['calls.csv'], putBack: true }
  const several: InterruptedChangeNotice = { change: 'ch_00000000000000a2', files: ['calls.csv', 'contacts.xlsx'], putBack: false }
  async function show(interrupted: InterruptedChangeNotice[], onDismissInterrupted = vi.fn(async () => true), more: Partial<Parameters<typeof ExtensionBand>[0]> = {}) {
    await act(async () => { root.render(<ExtensionBand reasons={['archived']} kindLabel="board" extensionName="CRM" interrupted={interrupted} onDismissInterrupted={onDismissInterrupted} {...more} />) })
    return onDismissInterrupted
  }

  it('names the one file left as it is, says the rest was put back, and sits above the shipped reasons', async () => {
    await show([one])
    expect(bands()).toHaveLength(1)
    expect(bands()[0].getAttribute('data-extension-band')).toBe('interrupted-change')
    expect(bands()[0].querySelector('p')!.textContent).toBe(
      `${BRAND.name} stopped before it finished a change. calls.csv changed since then, so it was left as it is. Everything else was put back.`)
    expect(bands()[0].querySelector('p')!.textContent).toBe(
      `${t('extensions:bands.interrupted', { count: 1, files: ['calls.csv'] })} ${t('extensions:bands.interruptedPutBack')}`)
    expect(host.querySelector('button')!.textContent).toBe(t('extensions:bands.dismiss'))
  })

  it('names several files in one sentence, each once across changes', async () => {
    await show([several, { ...one, putBack: false }])
    expect(bands()[0].querySelector('p')!.textContent).toBe(
      `${BRAND.name} stopped before it finished a change. calls.csv and contacts.xlsx changed since then, so they were left as they are.`)
  })

  it('sets each file name, and nothing else, in 600 --text-primary', async () => {
    await show([several, { ...one, files: ['notes.md', 'calls.csv'] }])
    const text = bands()[0].querySelector('p')!, names = [...text.querySelectorAll('strong')]
    expect(names.map(name => name.textContent)).toStrictEqual(['calls.csv', 'contacts.xlsx', 'notes.md'])
    for (const name of names) expect(name.className.split(' ').sort()).toStrictEqual(['font-semibold', 'text-primary'])
    expect(text.children).toHaveLength(3)
    expect(text.textContent).toBe(`${BRAND.name} stopped before it finished a change. calls.csv, contacts.xlsx, and notes.md changed since then, so they were left as they are. Everything else was put back.`)
  })

  it.each(['<b>a</b> & "b".csv', '</strong><img src=x>.csv', '{{appName}} $t(extensions:bands.dismiss).csv', '\uE0000\uE001.csv', '&amp;lt;.csv', 'データ – ②.csv'])('shows a name as the text it is: %s', async file => {
    await show([{ ...one, files: [file, 'other.csv'], putBack: false }])
    const text = bands()[0].querySelector('p')!
    expect([...text.querySelectorAll('strong')].map(name => name.textContent)).toStrictEqual([file, 'other.csv'])
    expect(text.querySelector('b, img')).toBeNull()
    expect(text.textContent).toBe(`${BRAND.name} stopped before it finished a change. ${file} and other.csv changed since then, so they were left as they are.`)
  })

  it('goes on Dismiss and stays gone once the item no longer holds it', async () => {
    const dismiss = await show([one])
    await act(async () => { host.querySelector('button')!.click() })
    expect(dismiss).toHaveBeenCalledTimes(1)
    // Gone at once: the archived band is next.
    expect(bands().map(band => band.getAttribute('data-extension-band'))).toStrictEqual(['archived'])
    // The item's view comes back without it, and it stays gone.
    await show([], dismiss)
    expect(bands().map(band => band.getAttribute('data-extension-band'))).toStrictEqual(['archived'])
  })

  it('comes back when the dismissal could not be kept', async () => {
    await show([one], vi.fn(async () => false))
    await act(async () => { host.querySelector('button')!.click() })
    expect(bands()[0].getAttribute('data-extension-band')).toBe('interrupted-change')
  })

  it('shows nothing when no file was left as it is', async () => {
    await show([], undefined, { reasons: [] })
    expect(bands()).toHaveLength(0)
  })

  it('waits below a missing source', async () => {
    const row: ItemSourceRow = { id: 'calls', kind: 'file', title: 'Call log', meaning: 'Calls made', path: '/Users/sam/calls.csv', state: 'missing',
      access: 'read-write', canWrite: true, formats: ['csv'], unavailableActions: [] }
    await show([one], undefined, { missing: [row], sourceTarget: { workspaceId: 'ws', itemId: 'crm_1' } })
    expect(bands().map(band => band.getAttribute('data-extension-band'))).toStrictEqual(['source-missing'])
  })
})

describe('the band for a file still downloading from its cloud service', () => {
  const row = (issue: ItemSourceRow['issue']): ItemSourceRow => ({ id: 'contacts', kind: 'file', title: 'Contacts sheet', meaning: 'Contacts', path: '/Users/sam/Library/Mobile Documents/com~apple~CloudDocs/contacts.xlsx',
    state: 'connected', access: 'read-write', canWrite: true, formats: ['xlsx'], unavailableActions: [], issue })
  it('T-U-152 shows the downloading message, above another source\'s issue, with no button', async () => {
    const downloading = t('sources:placeholder.downloadingFrom', { file: 'contacts.xlsx', service: t('sources:placeholder.services.icloud') })
    expect(downloading).toBe('contacts.xlsx is still downloading from iCloud Drive…')
    const other = { ...row({ code: 'open-elsewhere', message: 'calls.csv is open in another app.' }), id: 'calls' }
    await act(async () => { root.render(<ExtensionBand reasons={['archived']} kindLabel="board" extensionName="CRM" sources={[other, row({ code: 'downloading', message: downloading })]} />) })
    expect(bands().map(band => band.getAttribute('data-extension-band'))).toStrictEqual(['downloading'])
    expect(bands()[0].textContent).toBe(downloading)
    expect(host.querySelector('button')).toBeNull()
  })
  it('T-U-153 after the time limit, shows the plain could-not-download message', async () => {
    const message = t('sources:placeholder.notDownloaded', { file: 'contacts.xlsx' })
    await act(async () => { root.render(<ExtensionBand reasons={[]} kindLabel="board" extensionName="CRM" sources={[row({ code: 'download-failed', message })]} />) })
    expect(bands()[0].getAttribute('data-extension-band')).toBe('download-failed')
    expect(bands()[0].textContent).toBe("contacts.xlsx couldn't be downloaded. Try again, or open it once in its app.")
  })
})
