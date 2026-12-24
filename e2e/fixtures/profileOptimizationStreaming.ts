import { expect } from '@playwright/test'
import type { CDPSession } from 'playwright'
import type { ProfileContext } from './profileLane'
import { positiveNumber } from './profileLane'
import { installStreaming, streamingTurn, stopStreaming } from './profileStreaming'
import { startCpu } from './profileCpu'
import { preparePanel } from './profilePanels'
import { writeProfileReport } from '../../scripts/profile-report.mjs'
import { sourceOffset, streamingRenderCounts } from '../../scripts/profile/streaming.mjs'

/** Complete Markdown constructs recur as the single message grows. */
export function longMarkdownChunks(count: number): string[] {
  const parts = [
    '\n\nA profiling paragraph with **bold**, *emphasis*, and `inline code`. ',
    '\n\n- First list item\n- Second list item\n- Third list item\n',
    '\n\n```typescript\nconst value = 42\nconsole.log(value)\n```\n',
    '\n\n| Name | Value |\n| --- | --- |\n| Alpha | 42 |\n| Beta | 84 |\n',
  ]
  return Array.from({ length: count }, (_, i) => `${parts[i % parts.length]}\n\nParagraph ${i + 1} completes this chunk.\n`)
}

// Locate the actual react-markdown function through React's existing host fiber.
// This only inspects the test page; it neither changes app source nor patches React.
async function markdownFunction(session: CDPSession, panelId: string) {
  await session.send('Runtime.enable')
  await session.send('Debugger.enable')
  const remote = await session.send('Runtime.evaluate', { expression: `(() => {
    const el = document.querySelector('[data-panel-host="${panelId}"] .agent-markdown');
    const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
    const visit = f => {
      if (!f) return null;
      if (typeof f.type === 'function' && Array.isArray(f.memoizedProps?.remarkPlugins)) return f.type;
      return visit(f.child) || visit(f.sibling);
    };
    return visit(el[key].child);
  })()`, objectGroup: 'profile-markdown-function' })
  if (!remote.result.objectId) throw new Error('Cannot find the ReactMarkdown render function')
  const properties = await session.send('Runtime.getProperties', { objectId: remote.result.objectId })
  const location = properties.internalProperties?.find(p => p.name === '[[FunctionLocation]]')?.value?.value
  if (!location) throw new Error('ReactMarkdown function has no CDP source location')
  const { scriptSource } = await session.send('Debugger.getScriptSource', { scriptId: location.scriptId })
  const offset = sourceOffset(scriptSource, location.lineNumber, location.columnNumber)
  await session.send('Runtime.releaseObjectGroup', { objectGroup: 'profile-markdown-function' })
  await session.send('Debugger.disable')
  return { scriptId: location.scriptId as string, offset }
}

async function installFrameCounter(f: ProfileContext, chatId: string) {
  await f.page.evaluate(chatId => {
    const g = window as any
    const stats = { chunks: 0, frames: 0, active: false, startedAt: 0, endedAt: 0, text: '' }
    let frame = 0
    const tick = () => { if (stats.active) stats.frames++; frame = requestAnimationFrame(tick) }
    const off = window.electronAPI.onAgentEvent(({ panelId, event }: any) => {
      if (panelId !== `cate-direct:${chatId}`) return
      if (event.type === 'message_start') { stats.active = true; stats.startedAt = performance.now() }
      if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') {
        stats.chunks++; stats.text += event.assistantMessageEvent.delta
      }
      if (event.type === 'message_end') { stats.active = false; stats.endedAt = performance.now() }
    })
    frame = requestAnimationFrame(tick)
    g.__profileReplyFrames = stats
    g.__profileReplyFrameCleanup = () => { cancelAnimationFrame(frame); off() }
  }, chatId)
}

