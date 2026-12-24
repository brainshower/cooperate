import { expect } from '@playwright/test'
import type { ProfileContext } from './profileLane'
import { installFauxResponder, startPiPanel } from './faux-pi'
import { seedStreamingAgents, streamingTurn, stopStreaming } from './profileStreaming'
export async function soakAgents(f: ProfileContext, count: number, mode: string) {
  if (!['intercepted', 'real-pi'].includes(mode)) throw new Error('PROFILE_AGENT_MODE must be intercepted or real-pi')
  if (mode === 'intercepted') {
    const agents = await seedStreamingAgents(f, count)
    return {
      mode, warmupTurns: 0,
      turn: () => streamingTurn(f, agents),
      ready: async () => (await Promise.all(agents.map(a => f.page.locator(`[data-panel-host="${a.panelId}"] textarea`).first().isEnabled()))).every(Boolean),
      stats: () => f.app.evaluate(() => (globalThis as any).__profileStreamStats),
      stop: () => stopStreaming(f),
    }
  }
  const fixture = { ...f, userData: await f.app.evaluate(({ app }) => app.getPath('userData')) }
  // Real Pi/RPC lifecycle, local deterministic provider: no coding IPC interception.
  await installFauxResponder(fixture, "() => fauxAssistantMessage('Profile real Pi response. '.repeat(16))", 100)
  const agents: Awaited<ReturnType<typeof startPiPanel>>[] = []
  for (let i = 0; i < count; i++) agents.push(await startPiPanel(fixture, { x: 120 + i * 600, y: 800 }, 'Warm up the local profile provider.'))
  const pending = new Map<string, number>()
  const stats = { turns: 0, completed: 0, chunks: null }
  const ready = async () => {
    let all = true
    for (const a of agents) {
      const messages = await a.surface.locator('[data-message-role="assistant"]').count()
      const idle = await a.surface.getByRole('button', { name: 'Stop', exact: true }).count() === 0
      if (!idle || !messages) all = false
      if (idle && messages >= (pending.get(a.chatId) ?? Infinity)) { pending.delete(a.chatId); stats.completed++ }
    }
    return all && pending.size === 0
  }
  await expect.poll(ready, { timeout: 30000 }).toBe(true)
  return {
    mode, warmupTurns: count, ready,
    turn: async () => {
      for (const a of agents) {
        if (pending.has(a.chatId)) continue
        pending.set(a.chatId, await a.surface.locator('[data-message-role="assistant"]').count() + 1)
        await f.page.evaluate(id => window.electronAPI.agentPrompt(`cate-direct:${id}`, 'Produce another local profile response.'), a.chatId)
        stats.turns++
      }
    },
    stats: async () => { await ready(); return { ...stats } },
    // App fixture shutdown owns the real Pi sessions; don't replace disposal IPC.
    stop: async () => {},
  }
}
