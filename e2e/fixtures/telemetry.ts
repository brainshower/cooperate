import type { ElectronApplication, CDPSession, Page } from 'playwright'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { arch, cpus, platform, release } from 'node:os'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { descendants, parsePs, summarizeSamples } from '../../scripts/profile/stats.mjs'
import { writeJson } from '../../scripts/profile/artifacts.mjs'
import { testTempFolder } from '../../src/test/testTempFolder'

const exec = promisify(execFile)
export interface TelemetryOptions {
  enabled: boolean; manual?: boolean; out?: string; intervalMs?: number; metadata?: Record<string, unknown>
  spec?: string; testTitle?: string; scope?: string
  attach?: (file: string) => Promise<void>
  processTable?: () => Promise<any[]>
  warn?: (message: string) => void
}
export async function environment(app: ElectronApplication) {
  const native = await app.evaluate(({ app, screen, BrowserWindow }) => ({
    electronVersion: process.versions.electron,
    displays: screen.getAllDisplays().map(d => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor, physicalSize: { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) }, refreshHz: d.displayFrequency })),
    windows: BrowserWindow.getAllWindows().map(w => ({ id: w.id, bounds: w.getBounds(), contentBounds: w.getContentBounds(), visible: w.isVisible(), focused: w.isFocused(), fullScreen: w.isFullScreen(), simpleFullScreen: w.isSimpleFullScreen(), displayId: screen.getDisplayMatching(w.getBounds()).id })),
    appName: app.getName(),
  }))
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', timeout: 1000 }).trim()
  const cpu = cpus()[0]?.model ?? 'unknown'
  return { ...native, displayCount: native.displays.length, arch: arch(), cpu, os: `${platform()} ${release()}`, machineTag: `${arch()}-${cpu.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, gitSha: git('rev-parse', 'HEAD'), dirty: !!git('status', '--porcelain') }
}
export async function bounded<T>(promise: Promise<T>, ms = 1000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`collector deadline ${ms}ms`)), ms) })]) }
  finally { clearTimeout(timer) }
}
export async function startTelemetry(app: ElectronApplication, options: TelemetryOptions) {
  if (!options.enabled) return undefined
  const warnings = new Set<string>(), errors: { source: string; message: string }[] = []
  const warning = (source: string, error: unknown) => {
    if (warnings.has(source)) return
    warnings.add(source); const message = String(error); errors.push({ source, message })
    ;(options.warn ?? console.warn)(`[telemetry] ${source}: ${message}`)
  }
  const safe = async <T>(source: string, fn: () => Promise<T>): Promise<T | null> => {
    try { return await bounded(fn()) } catch (error) { warning(source, error); return null }
  }
  try {
    const env = options.metadata ?? await safe('environment', () => environment(app)) ?? { machineTag: 'unknown', gitSha: 'unknown' }
    const launchId = `${Date.now()}-${randomUUID().slice(0, 8)}`
    const label = `${path.basename(options.spec ?? 'unknown')}__${options.testTitle ?? 'unknown'}`.replace(/[^a-zA-Z0-9_.-]+/g, '-').slice(0, 100)
    const file = path.join(options.out ?? process.env.CATE_E2E_TELEMETRY_OUT ?? path.join(testTempFolder(), 'e2e-telemetry'), String(env.machineTag ?? 'unknown'), String(env.gitSha ?? 'unknown'), `${label}__${launchId}.json`)
    const artifact: any = { schemaVersion: 1, kind: 'telemetry', launchId, env, spec: options.spec ?? 'unknown', testTitle: options.testTitle ?? 'unknown', scope: options.scope ?? 'test', complete: false, samples: [], summary: {}, errors }
    const sessions = new Map<Page, { id: string; session: CDPSession | null }>()
    let nextPage = 0, stopped = false, stopping = false, inFlight: Promise<any> | undefined, stopPromise: Promise<void> | undefined
    const began = performance.now()
    const persist = () => { try { artifact.summary = summarizeSamples(artifact.samples); writeJson(file, artifact) } catch (error) { warning('artifact', error) } }
    async function collect(reason: string) {
      const electron = await safe('electron', () => app.evaluate(({ app, BrowserWindow }) => ({
        processes: app.getAppMetrics().map(p => ({ pid: p.pid, type: p.type, workingSetBytes: p.memory.workingSetSize * 1024, privateBytes: typeof p.memory.privateBytes === 'number' ? p.memory.privateBytes * 1024 : null, cumulativeCpuSeconds: p.cpu.cumulativeCPUUsage ?? null })),
        windows: BrowserWindow.getAllWindows().map(w => ({ id: w.id, bounds: w.getBounds(), visible: w.isVisible(), focused: w.isFocused() })),
      })))
      const processRows = await safe('descendants', options.processTable ?? (async () => parsePs((await exec('ps', ['-axo', 'pid=,ppid=,rss=,%cpu=,comm='], { timeout: 900, maxBuffer: 4 * 1024 * 1024 })).stdout)))
      const pages: any[] = []
      for (const page of app.windows()) {
        if (page.isClosed()) continue
        let entry = sessions.get(page)
        if (!entry) {
          const id = String(++nextPage)
          // A late attachment is disposed even after its deadline/collector shutdown.
          let expired = false
          const pending = page.context().newCDPSession(page).then(session => {
            if (expired || stopped) { void session.detach().catch(() => {}); throw new Error('late CDP attachment') }
            return session
          })
          const session = await safe(`page.${id}.attach`, () => pending)
          expired = !session
          entry = { id, session }; sessions.set(page, entry)
        }
        const [heap, dom, counts] = await Promise.all([
          entry.session ? safe(`page.${entry.id}.heap`, () => entry!.session!.send('Runtime.getHeapUsage')) : null,
          entry.session ? safe(`page.${entry.id}.dom`, () => entry!.session!.send('Memory.getDOMCounters')) : null,
          safe(`page.${entry.id}.counts`, () => page.evaluate(() => {
            const h = window.__cateE2E
            return h ? { scope: 'selected workspace / active canvas', workspaceId: h.selectedWorkspaceId(), panelsByType: h.panelTypes().reduce((acc: Record<string, number>, t) => { acc[t] = (acc[t] ?? 0) + 1; return acc }, {}), nodes: h.nodes().length, workspaces: null, unavailable: ['workspace count is not exposed by the harness'] } : null
          })),
        ])
        pages.push({ id: entry.id, url: page.url(), heap, dom, counts })
      }
      for (const [page, entry] of sessions) if (page.isClosed()) { if (entry.session) await safe(`page.${entry.id}.detach`, () => entry.session!.detach().catch(() => {})); sessions.delete(page) }
      const processes = (electron as any)?.processes ?? null
      const children = processRows && processes ? descendants(processRows, app.process().pid!, processes.map((p: any) => p.pid)) : null
      const sample = { elapsedMs: performance.now() - began, timestamp: new Date().toISOString(), reason, electron: processes, windows: (electron as any)?.windows ?? null, descendants: children, descendantCommands: children?.reduce((a: Record<string, number>, p: any) => { a[p.command] = (a[p.command] ?? 0) + 1; return a }, {}) ?? null, pages }
      artifact.samples.push(sample); persist(); return sample
    }
    function sample(reason = 'interval'): Promise<any> {
      if (stopped || (stopping && reason !== 'before-close')) return Promise.resolve(null)
      if (inFlight) return reason === 'interval' ? inFlight : inFlight.then(() => sample(reason))
      inFlight = collect(reason).catch(error => { warning('sample', error); return null }).finally(() => { inFlight = undefined })
      return inFlight
    }
    const windowOpened = () => { void (inFlight ?? Promise.resolve()).then(() => sample('window-opened')).catch(error => warning('window-opened', error)) }
    if (!options.manual) app.on('window', windowOpened)
    persist()
    await sample('launch-ready')
    const requested = options.intervalMs ?? Number(process.env.CATE_E2E_TELEMETRY_INTERVAL_MS ?? 5000)
    const interval = Number.isFinite(requested) && requested > 0 ? requested : 5000
    const timer = options.manual ? undefined : setInterval(() => { void sample() }, interval); timer?.unref?.()
    function stop() {
      return stopPromise ??= (async () => {
        stopping = true; clearInterval(timer); app.off('window', windowOpened)
        await inFlight; await sample('before-close'); stopped = true
        await Promise.all([...sessions.values()].map(e => e.session ? safe(`page.${e.id}.detach`, () => e.session!.detach()) : null))
        sessions.clear(); artifact.complete = true; persist()
        if (options.attach) await safe('attachment', () => options.attach!(file))
      })().catch(error => { warning('stop', error) })
    }
    return { sample, stop, file, artifact }
  } catch (error) { warning('startup', error); return undefined }
}
