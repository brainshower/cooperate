import { isAlias, isMap, isScalar, isSeq, Scalar, visit } from 'yaml'
import type { Alias, Document, Node as YamlNode, YAMLMap } from 'yaml'
import { SourceError } from '../../fileSafety'
import { Exact, exactOut, hasOwn, holdsExactly, isObj, put } from './recordValues'

type Bag = Record<string,unknown>

// ---------- YAML: values, aliases and merge keys ----------
export const isMergeKey = (k: unknown) => isScalar(k) && (typeof k.value === 'symbol' || (k.value === '<<' && (!k.type || k.type === Scalar.PLAIN)))
const dateText = (d: Date) => { if (Number.isNaN(d.getTime())) return String(d); const iso = d.toISOString(); return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso }
// A Document's values as this engine reads them: aliases resolved, merge keys applied (a map's
// own keys win, then earlier merged maps), dates as YYYY-MM-DD, numbers exact.
export function yamlReader(doc: Document, name: string) {
  const targets = new Map<Alias, YamlNode | undefined>()
  const aliased = new Set<string>()
  const anchors = new Map<string, YamlNode>()
  visit(doc, { Node(_, node) {
    if (isAlias(node)) {
      targets.set(node, anchors.get(node.source))
      aliased.add(node.source)
    } else if (node.anchor) {
      anchors.set(node.anchor, node)
    }
  } })
  const memo = new Map<unknown, unknown>()
  const busy = new Set<unknown>()
  function scalar(n: Scalar) {
    const v = n.value
    if (v instanceof Date) return dateText(v)
    if (v === 0n && n.source?.startsWith('-')) return -0
    if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : new Exact(String(v))
    if (typeof v === 'number' && typeof n.source === 'string' && !holdsExactly(n.source, v)) return new Exact(n.source.replace(/_/g, ''))
    if (typeof v === 'symbol') return v.description ?? ''
    return v
  }
  const keyText = (k: unknown): string => { if (k === null || k === undefined) return ''; if (isScalar(k)) { const v = scalar(k); return v === null ? '' : v instanceof Exact ? v.text : String(v) } return JSON.stringify(js(k), exactOut) }
  const resolve = (n: Alias): YamlNode => { const t = targets.get(n); if (!t) throw new SourceError('contract', { key: 'engines:records.aliasNoAnchor', params: { file: name, alias: n.source } }); return t }
  function merged(n: YAMLMap): Bag {
    const out = {}
    for (const p of n.items) {
      if (!isMergeKey(p.key)) continue
      const from = isSeq(p.value) ? p.value.items : [p.value]
      for (const src of from) {
        const v = js(src)
        if (!isObj(v)) throw new SourceError('contract', { key: 'engines:records.mergeNotMap', params: { file: name } })
        for (const k of Object.keys(v)) if (!hasOwn(out, k)) put(out, k, v[k])
      }
    }
    return out
  }
  function js(n: unknown): unknown {
    if (isAlias(n)) return js(resolve(n))
    if (memo.has(n)) return memo.get(n)
    if (busy.has(n)) throw new SourceError('contract', { key: 'engines:records.aliasLoop', params: { file: name } })
    busy.add(n)
    let out = null
    if (isScalar(n)) out = scalar(n)
    else if (isSeq(n)) out = n.items.map(js)
    else if (isMap(n)) {
      out = {}
      for (const p of n.items) if (!isMergeKey(p.key)) put(out, keyText(p.key), js(p.value))
      const m = merged(n); for (const k of Object.keys(m)) if (!hasOwn(out, k)) put(out, k, m[k])
    }
    busy.delete(n); memo.set(n, out)
    return out
  }
  // The keys a map has twice, as dotted paths, under `n` (and not inside `skip`).
  function dups(n: unknown, at: (string|number)[] = [], skip: unknown = null): string[] {
    if (!n || n === skip) return []
    const out = []
    if (isMap(n)) {
      const seen = new Set()
      for (const p of n.items) { if (isMergeKey(p.key)) continue; const k = keyText(p.key); const path = [...at, k]; if (seen.has(k)) out.push(path.join('.')); seen.add(k); out.push(...dups(p.value, path, skip)) }
    } else if (isSeq(n)) n.items.forEach((x, i) => out.push(...dups(x, [...at, i], skip)))
    return [...new Set(out)]
  }
  return { js, keyText, merged, dups, resolve, aliased }
}