export async function optimizationStreaming(f: ProfileContext, browserChurn: boolean) {
  const count = positiveNumber('PROFILE_STREAM_CHUNKS', 400, true)
  const chunkIntervalMs = positiveNumber('PROFILE_STREAM_INTERVAL_MS', 2)
  const browsers = browserChurn ? positiveNumber('PROFILE_BROWSER_COUNT', 3, true) : 0
  const chunks = longMarkdownChunks(count)
  await installStreaming(f, { chunkIntervalMs, chunks, holdCompletion: true })
  const agent = await f.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({ x: 60, y: 60 }, [{ id: 'profile-probe', type: 'assistant', text: 'Markdown function probe.', streaming: false }]))
  await f.page.evaluate(id => window.__cateE2E!.resizeNode(id, { width: 660, height: 800 }), agent.nodeId)
  const host = f.page.locator(`[data-panel-host="${agent.panelId}"]`)
  await expect(host.locator('textarea').first()).toBeEnabled({ timeout: 15000 })
  await expect(host.locator('.agent-markdown').first()).toBeVisible()
  const session = await f.page.context().newCDPSession(f.page)
  let terminal: string | null = null
  let stopCpu: Awaited<ReturnType<typeof startCpu>> | undefined
  const workload = { scenario: browserChurn ? 'browser-churn' : 'long-stream', agentMode: 'intercepted', chunks: count, chunkIntervalMs, browsers, terminalPrinting: browserChurn }
  try {
    const target = await markdownFunction(session, agent.panelId)
    if (browserChurn) {
      const create = await preparePanel(f, 'browser')
      for (let i = 0; i < browsers; i++) {
        const id = await create()
        await f.page.evaluate(({ id, i }) => {
          const h = window.__cateE2E!, node = h.nodes().find(n => n.panelId === id)!
          h.moveNode(node.id, { x: 750 + i * 360, y: 60 }); h.resizeNode(node.id, { width: 340, height: 350 })
        }, { id, i })
      }
      terminal = await (await preparePanel(f, 'terminal'))()
      await f.page.evaluate(id => {
        const h = window.__cateE2E!, node = h.nodes().find(n => n.panelId === id)!
        h.moveNode(node.id, { x: 750, y: 480 })
      }, terminal)
    }
    const replay = async (coverage: boolean) => {
      await f.page.evaluate(id => window.__cateE2E!.setCateAgentChatMessages(id, []), agent.chatId)
      await expect(host.locator('.agent-markdown')).toHaveCount(0)
      await installFrameCounter(f, agent.chatId)
      if (coverage) await session.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
      else stopCpu = await startCpu(f, workload)
      if (terminal) await f.page.evaluate(id => {
        window.__cateE2E!.writeTerminal(id, "for i in {1..1000}; do printf 'profile output %s\\n' \"$i\"; sleep 0.01; done\n")
      }, terminal)
      await streamingTurn(f, [agent])
      await expect.poll(() => f.page.evaluate(() => (window as any).__profileReplyFrames.chunks), { timeout: Math.max(30000, count * chunkIntervalMs * 10) }).toBe(count)
      // Drain the final scheduled render while the message is still streaming.
      await f.page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      const beforeFinal = coverage ? await session.send('Profiler.takePreciseCoverage') : null
      const streamingFrames = await f.page.evaluate(() => ({ ...(window as any).__profileReplyFrames }))
      await f.app.evaluate(() => { for (const finish of (globalThis as any).__profileFinishStreams.values()) finish() })
      await expect.poll(() => f.page.evaluate(() => (window as any).__profileReplyFrames.active)).toBe(false)
      await expect(host.locator('.agent-markdown').last()).toContainText(`Paragraph ${count} completes this chunk.`)
      // Coverage counts calls to the shared function, so reject any other
      // Markdown instance that could contaminate this single-message replay.
      await expect(f.page.locator('.agent-markdown')).toHaveCount(1)
      const finalCoverage = coverage ? await session.send('Profiler.takePreciseCoverage') : null
      const counts = coverage ? streamingRenderCounts(beforeFinal, finalCoverage, target) : null
      const stats = await f.page.evaluate(() => {
        const g = window as any, stats = { ...g.__profileReplyFrames }; g.__profileReplyFrameCleanup(); return stats
      })
      expect(stats.text).toBe(chunks.join(''))
      const pinned = await host.locator('[data-pi-transcript]').evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight <= 4)
      expect(pinned).toBe(true)
      if (coverage) await session.send('Profiler.stopPreciseCoverage')
      else { await stopCpu!(); stopCpu = undefined }
      if (terminal) await f.page.evaluate(id => window.__cateE2E!.writeTerminal(id, '\u0003'), terminal)
      return { chunksDelivered: stats.chunks, streamingFrames: streamingFrames.frames, ...counts, pinnedToBottom: pinned, intervalMs: stats.endedAt - stats.startedAt }
    }
    await f.page.evaluate(id => window.__cateE2E!.setCateAgentChatMessages(id, []), agent.chatId)
    const cpuReplay = await replay(false)
    await session.send('Profiler.enable')
    const renderReplay = await replay(true)
    f.save('optimization-streaming', { samples: [], status: f.errors.length ? 'incomplete' : 'complete', workload, cpuReplay, renderReplay,
      renderCountMethod: 'CDP precise function coverage of the sole ReactMarkdown instance, identified through its React fiber and CDP function source location. Streaming calls and completion calls sampled separately. An omitted completion function means zero only after its exact range was verified in streaming coverage; target and presence metadata are recorded. Separate replay because precise coverage disables V8 optimization; CPU timings come only from the coverage-free replay. Frame interval includes two drain frames before explicit completion.' })
  } finally {
    await stopCpu?.()
    await f.page.evaluate(() => (window as any).__profileReplyFrameCleanup?.()).catch(() => {})
    await session.detach().catch(() => {})
    await stopStreaming(f)
    if (terminal) await f.page.evaluate(id => window.__cateE2E!.writeTerminal(id, '\u0003'), terminal).catch(() => {})
  }
  await f.capture('report', async () => writeProfileReport(process.env.CATE_PROFILE_OUT ?? '/tmp/cate-profile'))
}
