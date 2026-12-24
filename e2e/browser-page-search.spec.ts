// Browser page search — FTS5 search, bounded section reads, handle invalidation — Phase: none, a smaller feature
// NO-TRACE: no requirement covers browser page search yet — flagged for Matt to place. The test proves
// `cooperate browser search` finds FTS5 hits within the limit, reads bounded sections, invalidates
// stale section handles on refresh and reload, honours read-disable, and leaves no workspace-search
// artifacts behind.
import { expect, test } from '@playwright/test'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { launchContextFixture } from './fixtures/context-app'
import { cate, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import type { BrowserPageSearchResult } from '../src/shared/browserPageSearch'

test('AUX-browser-page-search page search uses real FTS5, reads bounded sections and invalidates handles on reload', async () => {
  const f = await launchContextFixture()
  try {
    const url = `file://${f.file('search-fixture.html', `<html><head><title>Product guide</title></head><body><article>
      <h1>Product guide</h1><h2>Pricing</h2><p>${'Seats cost ten dollars monthly. '.repeat(200)}</p>
      <h2>History</h2><p>${'Our company began with a small team building useful software. '.repeat(80)}</p>
      </article></body></html>`)}`
    const { panelId } = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'open', url, '--json'))
    await f.page.evaluate(async () => { await window.electronAPI.settingsSet('cliBrowserControlEnabled', false) })
    const search = async (...flags: string[]) => JSON.parse(await runCate(f.page, f.terminal, 'browser', 'search', 'seat', '--panel', panelId, '--limit', '2', '--json', ...flags)) as BrowserPageSearchResult
    const result = await search()
    expect(result.panelId).toBe(panelId)
    expect(result.hits.length).toBeGreaterThan(0)
    expect(result.hits.length).toBeLessThanOrEqual(2)
    expect(result.hits.every(hit => hit.snippet.length <= 240)).toBe(true)
    const handle = result.hits[0].section
    const section = await runCate(f.page, f.terminal, 'browser', 'read', '--section', handle, '--panel', panelId)
    expect(section).toContain('Seats cost ten dollars')
    expect(section).not.toContain('Our company began')
    const body = section.slice(section.indexOf('\n\n') + 2)
    expect([...body].length).toBeLessThanOrEqual(4000)
    expect((await search()).hits[0].section).toBe(handle)
    expect((await search('--refresh')).hits[0].section).not.toBe(handle)
    const stale = await runInCateTerminal(f.page, f.terminal, cate('browser', 'read', '--section', handle, '--panel', panelId))
    expect(stale.code).not.toBe(0); expect(stale.output).toContain('stale-section')
    const current = (await search()).hits[0].section
    await runCate(f.page, f.terminal, 'browser', 'reload', '--panel', panelId)
    const reloaded = await runInCateTerminal(f.page, f.terminal, cate('browser', 'read', '--section', current, '--panel', panelId))
    expect(reloaded.code).not.toBe(0); expect(reloaded.output).toContain('stale-section')
    const next = await search()
    expect(next.hits[0].section).not.toBe(current)
    await f.page.evaluate(async () => { await window.electronAPI.settingsSet('cliBrowserReadEnabled', false) })
    const denied = await runInCateTerminal(f.page, f.terminal, cate('browser', 'search', 'pricing', '--panel', panelId))
    expect(denied.code).not.toBe(0); expect(denied.output).toContain('browser-read-disabled')
    expect(existsSync(path.join(f.workspace, '.cooperate', 'workspace-search.sqlite'))).toBe(false)
    expect(readdirSync(f.workspace).filter(name => name.endsWith('.md'))).toEqual([])
  } finally { await f.close() }
})
