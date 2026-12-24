import { expect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ProfileContext } from './profileLane'
import { collectorFor, collectGarbage, snapshot, positiveNumber } from './profileLane'
import { processObservation, observeCycleExit } from './profileProcesses'
import { installFauxResponder, startPiPanel } from './faux-pi'
import { summarizeSamples, lifecycleTrends, MB } from '../../scripts/profile/stats.mjs'
import { readDetached, retentionDiff } from '../../scripts/profile/heap.mjs'
import { writeProfileReport } from '../../scripts/profile-report.mjs'
import { startListenerListing } from './profileListeners'
export const panelTypes = ['terminal', 'browser', 'editor', 'canvas', 'cate-agent', 'kanban', 'map', 'outline', 'document', 'extension', 'search', 'contextReadout'] as const
export type PanelKind = typeof panelTypes[number]
export async function preparePanel(f: ProfileContext, type: PanelKind) {
  const html = path.join(f.workspace, 'page.html'); writeFileSync(html, '<title>Profile fixture</title><main>Local browser content</main>')
  const pdf = path.join(f.workspace, 'profile.pdf')
  if (type === 'document') {
    const stream = 'BT /F1 12 Tf 20 100 Td (Profile document) Tj ET'
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
    let data = '%PDF-1.4\n'; const offsets = [0]
    objects.forEach((object, i) => { offsets.push(Buffer.byteLength(data)); data += `${i + 1} 0 obj\n${object}\nendobj\n` })
    const xref = Buffer.byteLength(data)
    data += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n ').join('\n')}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
    writeFileSync(pdf, data)
  }
  const outlineFile = path.join(f.workspace, 'outline.md')
  if (type === 'outline') writeFileSync(outlineFile, '# Profile outline\n\n## Details\n')
  // The agent is created the way a user creates one: panel, then a first turn. That
  // gives Pi the `cate-direct:<chat>` session that closing the panel disposes; the
  // harness's createCateAgent starts a session under a key no close path owns.
  const agentFixture = type === 'cate-agent' ? { ...f, userData: await f.app.evaluate(({ app }) => app.getPath('userData')) } : null
  if (agentFixture) await installFauxResponder(agentFixture, "() => fauxAssistantMessage('Profile lifecycle response.')", 100)
  return async () => {
    if (agentFixture) {
      const agent = await startPiPanel(agentFixture, { x: 150, y: 150 }, 'Answer the local profile provider.')
      await expect(agent.surface.locator('[data-message-role="assistant"]').first()).toBeVisible({ timeout: 30_000 })
      await expect(agent.surface.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 30_000 })
      await f.page.waitForTimeout(500)
      return agent.panelId
    }
    if (type === 'canvas') {
      const before = await f.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
      await f.page.evaluate(() => { window.__cateE2E!.createCanvasPanel({ x: 150, y: 150 }) })
      await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())).not.toBe(before)
      return (await f.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()))!
    }
    if (type === 'outline') {
      const editor = await f.page.evaluate(file => window.__cateE2E!.openFile(file, { x: 100, y: 100 }), outlineFile)
      await f.page.locator(`[data-panel-host="${editor}"] .monaco-editor`).waitFor()
      await f.page.locator(`[data-node-id]`).filter({ has: f.page.locator(`[data-panel-host="${editor}"]`) })
        .getByRole('button', { name: 'Outline', exact: true }).click()
      await f.page.locator(`[data-editor-outline="${editor}"]`).waitFor()
      return editor!
    }
    const result = await f.page.evaluate(async ({ type, url, pdf }) => {
      const h = window.__cateE2E!, point = { x: 150, y: 150 }
      let hint: string | null = null
      if (type === 'terminal') hint = h.createTerminal(point)
      if (type === 'browser') hint = h.createBrowser(point, url)
      if (type === 'editor') hint = h.createEditor(point)
      if (type === 'document') hint = h.openFile(pdf, point)
      if (type === 'kanban' || type === 'map') hint = await h.createRelationResource(type, point)
      return h.nodes().find(n => n.id === hint)?.panelId ?? hint
    }, { type, url: pathToFileURL(html).href, pdf })
    if (!result) throw new Error(`${type}: harness returned no panel identity`)
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.panelExists(id), result)).toBe(true)
    if (type === 'terminal') await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.terminalStartupState(id).ready, result), { timeout: 15000 }).toBe(true)
    if (type === 'browser') await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserReady(id), result), { timeout: 15000 }).toBe(true)
    await f.page.locator(`[data-panel-host="${result}"]`).first().waitFor({ state: 'attached' })
    await f.page.waitForTimeout(500)
    return result
  }
}
export async function lifecycle(f: ProfileContext, type: PanelKind, afterClose?: (cycle: number) => Promise<void>) {
  const listenerType = process.env.PROFILE_LISTENERS
  if (listenerType && !panelTypes.includes(listenerType as PanelKind)) throw new Error('PROFILE_LISTENERS must name a panel type')
  const count = positiveNumber('PROFILE_CYCLES', 15, true)
  if (count < 2) throw new Error('PROFILE_CYCLES must be at least 2 for first/last snapshots')
  const heapThresholdMB = positiveNumber('PROFILE_HEAP_THRESHOLD_MB', 2)
  const domThreshold = positiveNumber('PROFILE_DOM_THRESHOLD', 50)
  const samples: any[] = [], snapshots: string[] = [], processExit: any[] = []
  let status = 'complete', skippedReason: string | null = null
  const capability = await f.page.evaluate(type => {
    const h = window.__cateE2E as any
    const names: Record<string, string> = { terminal: 'createTerminal', browser: 'createBrowser', editor: 'createEditor', canvas: 'createCanvasPanel', 'cate-agent': 'createCateAgentPanel', kanban: 'createRelationResource', map: 'createRelationResource', outline: 'openFile', document: 'openFile' }
    return typeof h?.[names[type]] === 'function'
  }, type)
  if (!capability) {
    const reasons: Record<string, string> = {
      extension: 'No extension registered in this isolated fixture; createExtensionPanel requires a registered extension and panel definition.',
      search: 'Harness opens a search overlay; it has no pinned search panel constructor.',
      contextReadout: 'No contextReadout panel constructor exposed by the harness.',
    }
    skippedReason = reasons[type] ?? `Harness cannot create ${type}`; status = 'skipped'
    f.save('lifecycle', { panelType: type, status, skippedReason, samples, summary: {} })
    await f.capture('report', async () => writeProfileReport(process.env.CATE_PROFILE_OUT ?? '/tmp/cate-profile'))
    f.info.skip(true, skippedReason)
    return null
  }
  const create = await preparePanel(f, type)
  const collector = await collectorFor(f)
  const session = await f.capture('CDP attachment', () => f.page.context().newCDPSession(f.page))
  let detached: any = null, retention: any = null
  const listenerListing = session && listenerType === type ? await f.capture('listener setup', () => startListenerListing(f, session)) : null
  type ListenerCapture = Awaited<ReturnType<NonNullable<typeof listenerListing>['capture']>>
  let listenersBefore: ListenerCapture | null = null
  let listenersAfter: ListenerCapture | null = null
  try {
    if (!collector || !session) { status = 'incomplete' }
    else for (let cycle = -2; cycle < count; cycle++) {
      if (cycle === 0 && listenerListing) listenersBefore = await f.capture('listeners before measured cycles', () => listenerListing.capture())
      const baseline = await f.capture('processes before creation', () => processObservation(f))
      const id = await create()
      if (cycle === -1 && listenerListing) await f.capture('listener panel ancestors', () => listenerListing.rememberAncestors(id))
      const beforeClose = await f.capture('processes before close', () => processObservation(f))
      const closedAt = performance.now()
      await f.page.evaluate(id => window.__cateE2E!.closePanel(id), id)
      await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.panelExists(id), id)).toBe(false)
      const observation = baseline && beforeClose ? await observeCycleExit(f, baseline, beforeClose, closedAt) : null
      processExit.push({ phase: cycle < 0 ? 'warmup' : 'measured', cycle: cycle < 0 ? cycle + 3 : cycle + 1, observation })
      await f.page.waitForTimeout(350)
      if (cycle >= 0 && afterClose) await afterClose(cycle)
      const gcComplete = await f.capture('forced GC', async () => { await collectGarbage(session, f.page); return true })
      const sample = await collector.sample(`cycle-${cycle + 1}`)
      if (cycle >= 0 && sample) samples.push({ ...sample, cycleValidity: { gcComplete: gcComplete === true } })
      if (cycle === 0 || cycle === count - 1) {
        const file = await f.capture('heap snapshot', () => snapshot(session, path.join(f.dir, cycle === 0 ? 'first.heapsnapshot' : 'last.heapsnapshot'), f.env), 95_000)
        if (file) snapshots.push(file)
        else { status = 'incomplete'; break } // A failed snapshot invalidates this CDP stream.
      }
      if (cycle === count - 1 && listenerListing) listenersAfter = await f.capture('listeners after measured cycles', () => listenerListing.capture())
    }
  } finally {
    if (listenerListing) await f.capture('listener cleanup', () => listenerListing.stop())
    await collector?.stop()
    if (session) await f.capture('CDP cleanup', () => session.detach().catch(() => {}))
  }
  for (const error of collector?.artifact.errors ?? []) f.errors.push({ source: `telemetry.${error.source}`, message: error.message })
  const summary = summarizeSamples(samples)
  if (snapshots.length === 2) {
    detached = await f.capture('detached DOM', async () => ({ first: readDetached(snapshots[0]), last: readDetached(snapshots[1]) }))
    if ((summary.heapUsedBytes.growth ?? -Infinity) > heapThresholdMB * MB || (summary.domNodes.growth ?? -Infinity) > domThreshold) {
      retention = await f.capture('retention diff', () => retentionDiff(snapshots[0], snapshots[1]), 90_000)
    }
  }
  if (f.errors.length || samples.length !== count) status = 'incomplete'
  const file = f.save('lifecycle', { analysisVersion: 2, panelType: type, status, skippedReason, count, warmupCycles: 2, listeners: listenerListing ? listenerListing.summarize(listenersBefore, listenersAfter) : null, processExit, trends: lifecycleTrends(samples, count), thresholds: { heapThresholdMB, domThreshold }, samples, summary, snapshots, detached, retention, retentionSemantics: 'Union of retained subtrees within each constructor; constructor rows overlap and must not be added together.' })
  await f.capture('attachment', () => f.info.attach('lifecycle', { path: file, contentType: 'application/json' }))
  await f.capture('report', async () => writeProfileReport(process.env.CATE_PROFILE_OUT ?? '/tmp/cate-profile'))
  return { summary, detached, retention, status, file }
}
