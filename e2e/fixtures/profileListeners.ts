import type { CDPSession } from 'playwright'
import type { ProfileContext } from './profileLane'
import { resolveFrame } from '../../scripts/profile/cpu.mjs'
import { summarizeListenerChanges, diffDomCounts } from '../../scripts/profile/listeners.mjs'

type Target = { target: string; expression: string }

// Keep only selector strings from the last warmup. Retaining a panel/ancestor
// remote object between cycles would itself change the GC result.
export async function panelAncestorTargets(f: ProfileContext, panelId: string): Promise<Target[]> {
  return f.page.evaluate(id => {
    const host = document.querySelector(`[data-panel-host="${CSS.escape(id)}"]`)
    if (!host) throw new Error(`Listener probe could not find panel ${id}`)
    const targets: { target: string; expression: string }[] = []
    for (let node = host.parentElement; node && node !== document.body; node = node.parentElement) {
      const segments: string[] = []
      for (let part: Element | null = node; part && part !== document.body; part = part.parentElement) {
        const siblings = part.parentElement ? [...part.parentElement.children].filter(sibling => sibling.tagName === part!.tagName) : [part]
        segments.unshift(`${part.localName}:nth-of-type(${siblings.indexOf(part) + 1})`)
      }
      const selector = `body > ${segments.join(' > ')}`
      targets.push({ target: `ancestor:${selector}`, expression: `document.querySelector(${JSON.stringify(selector)})` })
    }
    return targets
  }, panelId)
}

