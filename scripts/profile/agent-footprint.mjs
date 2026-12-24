// macOS physical footprint, deliberately not ps RSS. No prompts or API calls.
// Usage: node scripts/profile/agent-footprint.mjs --agent-dir ../.cooperate/agent
//   --config top-level|worker|researcher|researcher-no-brave|concurrent|baseline
//   [--runs 3] [--settle-ms 2000] [--coordinator /path/to/index.ts] [--output /tmp/measurements.json]
import { execFile, spawn } from 'node:child_process'
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { BRAND } from '../brand.mjs'
import { makeTestTemp } from '../testTempFolder.mjs'

const exec = promisify(execFile)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const configs = ['top-level', 'worker', 'researcher', 'researcher-no-brave', 'concurrent', 'cold', 'baseline']

export function parseFootprint(text) {
  const match = /^Physical footprint:\s*([\d.]+)\s*([BKMG])(?:B)?\s*$/m.exec(text)
  return match ? Number(match[1]) * { B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 }[match[2]] : null
}

export function parseProcessTable(text) {
  return text.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]) }] : []
  })
}

export function descendants(rows, parent) {
  const found = new Set([parent])
  let previous
  do {
    previous = found.size
    for (const row of rows) if (found.has(row.ppid)) found.add(row.pid)
  } while (found.size !== previous)
  found.delete(parent)
  return [...found]
}

export function summarize(values) {
  if (!values.length || values.some(value => value === null || !Number.isFinite(value))) return { median: null, min: null, max: null }
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return { median: sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2, min: sorted[0], max: sorted.at(-1) }
}

export async function footprint(pid) {
  try { return parseFootprint((await exec('/usr/bin/vmmap', ['--summary', String(pid)])).stdout) }
  catch { return null }
}

async function processTable() {
  return parseProcessTable((await exec('/bin/ps', ['-axo', 'pid=,ppid='])).stdout)
}

