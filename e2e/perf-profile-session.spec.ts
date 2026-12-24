import { profileTest as test, positiveNumber } from './fixtures/profileLane'
import { seedTerminals, seedToTotal } from './fixtures/perfSeed'
import { preparePanel } from './fixtures/profilePanels'
import { seedStreamingAgents, streamingTurn, stopStreaming } from './fixtures/profileStreaming'
import { startCpu } from './fixtures/profileCpu'
import { writeProfileReport } from '../scripts/profile-report.mjs'
test('scripted main and renderer CPU session', async ({ profile: f }) => {
  test.setTimeout(180_000)
  const load = process.env.PROFILE_SESSION_LOAD ?? 'light'
  if (!['light', 'active'].includes(load)) throw new Error('PROFILE_SESSION_LOAD must be light or active')
  const active = load === 'active', stepMs = active ? 50 : 500, chunkIntervalMs = active ? 20 : 200
  await seedTerminals(f.page, 6)
  const editor = await (await preparePanel(f, 'editor'))()
  const secondEditor = await (await preparePanel(f, 'editor'))()
  await (await preparePanel(f, 'browser'))()
  const agents = await seedStreamingAgents(f, 1, chunkIntervalMs)
  await seedToTotal(f.page, 20)
  const stop = await startCpu(f, { load, agentMode: 'intercepted', canvasNodes: 20, stepMs, editorsUpdated: active ? 2 : 1, linesPerEdit: active ? 512 : 2, chunkIntervalMs, targetRendererIdleBelow: active ? 0.5 : null })
  try {
    const end = Date.now() + positiveNumber('PROFILE_SESSION_SECONDS', 20) * 1000
    let step = 0
    while (Date.now() < end) {
      if (step % (active ? 20 : 12) === 0) await streamingTurn(f, agents)
      await f.page.evaluate(({ step, editor, secondEditor, active }) => {
        const h = window.__cateE2E!
        h.setZoom(step % 2 ? 0.85 : 1); h.setViewport({ x: step % 2 ? -100 : 0, y: 0 })
        const text = active ? Array.from({ length: 512 }, (_, i) => `const value${i} = ${step + i};`).join('\n') : `// Profile edit ${step}\nconst value = ${step};\n`
        h.editorSetValue(editor, text)
        if (active) h.editorSetValue(secondEditor, text)
      }, { step, editor, secondEditor, active })
      await f.page.waitForTimeout(stepMs); step++
    }
  } finally { await stop(); await stopStreaming(f) }
  await f.capture('report', async () => writeProfileReport(process.env.CATE_PROFILE_OUT ?? '/tmp/cate-profile'))
})