export async function startListenerListing(f: ProfileContext, session: CDPSession) {
  const scripts = new Map<string, string>(), mapCache = new Map()
  const parsed = (event: { scriptId: string; url: string }) => scripts.set(event.scriptId, event.url)
  session.on('Debugger.scriptParsed', parsed)
  await session.send('Debugger.enable')
  let ancestors: Target[] = []
  async function capture() {
    const objectGroup = 'cate-profile-listeners'
    const handles = new Set<string>()
    const listeners: any[] = [], subtreeListeners: any[] = [], mediaQueryListeners: any[] = [], missingTargets: string[] = []
    const ancestorBackendIds = new Set<number>()
    const descriptions = new Map<number, string>()
    async function describe(backendNodeId: number) {
      if (!descriptions.has(backendNodeId)) {
        const { node } = await session.send('DOM.describeNode', { backendNodeId, depth: 0 })
        const attributes = node.attributes ?? []
        const parts: string[] = []
        for (let i = 0; i < attributes.length; i += 2) if (['id', 'class', 'role'].includes(attributes[i]) || attributes[i].startsWith('data-')) parts.push(`${attributes[i]}=${attributes[i + 1]}`)
        descriptions.set(backendNodeId, `${node.localName || node.nodeName} ${parts.join(' ')}`.trim())
      }
      return descriptions.get(backendNodeId)!
    }
    const mapLocation = (location: { scriptId: string; lineNumber: number; columnNumber: number }) => resolveFrame({ url: scripts.get(location.scriptId) || `script:${location.scriptId}`, functionName: '', lineNumber: location.lineNumber, columnNumber: location.columnNumber }, mapCache)
    async function properties(objectId: string) {
      const result = await session.send('Runtime.getProperties', { objectId, ownProperties: true, generatePreview: false })
      for (const property of result.result) for (const value of [property.value, property.get, property.set]) if (value?.objectId) handles.add(value.objectId)
      for (const property of result.internalProperties ?? []) if (property.value?.objectId) handles.add(property.value.objectId)
      return result
    }
    async function originalHandler(objectId?: string) {
      if (!objectId) return null
      // Descriptor reads avoid invoking application getters; bound the chain and
      // preserve both wrapper and actual callback locations in the artifact.
      const { result, exceptionDetails } = await session.send('Runtime.callFunctionOn', {
        objectId, objectGroup,
        functionDeclaration: `function () {
          let handler = this;
          const seen = new Set();
          for (let depth = 0; depth < 20 && typeof handler === 'function'; depth++) {
            if (seen.has(handler)) break;
            seen.add(handler);
            const original = Object.getOwnPropertyDescriptor(handler, '__sentry_original__')?.value;
            if (typeof original !== 'function') break;
            handler = original;
          }
          return handler === this ? null : handler;
        }`,
      })
      if (exceptionDetails) throw new Error('Could not inspect listener wrapper')
      if (!result.objectId) return null
      const details = await properties(result.objectId)
      const location = details.internalProperties?.find(property => property.name === '[[FunctionLocation]]')?.value?.value
      const text = await session.send('Runtime.callFunctionOn', { objectId: result.objectId, objectGroup, returnByValue: true, functionDeclaration: 'function () { return Function.prototype.toString.call(this).slice(0, 4000); }' })
      return { source: location ? mapLocation(location) : null, text: text.result.value ?? null, textLimit: 4000 }
    }
    async function listObject(target: string, objectId: string, scope: 'primary' | 'subtree' | 'media') {
      const { listeners: found } = await session.send('DOMDebugger.getEventListeners', { objectId, depth: scope === 'subtree' ? -1 : 1, pierce: true })
      // Do not assume handler RemoteObjects inherit the Runtime object group.
      for (const listener of found) for (const handler of [listener.handler, listener.originalHandler]) if (handler?.objectId) handles.add(handler.objectId)
      for (const listener of found) {
        if (scope === 'primary' && listener.backendNodeId) ancestorBackendIds.add(listener.backendNodeId)
        if (scope === 'subtree' && listener.backendNodeId && ancestorBackendIds.has(listener.backendNodeId)) continue
        const wrapperSource = mapLocation(listener)
        const original = await originalHandler(listener.handler?.objectId ?? listener.originalHandler?.objectId)
        const row = { target: scope === 'subtree' && listener.backendNodeId ? await describe(listener.backendNodeId) : target, type: listener.type, useCapture: listener.useCapture, passive: listener.passive, once: listener.once, source: original?.source ?? wrapperSource, wrapperSource, originalHandler: original, scriptId: listener.scriptId, backendNodeId: listener.backendNodeId ?? null }
        ;(scope === 'subtree' ? subtreeListeners : scope === 'media' ? mediaQueryListeners : listeners).push(row)
      }
    }
    async function list(target: Target, subtree = false) {
      const { result, exceptionDetails } = await session.send('Runtime.evaluate', { expression: target.expression, objectGroup })
      if (exceptionDetails) throw new Error(`Listener target evaluation failed: ${target.target}`)
      if (!result.objectId) { missingTargets.push(target.target); return }
      await listObject(target.target, result.objectId, subtree ? 'subtree' : 'primary')
    }
    async function listMediaQueries() {
      const { result } = await session.send('Runtime.evaluate', { expression: 'MediaQueryList.prototype', objectGroup })
      if (!result.objectId) throw new Error('MediaQueryList prototype unavailable')
      // queryObjects inspects live instances without monkeypatching matchMedia.
      const { objects } = await session.send('Runtime.queryObjects', { prototypeObjectId: result.objectId, objectGroup })
      if (!objects.objectId) throw new Error('MediaQueryList instance listing unavailable')
      const instances = await properties(objects.objectId)
      for (const entry of instances.result) {
        if (!/^\d+$/.test(entry.name) || !entry.value?.objectId) continue
        const query = await session.send('Runtime.callFunctionOn', { objectId: entry.value.objectId, objectGroup, returnByValue: true, functionDeclaration: 'function () { return this.media; }' })
        if (query.exceptionDetails) throw new Error('Could not inspect MediaQueryList instance')
        await listObject(`MediaQueryList:${query.result.value}`, entry.value.objectId, 'media')
      }
    }
    try {
      for (const target of [{ target: 'window', expression: 'window' }, { target: 'document', expression: 'document' }, { target: 'document.body', expression: 'document.body' }, { target: 'document.documentElement', expression: 'document.documentElement' }, ...ancestors]) await list(target)
      await list({ target: 'body descendants', expression: 'document.body' }, true)
      await listMediaQueries()
      const dom = await f.page.evaluate(() => {
        const counts = new Map<string, number>()
        const describe = (node: Node) => {
          const element = node instanceof Element ? node : node.parentElement
          return `${node.nodeName.toLowerCase()}|${element?.getAttribute('class') ?? ''}|role=${element?.getAttribute('role') ?? ''}|data=${element ? [...element.attributes].filter(a => a.name.startsWith('data-')).map(a => `${a.name}=${a.value}`).join(',') : ''}`
        }
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ALL)
        let node: Node | null = walker.currentNode, total = 0
        while (node) {
          if (++total > 100000) throw new Error('Listener DOM census exceeded 100000 nodes')
          const target = describe(node); counts.set(target, (counts.get(target) ?? 0) + 1)
          node = walker.nextNode()
        }
        return { total, counts: [...counts].map(([target, count]) => ({ target, count })) }
      })
      return { listeners, subtreeListeners, mediaQueryListeners, missingTargets, dom }
    } finally {
      // Release explicitly before the next lifecycle GC/sample, even on failure.
      try {
        await Promise.all([...handles].map(objectId => session.send('Runtime.releaseObject', { objectId })))
      } finally { await session.send('Runtime.releaseObjectGroup', { objectGroup }) }
    }
  }
  return {
    async rememberAncestors(panelId: string) { ancestors = await panelAncestorTargets(f, panelId) },
    capture,
    summarize(before: Awaited<ReturnType<typeof capture>> | null, after: Awaited<ReturnType<typeof capture>> | null) {
      return {
        before, after,
        delta: summarizeListenerChanges(before?.listeners, after?.listeners),
        subtreeDelta: summarizeListenerChanges(before?.subtreeListeners, after?.subtreeListeners),
        mediaQueryDelta: summarizeListenerChanges(before?.mediaQueryListeners, after?.mediaQueryListeners),
        domDelta: diffDomCounts(before?.dom.counts, after?.dom.counts),
        scope: 'Primary: window, document, html, body and last-warmup panel ancestor selectors. Supplement: connected body descendants, excluding primary listener nodes, and live MediaQueryList instances from Runtime.queryObjects. Sentry wrapper chains are unwrapped up to 20 links; wrapperSource and originalHandler evidence are preserved. Detached nodes, native listeners and other renderer contexts are not enumerated. Missing closed-panel ancestors are recorded. DOM census includes text/comments in the connected body only. Locations are zero-based; mapped sources retain bundle coordinates. No remote handles are retained between captures.',
      }
    },
    async stop() { session.off('Debugger.scriptParsed', parsed); await session.send('Debugger.disable') },
  }
}
