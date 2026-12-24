import { expect } from '@playwright/test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { profileTest as test, positiveNumber } from './fixtures/profileLane'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { processObservation } from './fixtures/profileProcesses'
import { footprint, summarize } from '../scripts/profile/agent-footprint.mjs'
import { startCpu } from './fixtures/profileCpu'

const exec = promisify(execFile)
test('retained real agents sleep and wake', async ({ profile: f }) => {
  test.setTimeout(180000)
  const enabled = process.env.CATE_AGENT_SLEEP_MS !== '0'
  const count = positiveNumber('PROFILE_AGENTS', 5, true)
  const fixture = { ...f, userData: await f.app.evaluate(({ app }) => app.getPath('userData')) }
  await installFauxResponder(fixture, "() => fauxAssistantMessage('Scripted local response, full context retained.')", 1000)
  await f.page.evaluate(() => {
    const errors: string[] = []
    ;(window as any).__sleepStartupErrors = errors
    window.electronAPI.onAgentEvent(({ event }) => { if (event.type === 'error') errors.push(String(event.message)) })
  })
  const agents: Awaited<ReturnType<typeof startPiPanel>>[] = []
  try {
    for (let i = 0; i < count; i++) {
      const a = await startPiPanel(fixture, { x: 120 + i * 600, y: 500 }, 'Remember the token marigold.')
      agents.push(a)
      await expect.poll(() => a.surface.locator('[data-message-role="assistant"]').count(), { timeout: 30000 }).toBe(1)
    }
  } catch (error) {
    const errors = await f.page.evaluate(() => (window as any).__sleepStartupErrors as string[])
    f.save('startup-diagnostic', { errors })
    throw new Error(`Initial scripted Pi turn failed: ${errors.join('\n')}\n${String(error)}`)
  }
  const processes = async () => {
    const rows = await processObservation(f)
    // argv can contain a multiline inline role prompt. Read each PID as one
    // command instead of treating continuation lines as separate ps records.
    // Pi also changes its process title to `pi` once initialized.
    const commands = await Promise.all(rows.map(async (row: { pid: number }) => {
      const { stdout } = await exec('ps', ['-p', String(row.pid), '-o', 'command=']).catch(() => ({ stdout: '' }))
      return stdout
    }))
    const pi = rows.filter((_row: { pid: number }, index: number) => commands[index].includes('--mode rpc') || commands[index].trim() === 'pi')
    return { rows, pi }
  }
  await expect.poll(async () => (await processes()).pi.length, { timeout: 20000 }).toBe(enabled ? 0 : count)
  const idle = await processes()
  const sizes = await Promise.all(idle.rows.filter((row: { pid: number }) => row.pid !== f.app.process().pid).map((row: { pid: number }) => footprint(row.pid)))
  const idleFootprint = sizes.every(size => size !== null) ? sizes.reduce((sum, size) => sum + size, 0) : null
  const cpuStop = await startCpu(f, { scenario: 'idle with sleeping chats', agents: count, sleeping: enabled })
  await f.page.waitForTimeout(30000)
  const cpu = await cpuStop()
  const samples: Array<{ acceptedMs: number; firstTokenMs: number; sleeping: boolean }> = []
  const a = agents[0]
  const measure = (sleeping: boolean) => f.page.evaluate(async ({ chatId, sleeping }) => {
    const key = `cate-direct:${chatId}`
    const began = performance.now()
    let firstTokenMs = -1
    let finish!: () => void
    const settled = new Promise<void>(resolve => { finish = resolve })
    const off = window.electronAPI.onAgentEvent(({ panelId, event }) => {
      if (panelId !== key) return
      if (event.type === 'message_update' && (event as any).assistantMessageEvent?.type === 'text_delta' && firstTokenMs < 0) firstTokenMs = performance.now() - began
      if (event.type === 'agent_settled') finish()
    })
    try {
      await window.electronAPI.agentPrompt(key, 'Recall marigold and reply briefly.')
      const acceptedMs = performance.now() - began
      await Promise.race([settled, new Promise((_, reject) => setTimeout(() => reject(new Error('Scripted turn did not settle')), 15000))])
      return { acceptedMs, firstTokenMs, sleeping }
    } finally { off() }
  }, { chatId: a.chatId, sleeping })
  for (let i = 0; i < 10; i++) {
    if (enabled) await expect.poll(async () => (await processes()).pi.length, { timeout: 10000 }).toBe(0)
    samples.push(await measure(enabled))
    samples.push(await measure(false))
  }
  const summary = (sleeping: boolean) => {
    const rows = samples.filter(row => row.sleeping === sleeping)
    return { acceptedMs: summarize(rows.map(row => row.acceptedMs)), firstTokenMs: summarize(rows.map(row => row.firstTokenMs)) }
  }
  f.save('agent-sleep', { enabled, agents: count, piProcesses: idle.pi.length, descendantFootprintMiB: idleFootprint,
    idleMainShare: cpu?.main?.idleShare, wake: summary(true), awake: summary(false), samples,
    note: 'Real Pi with a local deterministic provider. Other development Cate instances were left running.' })
  expect(samples.every(row => row.firstTokenMs >= 0)).toBe(true)
  if (enabled) {
    expect(summary(true).acceptedMs.median).toBeLessThanOrEqual(1500)
    expect(summary(true).acceptedMs.max).toBeLessThanOrEqual(3000)
    expect(cpu?.main?.idleShare).toBeGreaterThanOrEqual(0.98)
  }
})