export async function prepare(source, config, coordinator) {
  const root = makeTestTemp('agent-footprint-')
  const agentDir = path.join(root, BRAND.pinned.projectDirName, BRAND.pinned.agentDirName)
  try {
    await cp(source, agentDir, {
      recursive: true,
      // Never copy credentials or conversations, including nested ones.
      filter: file => !path.relative(source, file).split(path.sep).some(part => ['auth.json', 'sessions', 'npm'].includes(part)),
    })
    // Share installed package code only. Adapter state is written to agentDir.
    await symlink(path.join(source, 'npm'), path.join(agentDir, 'npm'), 'dir')
    const settingsFile = path.join(agentDir, 'settings.json')
    const settings = JSON.parse(await readFile(settingsFile, 'utf8').catch(() => '{}'))
    // Isolate from project MCP overrides and generic global MCP configuration.
    const home = path.join(root, 'home')
    await mkdir(home)
    if (config === 'baseline') {
      settings.packages = (settings.packages ?? []).filter(entry => !String(typeof entry === 'string' ? entry : entry.source).startsWith('npm:pi-mcp-adapter'))
    }
    if (coordinator) settings.packages = (settings.packages ?? []).map(entry => {
      const source = typeof entry === 'string' ? entry : entry.source
      return String(source).startsWith('npm:pi-mcp-adapter') ? { ...(typeof entry === 'object' ? entry : {}), source, extensions: [] } : entry
    })
    await writeFile(settingsFile, JSON.stringify(settings))
    if (config === 'researcher-no-brave') {
      const configFile = path.join(agentDir, 'mcp.json')
      const mcp = JSON.parse(await readFile(configFile, 'utf8').catch(() => '{}'))
      if (mcp.mcpServers) delete mcp.mcpServers['brave-search']
      await writeFile(configFile, JSON.stringify(mcp))
    }
    if (config === 'concurrent' || config === 'cold') await rm(path.join(agentDir, 'mcp-cache.json'), { force: true })
    const researcherRole = await readFile(new URL('../../src/agent/profile/agents/researcher.md', import.meta.url), 'utf8')
    // The tools an externally started researcher gets; a native one inherits its parent's.
    const researcherTools = /^externalSpawnTools:\s*(.+)$/m.exec(researcherRole)?.[1].split(',').map(name => name.trim()).filter(Boolean)
    if (!researcherTools?.length) throw new Error('Bundled researcher externalSpawnTools not found')
    const roles = {
      worker: ['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls'],
      researcher: researcherTools,
      'researcher-no-brave': researcherTools,
    }
    return { root, agentDir, home, allowed: roles[config] }
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

async function runOnce(source, pi, config, settleMs, coordinator) {
  const fixture = await prepare(source, config, coordinator)
  const children = []
  const observed = new Set()
  let monitoring = true
  let peakDescendants = 0
  const monitor = (async () => {
    while (monitoring) {
      const rows = await processTable()
      const current = new Set(children.flatMap(child => descendants(rows, child.pid)))
      for (const pid of current) observed.add(pid)
      peakDescendants = Math.max(peakDescendants, current.size)
      await delay(40)
    }
  })()
  try {
    const ready = Array.from({ length: config === 'concurrent' ? 2 : 1 }, () => {
      const start = performance.now()
      const env = { ...process.env, HOME: fixture.home, NPM_CONFIG_CACHE: process.env.NPM_CONFIG_CACHE ?? path.join(os.homedir(), '.npm'), PI_CODING_AGENT_DIR: fixture.agentDir, PI_OFFLINE: '1' }
      delete env.ELECTRON_RUN_AS_NODE
      delete env[`${BRAND.pinned.envPrefix}ALLOWED_TOOLS`]
      delete env[`${BRAND.pinned.envPrefix}API`]
      delete env[`${BRAND.pinned.envPrefix}TOKEN`]
      if (fixture.allowed) env[`${BRAND.pinned.envPrefix}ALLOWED_TOOLS`] = JSON.stringify(fixture.allowed)
      const child = spawn(process.execPath, [pi, '--mode', 'rpc', '--no-session', ...(coordinator ? ['--extension', coordinator] : [])], { cwd: fixture.root, env, stdio: ['pipe', 'pipe', 'ignore'], detached: true })
      children.push(child)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Pi did not answer get_state within 30s')), 30_000)
        let buf = ''
        child.on('error', () => { clearTimeout(timer); reject(new Error('Pi spawn failed')) })
        child.stdin.on('error', () => { clearTimeout(timer); reject(new Error('Pi input closed before readiness')) })
        child.on('exit', () => { clearTimeout(timer); reject(new Error('Pi exited before its first RPC response')) })
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', chunk => {
          buf += chunk
          let nl
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl)
            buf = buf.slice(nl + 1)
            try {
              const event = JSON.parse(line)
              if (event.type === 'response' && event.id === 'footprint') {
                clearTimeout(timer)
                resolve({ pid: child.pid, readyMs: performance.now() - start })
              }
            } catch { /* Ignore non-RPC output; never print it. */ }
          }
        })
        child.stdin.write(JSON.stringify({ type: 'get_state', id: 'footprint' }) + '\n')
      })
    })
    const agents = await Promise.all(ready)
    // Adapter init is asynchronous after session_start. Observe it, not just RPC readiness.
    await delay(settleMs)
    const rows = await processTable()
    const samples = await Promise.all(agents.map(async agent => {
      const pids = descendants(rows, agent.pid)
      const sizes = await Promise.all(pids.map(footprint))
      return { readyMs: agent.readyMs, footprintMB: await footprint(agent.pid), descendants: pids.length,
        descendantFootprintMB: sizes.some(size => size === null) ? null : sizes.reduce((a, b) => a + b, 0) }
    }))
    return { agents: samples, peakDescendants, observedDescendants: observed.size }
  } finally {
    monitoring = false
    try { await monitor } finally {
      // Only terminate our own isolated process groups, never another Cate instance.
      for (const child of children) { try { process.kill(-child.pid, 'SIGTERM') } catch { /* exited */ } }
      await delay(200)
      for (const child of children) { try { process.kill(-child.pid, 'SIGKILL') } catch { /* exited */ } }
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('Physical-footprint measurement requires macOS vmmap')
  const options = Object.fromEntries(process.argv.slice(2).reduce((pairs, item, index, all) => item.startsWith('--') ? [...pairs, [item.slice(2), all[index + 1]]] : pairs, []))
  const config = options.config ?? 'top-level'
  if (!configs.includes(config)) throw new Error('Unknown named configuration')
  if (!options['agent-dir']) throw new Error('--agent-dir is required')
  const runs = Number(options.runs ?? 3)
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a positive integer')
  const source = path.resolve(options['agent-dir'])
  if (options['engine-experiment'] === '1') {
    const { engineExperiment } = await import('./agent-engine-experiment.mjs')
    const report = await engineExperiment(source, runs)
    const output = JSON.stringify(report, null, 2) + '\n'
    if (options.output) await writeFile(path.resolve(options.output), output)
    process.stdout.write(output)
    return
  }
  const settleMs = Number(options['settle-ms'] ?? 2000)
  if (!Number.isFinite(settleMs) || settleMs < 0) throw new Error('--settle-ms must be nonnegative')
  const coordinator = options.coordinator ? path.resolve(options.coordinator) : undefined
  const pi = path.resolve(options.pi ?? 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js')
  const results = []
  for (let i = 0; i < runs; i++) results.push(await runOnce(source, pi, config, settleMs, coordinator))
  const agents = results.flatMap(result => result.agents)
  const report = { config, runs, settleMs, coordinated: Boolean(coordinator), units: { memory: 'MiB physical footprint', time: 'ms' },
    summary: Object.fromEntries(['readyMs', 'footprintMB', 'descendants', 'descendantFootprintMB'].map(key => [key, summarize(agents.map(agent => agent[key]))])),
    peakDescendants: summarize(results.map(result => result.peakDescendants)), results }
  const text = JSON.stringify(report, null, 2) + '\n'
  if (options.output) await writeFile(path.resolve(options.output), text)
  process.stdout.write(text)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { process.stderr.write('Agent footprint profiling failed; no configuration or environment values were logged.\n'); process.exitCode = 1 })
}
