import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SourceMap } from 'node:module'
export function resolveFrame(frame, cache = new Map()) {
  const original = { ...frame, mapped: false, bundle: { url: frame.url, lineNumber: frame.lineNumber, columnNumber: frame.columnNumber } }
  try {
    const file = frame.url.startsWith('file:') ? fileURLToPath(frame.url) : frame.url
    if (!path.isAbsolute(file) || frame.lineNumber < 0) return original
    if (!cache.has(file)) {
      try {
        const code = readFileSync(file, 'utf8')
        const matches = [...code.matchAll(/[#@]\s*sourceMappingURL=([^\s]+)/g)]
        const ref = matches.at(-1)?.[1] ?? `${path.basename(file)}.map`
        const mapFile = path.resolve(path.dirname(file), ref)
        cache.set(file, { map: new SourceMap(JSON.parse(readFileSync(mapFile, 'utf8'))), base: path.dirname(mapFile) })
      } catch { cache.set(file, null) }
    }
    const source = cache.get(file)
    if (!source) return original
    const entry = source.map.findEntry(frame.lineNumber, frame.columnNumber)
    if (entry.originalSource === undefined) return original
    // V8 leaves useCallback arrow functions anonymous. Recover only an exact
    // declaration on the mapped line, from this build's embedded source (never
    // from a possibly newer working-tree file).
    let inferredName = ''
    if (!entry.name && !frame.functionName) {
      const payload = source.map.payload
      const content = payload.sourcesContent?.[payload.sources.indexOf(entry.originalSource)]
      inferredName = content?.split('\n')[entry.originalLine]?.match(/\bconst\s+(\w+)\s*=\s*useCallback\s*\(/)?.[1] ?? ''
    }
    return { ...original, mapped: true, url: path.resolve(source.base, entry.originalSource), functionName: entry.name || frame.functionName || inferredName, lineNumber: entry.originalLine, columnNumber: entry.originalColumn }
  } catch { return original }
}
export function summarizeCpu(profile) {
  if (!Array.isArray(profile.samples) || !Array.isArray(profile.timeDeltas) || profile.samples.length !== profile.timeDeltas.length) throw new Error('CPU samples/time delta mismatch')
  const durationMs = (profile.endTime - profile.startTime) / 1000
  if (!(durationMs > 0)) throw new Error('CPU profile has no positive interval')
  const nodes = new Map(profile.nodes.map(n => [n.id, n])), parents = new Map(), cache = new Map(), frames = new Map(), functions = new Map(), files = new Map()
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) parents.set(child, node.id)
    const frame = resolveFrame(node.callFrame, cache)
    const key = JSON.stringify([frame.functionName, frame.url, frame.lineNumber, frame.columnNumber])
    frames.set(node.id, { key, frame })
    if (!functions.has(key)) functions.set(key, { ...frame, selfMs: 0, totalMs: 0, nonIdleSelfMs: 0, nonIdleTotalMs: 0 })
    const file = frame.url || '(runtime)'
    if (!files.has(file)) files.set(file, { file, selfMs: 0, totalMs: 0, nonIdleSelfMs: 0, nonIdleTotalMs: 0 })
  }
  // Inclusive union of matching stacks: nested parsers/recursive calls count
  // only once per sample, independently of the top-25 display truncation.
  const matchCategory = {
    terminalAttach: f => /\/terminalDom\.ts$/.test(f.url) && /^(attach|createWebglAddon|maybeUpgradeToWebgl|forceWebglRepaint|fitAndScroll|tryFit)$/.test(f.functionName),
    markdown: f => /\/ChatMarkdown\.tsx$/.test(f.url) || /\/node_modules\/(react-markdown|remark-[^/]+|rehype-[^/]+|unified|micromark[^/]*|mdast-util-[^/]+|hast-util-[^/]+)\//.test(f.url),
    chatScroll: f => /\/ChatThread\.tsx$/.test(f.url) && /restoreScroll/.test(f.functionName),
    browserOverlaySync: f => /\/BrowserPanel\.tsx$/.test(f.url) && f.functionName === 'syncOverlayPositionObservers',
  }
  const categories = Object.fromEntries(Object.keys(matchCategory).map(name => [name, { inclusiveMs: 0, samples: 0 }]))
  let sampledMs = 0, idleMs = 0
  profile.samples.forEach((id, i) => {
    const ms = profile.timeDeltas[i] / 1000
    if (!Number.isFinite(ms) || ms < 0 || !nodes.has(id)) throw new Error('Invalid CPU sample/delta')
    sampledMs += ms
    const own = frames.get(id)
    const idle = own.frame.functionName === '(idle)'
    if (idle) idleMs += ms
    else { functions.get(own.key).nonIdleSelfMs += ms; files.get(own.frame.url || '(runtime)').nonIdleSelfMs += ms }
    functions.get(own.key).selfMs += ms
    files.get(own.frame.url || '(runtime)').selfMs += ms
    const seenNodes = new Set(), seenFunctions = new Set(), seenFiles = new Set(), seenCategories = new Set()
    while (id !== undefined && !seenNodes.has(id)) {
      seenNodes.add(id); const f = frames.get(id)
      if (!f) break
      for (const [name, matches] of Object.entries(matchCategory)) {
        if (!seenCategories.has(name) && matches(f.frame)) {
          categories[name].inclusiveMs += ms; categories[name].samples++; seenCategories.add(name)
        }
      }
      if (!seenFunctions.has(f.key)) { functions.get(f.key).totalMs += ms; if (!idle) functions.get(f.key).nonIdleTotalMs += ms; seenFunctions.add(f.key) }
      const file = f.frame.url || '(runtime)'
      if (!seenFiles.has(file)) { files.get(file).totalMs += ms; if (!idle) files.get(file).nonIdleTotalMs += ms; seenFiles.add(file) }
      id = parents.get(id)
    }
  })
  const nonIdleMs = sampledMs - idleMs
  const shares = row => ({ ...row, selfShare: row.selfMs / durationMs, totalShare: row.totalMs / durationMs, selfNonIdleShare: nonIdleMs > 0 && row.functionName !== '(idle)' ? row.nonIdleSelfMs / nonIdleMs : null, totalNonIdleShare: nonIdleMs > 0 && row.functionName !== '(idle)' ? row.nonIdleTotalMs / nonIdleMs : null })
  const all = [...functions.values()].map(shares)
  return { durationMs, sampledMs, idleMs, nonIdleMs, idleShare: idleMs / durationMs, categories, samples: profile.samples.length, mappedFunctions: all.filter(f => f.mapped).length, unmappedFunctions: all.filter(f => !f.mapped).length, self: [...all].sort((a, b) => b.selfMs - a.selfMs).slice(0, 25), total: [...all].sort((a, b) => b.totalMs - a.totalMs).slice(0, 25), files: [...files.values()].map(shares).sort((a, b) => b.selfMs - a.selfMs) }
}
