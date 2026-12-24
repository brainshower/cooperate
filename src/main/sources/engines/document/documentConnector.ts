import { englishT, type AppKey } from '../../../../shared/i18n'
import { basename, extname } from 'node:path'
import { SourceError, readOnce } from '../../fileSafety'

const isPlain = (v: unknown): v is Record<string,unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const why = (e:unknown) => (e instanceof Error ? e.message : e === undefined || e === null ? englishT('officeFiles:document.noReason') : String(e))

export interface DocumentContract {
  format: string
  summarize(doc: unknown, options:{title:string}): Record<string,unknown>
  rules?: {problem:string;test(summary:Record<string,unknown>):unknown}[]
}

export function documentConnector(path:string, contract:DocumentContract, parse:(bytes:ArrayBuffer)=>unknown, { timeoutMs = 15000 } = {}) {
  const name = basename(path)
  const bad = (reason:AppKey) => { throw new SourceError('contract', { key: 'officeFiles:document.notSetUp', params: { file: name, reason: englishT(reason) } }) }
  if (!isPlain(contract)) bad('officeFiles:document.setup.noContract')
  if (typeof contract.format !== 'string' || !contract.format) bad('officeFiles:document.setup.noFormat')
  if (typeof contract.summarize !== 'function') bad('officeFiles:document.setup.noSummarize')
  if (contract.rules !== undefined && !Array.isArray(contract.rules)) bad('officeFiles:document.setup.rulesNotList')
  for (const r of contract.rules ?? []) if (!isPlain(r) || typeof r.test !== 'function' || typeof r.problem !== 'string' || !r.problem) bad('officeFiles:document.setup.ruleNeedsTest')
  if (typeof parse !== 'function') bad('officeFiles:document.setup.noParser')

  const unreadable = (reason:string) => new SourceError('contract', { key: 'officeFiles:document.unreadableAs', params: { file: name, format: contract.format, reason } })
  // The file's bytes and fingerprint, from one read, with a plain code for each way it can fail.
  const bytesNow = () => {
    try { return readOnce(path) } catch (e) {
      if (e instanceof SourceError) throw e
      const error = e as NodeJS.ErrnoException
      if (error.code === 'EISDIR') throw new SourceError('no-file', { key: 'officeFiles:document.notFile', params: { file: name } })
      if (error.code === 'EACCES' || error.code === 'EPERM') throw new SourceError('unreadable', { key: 'officeFiles:document.cantOpen', params: { file: name } })
      throw new SourceError('unreadable', { key: 'officeFiles:document.cantRead', params: { file: name, reason: error.message } })
    }
  }
  const withTimeout = (p:Promise<unknown>) => {
    let timer:ReturnType<typeof setTimeout>
    return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(unreadable(englishT('officeFiles:document.tooSlow', { seconds: Math.round(timeoutMs / 1000) || 1 }))), timeoutMs) })]).finally(() => clearTimeout(timer))
  }

  type Loaded = Awaited<ReturnType<typeof parseNow>>
  let cached:Loaded|null = null, loading:{fp:string;p:Promise<Loaded>}|null = null
  async function parseNow({ bytes, fp }:ReturnType<typeof readOnce>) {
    let doc
    try { doc = await withTimeout(Promise.resolve().then(() => parse(Uint8Array.from(bytes).buffer))) }
    catch (e) { throw e instanceof SourceError ? e : unreadable(why(e)) }
    if (doc === undefined || doc === null) throw unreadable(englishT('officeFiles:document.parserFoundNothing'))
    let summary
    try { summary = contract.summarize(doc, { title: basename(path, extname(path)) || name }) } catch (e) { throw unreadable(englishT('officeFiles:document.summaryFailed', { reason: why(e) })) }
    if (!isPlain(summary)) throw unreadable(englishT('officeFiles:document.summaryNotFields'))
    try { summary = structuredClone(summary) } catch { throw unreadable(englishT('officeFiles:document.summaryNotPlain')) }
    return { fp, doc, summary }
  }
  async function load() {
    const now = bytesNow()
    if (cached?.fp === now.fp) return cached
    // Reads at the same moment share one parse of the same bytes.
    if (loading?.fp === now.fp) return loading.p
    const p = parseNow(now).then(r => { cached = r; return r }).finally(() => { if (loading?.p === p) loading = null })
    loading = { fp: now.fp, p }
    return p
  }
  const readOnly = () => new SourceError('read-only', { key: 'officeFiles:document.readOnly', params: { file: name } })
  return {
    spec: () => ({ kind: 'document', format: contract.format, file: name, access: 'read', target: path }),
    discover: async () => structuredClone((await load()).summary),
    async check() {
      let summary
      try { ({ summary } = await load()) } catch (e) { return [{ id: name, problem: why(e) }] }
      const problems = []
      for (const r of contract.rules ?? []) {
        let ok
        try { ok = r.test(structuredClone(summary)) } catch (e) { problems.push({ id: name, problem: englishT('officeFiles:document.ruleCheckFailed', { problem: r.problem, reason: why(e) }) }); continue }
        if (ok && typeof ok === 'object' && 'then' in ok && typeof ok.then === 'function') { problems.push({ id: name, problem: englishT('officeFiles:document.ruleCantWait', { problem: r.problem }) }); continue }
        if (!ok) problems.push({ id: name, problem: r.problem })
      }
      return problems
    },
    async read() { const { summary } = await load(); return [{ id: name, fields: structuredClone(summary) }] },
    async document() { return (await load()).doc },
    snapshot: () => ({ [name]: bytesNow().fp }),
    prepare() { throw readOnly() },
    write() { throw readOnly() },
  }
}
