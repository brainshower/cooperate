// Called by agent-footprint.mjs --engine-experiment 1. No paid provider calls.
import { spawn } from 'node:child_process'
import { writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { footprint, prepare, summarize } from './agent-footprint.mjs'
import { BRAND } from '../brand.mjs'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const candidates = [
  { name: 'today', flags: [] },
  { name: 'young-4MiB', flags: ['--max-semi-space-size=4'] },
  { name: 'old-256MiB', flags: ['--max-old-space-size=256'] },
  { name: 'size-optimized', flags: ['--optimize-for-size'] },
  { name: 'gc-after-ready', flags: ['--expose-gc'], gc: true },
]

async function launch(source, candidate) {
  const fixture = await prepare(source, 'top-level')
  const provider = path.join(fixture.root, 'scripted.ts')
  const ai = path.resolve('node_modules/@earendil-works/pi-ai/dist/index.js')
  await writeFile(provider, `import {createFauxCore,fauxAssistantMessage} from ${JSON.stringify(ai)};
export default function(pi) {
  const faux=createFauxCore({provider:'faux',api:'faux',tokensPerSecond:1000,models:[{id:'faux-1',name:'Scripted'}]});
  faux.setResponses(Array.from({length:4},()=>fauxAssistantMessage('A deterministic local response.')));
  pi.registerProvider('faux',{baseUrl:'http://localhost:0',apiKey:'offline',api:faux.api,streamSimple:faux.streamSimple,models:faux.models});
  ${candidate.gc ? "pi.on('session_start',()=>{setTimeout(()=>globalThis.gc(),1000)})" : ''}
}`)
  const env = { ...process.env, HOME: fixture.home, PI_CODING_AGENT_DIR: fixture.agentDir, PI_OFFLINE: '1' }
  for (const key of ['ELECTRON_RUN_AS_NODE', `${BRAND.pinned.envPrefix}ALLOWED_TOOLS`, `${BRAND.pinned.envPrefix}API`, `${BRAND.pinned.envPrefix}TOKEN`, 'NODE_OPTIONS']) delete env[key]
  const start = performance.now()
  const child = spawn(process.execPath, [...candidate.flags, path.resolve('node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
    '--mode', 'rpc', '--no-session', '--provider', 'faux', '--model', 'faux-1', '-e', provider],
  { cwd: fixture.root, env, stdio: ['pipe', 'pipe', 'ignore'], detached: true })
  let buffer = ''; let firstToken; let settled; let sentAt; let tokenAt; let sequence = 0
  const pending = new Map()
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
      let frame
      try { frame = JSON.parse(line) } catch { continue }
      if (frame.type === 'response' && pending.has(frame.id)) {
        const p = pending.get(frame.id); pending.delete(frame.id); clearTimeout(p.timer)
        if (frame.success) p.resolve(frame.data); else p.reject(new Error('Scripted RPC failed'))
      }
      if (frame.type === 'message_update' && frame.assistantMessageEvent?.type === 'text_delta' && tokenAt === undefined) { tokenAt = performance.now(); firstToken?.(tokenAt - sentAt) }
      if (frame.type === 'agent_settled') settled?.(performance.now() - sentAt)
    }
  })
  child.on('error', () => { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('Scripted process unavailable')) } pending.clear() })
  const rpc = type => new Promise((resolve, reject) => {
    const id = `experiment-${++sequence}`
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Scripted RPC deadline')) }, 30000)
    pending.set(id, { resolve, reject, timer })
    child.stdin.write(JSON.stringify({ type, id, ...(type === 'prompt' ? { message: 'Reply briefly.' } : {}) }) + '\n')
  })
  const stop = async () => {
    for (const signal of ['SIGTERM', 'SIGKILL']) { try { process.kill(-child.pid, signal) } catch { /* own process exited */ } await delay(150) }
    for (const p of pending.values()) clearTimeout(p.timer)
    await rm(fixture.root, { recursive: true, force: true })
  }
  try {
    await rpc('get_state')
    const readyAt = performance.now()
    // Each cohort's processes start serially. Their idle observation windows
    // overlap; sampling is timed separately from each process's readiness.
    const measured = (async () => {
      const memory = []
      for (const ms of [2000, 12000, 60000]) {
        await delay(Math.max(0, readyAt + ms - performance.now()))
        memory.push({ settleMs: ms, footprintMB: await footprint(child.pid) })
      }
      const token = new Promise(resolve => { firstToken = resolve })
      const complete = new Promise(resolve => { settled = resolve })
      sentAt = performance.now()
      await rpc('prompt')
      const deadline = delay(30000).then(() => { throw new Error('Scripted turn deadline') })
      const [firstTokenMs, turnMs] = await Promise.race([Promise.all([token, complete]), deadline])
      return { readyMs: readyAt - start, firstTokenMs, turnMs, memory }
    })().finally(stop)
    return { measured }
  } catch (error) { await stop(); throw error }
}

export async function engineExperiment(source, runs) {
  const groups = []
  for (const candidate of candidates) {
    const cohort = []
    for (let i = 0; i < runs; i++) cohort.push(await launch(source, candidate))
    const settled = await Promise.allSettled(cohort.map(c => c.measured))
    const results = settled.flatMap(r => r.status === 'fulfilled' ? [r.value] : [])
    const failures = settled.filter(r => r.status === 'rejected').length
    groups.push({ name: candidate.name, flags: candidate.flags, failures, results,
      readyMs: summarize(results.map(r => r.readyMs)), firstTokenMs: summarize(results.map(r => r.firstTokenMs)), turnMs: summarize(results.map(r => r.turnMs)),
      memory: [2000, 12000, 60000].map(ms => ({ settleMs: ms, ...summarize(results.map(r => r.memory.find(m => m.settleMs === ms)?.footprintMB)) })) })
    // Emit small progress only; the full report goes to the requested output.
    process.stderr.write(`Engine cohort finished: ${candidate.name}, ${results.length}/${runs} runs.\n`)
  }
  return { units: { memory: 'MiB physical footprint', time: 'ms' }, method: '5 idle processes per cohort; serial readiness; overlapping idle windows; scripted turn after 60-second sample', groups }
}
