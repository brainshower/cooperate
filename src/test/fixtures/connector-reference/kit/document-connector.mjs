// A read-only connector for a whole document the user owns, such as a .pptx (OQ-08).
// The only format-specific part is the parser, a hook the extension supplies (often code it
// already has). The engine gives it the same interface as every other source: check (does it
// parse, does it meet the contract), read (a summary record, plus the parsed document), snapshot
// (the fingerprint, so an edit made in another app is seen and the document re-read), and a write
// that always refuses.
//
// What it guarantees, whatever the parser does:
//   - the parser gets exactly the bytes the fingerprint was taken from, from one read;
//   - a parser or summary that throws, returns nothing, or never finishes is a `contract` error
//     for this file, never a crash or a hang, and a failure is never remembered;
//   - a missing file, a folder and a file that can't be opened each have their own code;
//   - a rule that throws or is async is a problem, never a pass;
//   - what a read returns is a copy: changing it never changes the next read;
//   - every write, prepare included, is refused, so an action that plans a change to a document
//     is refused before any of its sources is written.
// A parser that loops forever without ever giving way can't be stopped here; CoOperate runs
// parsers in a worker it can end.
import { basename, extname } from 'node:path'
import { SourceError, readOnce } from './file-safety.mjs'

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const why = (e) => (e instanceof Error ? e.message : e === undefined || e === null ? 'no reason given' : String(e))

export function documentConnector(path, contract, parse, { timeoutMs = 15000 } = {}) {
  const name = basename(path)
  const bad = (msg) => { throw new SourceError('contract', `The document source for ${name} isn't set up right: ${msg}.`) }
  if (!isPlain(contract)) bad('it has no contract')
  if (typeof contract.format !== 'string' || !contract.format) bad('its contract has no format')
  if (typeof contract.summarize !== 'function') bad('its contract has no summarize')
  if (contract.rules !== undefined && !Array.isArray(contract.rules)) bad('its rules must be a list')
  for (const r of contract.rules ?? []) if (!isPlain(r) || typeof r.test !== 'function' || typeof r.problem !== 'string' || !r.problem) bad('each rule needs a test and a problem to show')
  if (typeof parse !== 'function') bad('it has no parser')

  const unreadable = (msg) => new SourceError('contract', `${name} can't be read as ${contract.format}: ${msg}`)
  // The file's bytes and fingerprint, from one read, with a plain code for each way it can fail.
  const bytesNow = () => {
    try { return readOnce(path) } catch (e) {
      if (e instanceof SourceError) throw e
      if (e.code === 'EISDIR') throw new SourceError('no-file', `${name} isn't a file.`)
      if (e.code === 'EACCES' || e.code === 'EPERM') throw new SourceError('unreadable', `${name} can't be opened. Allow CoOperate to read it, then try again.`)
      throw new SourceError('unreadable', `${name} can't be read: ${e.message}`)
    }
  }
  const withTimeout = (p) => {
    let timer
    return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(unreadable(`reading it took too long (over ${Math.round(timeoutMs / 1000) || 1} s)`)), timeoutMs) })]).finally(() => clearTimeout(timer))
  }

  let cached = null, loading = null
  async function parseNow({ bytes, fp }) {
    let doc
    try { doc = await withTimeout(Promise.resolve().then(() => parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)))) }
    catch (e) { throw e instanceof SourceError ? e : unreadable(why(e)) }
    if (doc === undefined || doc === null) throw unreadable('its parser found nothing in it')
    let summary
    try { summary = contract.summarize(doc, { title: basename(path, extname(path)) || name }) } catch (e) { throw unreadable(`its summary failed: ${why(e)}`) }
    if (!isPlain(summary)) throw unreadable('its summary must be a set of fields')
    try { summary = structuredClone(summary) } catch { throw unreadable('its summary must hold only plain values') }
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
  const readOnly = () => new SourceError('read-only', `${name} is read-only.`)
  return {
    spec: () => ({ kind: 'document', format: contract.format, file: name, access: 'read', target: path }),
    discover: async () => structuredClone((await load()).summary),
    async check() {
      let summary
      try { ({ summary } = await load()) } catch (e) { return [{ id: name, problem: e.message }] }
      const problems = []
      for (const r of contract.rules ?? []) {
        let ok
        try { ok = r.test(structuredClone(summary)) } catch (e) { problems.push({ id: name, problem: `${r.problem} (its check failed: ${why(e)})` }); continue }
        if (ok && typeof ok.then === 'function') { problems.push({ id: name, problem: `${r.problem} (its check can't wait for anything)` }); continue }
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
