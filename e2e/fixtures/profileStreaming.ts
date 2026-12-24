import { expect } from '@playwright/test'
import type { ProfileContext } from './profileLane'

/** The context-pi intercept pattern, extended with deterministic timed IPC events. */
export type StreamingOptions = { chunkIntervalMs?: number; chunks?: string[]; holdCompletion?: boolean }
export async function installStreaming(f: ProfileContext, intervalOrOptions: number | StreamingOptions = 200) {
  const options = typeof intervalOrOptions === 'number' ? { chunkIntervalMs: intervalOrOptions } : intervalOrOptions
  const chunks = options.chunks ?? Array.from({ length: 20 }, (_, i) => `Profile streaming chunk ${i + 1}. `)
  if (!chunks.length) throw new Error('Streaming fixture requires at least one chunk')
  await f.app.evaluate(({ ipcMain, BrowserWindow }, { chunkIntervalMs, chunks, holdCompletion }) => {
    const g = globalThis as any
    g.__profileStreamStats = { turns: 0, chunks: 0, completed: 0 }
    g.__profileStreams = new Map<string, ReturnType<typeof setInterval>>()
    g.__profileFinishStreams = new Map<string, () => void>()
    const replace = (channel: string, handler: (...args: any[]) => any) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler) }
    replace('auth:status', () => [{ id: 'scroll-fixture', connected: true }])
    replace('auth:verify', () => ({ id: 'scroll-fixture', health: 'ok' }))
    replace('coding:create', () => ({ ok: true }))
    replace('coding:listModels', () => [{ provider: 'scroll-fixture', id: 'fixture', label: 'Profile fixture' }])
    for (const channel of ['coding:setAutoCompaction', 'coding:setThinkingLevel', 'coding:setModel', 'coding:dispose']) replace(channel, () => undefined)
    replace('coding:getCommands', () => [])
    replace('coding:getState', () => ({}))
    replace('coding:getSessionStats', () => null)
    replace('coding:stop', () => ({ steering: [], followUp: [] }))
    replace('coding:prompt', (ipc, panelId: string) => {
      g.__profileStreamStats.turns++
      const send = (event: any) => { if (!ipc.sender.isDestroyed()) ipc.sender.send('coding:event', { panelId, event }) }
      clearInterval(g.__profileStreams.get(panelId))
      send({ type: 'agent_start' }); send({ type: 'message_start', message: { role: 'assistant' } })
      let chunk = 0
      const finish = () => {
        g.__profileFinishStreams.delete(panelId); g.__profileStreamStats.completed++
        send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } })
        send({ type: 'agent_end' }); send({ type: 'agent_settled' })
      }
      const timer = setInterval(() => {
        if (ipc.sender.isDestroyed()) { clearInterval(timer); g.__profileStreams.delete(panelId); return }
        g.__profileStreamStats.chunks++
        send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: chunks[chunk++] } })
        if (chunk === chunks.length) {
          clearInterval(timer); g.__profileStreams.delete(panelId)
          if (holdCompletion) g.__profileFinishStreams.set(panelId, finish)
          else finish()
        }
      }, chunkIntervalMs)
      g.__profileStreams.set(panelId, timer)
    })
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('auth:changed')
  }, { chunkIntervalMs: options.chunkIntervalMs ?? 200, chunks, holdCompletion: options.holdCompletion ?? false })
}
export async function seedStreamingAgents(f: ProfileContext, count: number, chunkIntervalMs = 200) {
  await installStreaming(f, chunkIntervalMs)
  const agents: { panelId: string; chatId: string; nodeId: string }[] = []
  for (let i = 0; i < count; i++) {
    const agent = await f.page.evaluate(i => window.__cateE2E!.seedCateAgentChat({ x: 120 + i * 600, y: 800 }, [{ id: `profile-user-${i}`, type: 'user', text: 'Produce a scripted profile turn.' }]), i)
    agents.push(agent)
    await expect(f.page.locator(`[data-panel-host="${agent.panelId}"] textarea`).first()).toBeEnabled({ timeout: 15000 })
  }
  return agents
}
export async function streamingTurn(f: ProfileContext, agents: { chatId: string }[]) {
  await f.page.evaluate(async ids => {
    for (const id of ids) await window.electronAPI.agentPrompt(`cate-direct:${id}`, 'Scripted profile turn')
  }, agents.map(a => a.chatId))
}
export async function stopStreaming(f: ProfileContext) {
  await f.capture('stop streaming', () => f.app.evaluate(() => {
    const g = globalThis as any
    for (const timer of g.__profileStreams?.values() ?? []) clearInterval(timer)
    g.__profileStreams?.clear()
    g.__profileFinishStreams?.clear()
  }))
}
