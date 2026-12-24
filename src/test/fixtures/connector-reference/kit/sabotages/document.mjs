// Typical mistakes in the document engine, one at a time. Each must be caught by the suite.
// `find` must appear exactly once in its file.
const D = 'kit/document-connector.mjs'
export default [
  { format: 'document', name: 'the parser gets a second read of the file, not the bytes fingerprinted', file: D, find: 'parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))', replace: 'parse((b => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))(readOnce(path).bytes))' },
  { format: 'document', name: 'a parser that never finishes isn\'t stopped', file: D, find: 'doc = await withTimeout(', replace: 'doc = await (' },
  { format: 'document', name: 'a parser that returns nothing is accepted', file: D, find: "if (doc === undefined || doc === null) throw unreadable('its parser found nothing in it')", replace: '' },
  { format: 'document', name: 'a summary that throws crashes the read', file: D, find: 'catch (e) { throw unreadable(`its summary failed: ${why(e)}`) }', replace: 'catch (e) { throw e }' },
  { format: 'document', name: 'a summary that isn\'t a set of fields is accepted', file: D, find: "if (!isPlain(summary)) throw unreadable('its summary must be a set of fields')", replace: '' },
  { format: 'document', name: 'a read returns the cached summary itself', file: D, find: "return [{ id: name, fields: structuredClone(summary) }]", replace: 'return [{ id: name, fields: summary }]' },
  { format: 'document', name: 'a rule that throws counts as passing', file: D, find: 'catch (e) { problems.push({ id: name, problem: `${r.problem} (its check failed', replace: 'catch (e) { continue; problems.push({ id: name, problem: `${r.problem} (its check failed' },
  { format: 'document', name: 'an async rule counts as passing', file: D, find: "if (ok && typeof ok.then === 'function')", replace: 'if (false)' },
  { format: 'document', name: 'a contract without a summary isn\'t refused when made', file: D, find: "if (typeof contract.summarize !== 'function') bad('its contract has no summarize')", replace: '' },
  { format: 'document', name: 'a folder where the file should be isn\'t no-file', file: D, find: "if (e.code === 'EISDIR') throw new SourceError('no-file', `${name} isn't a file.`)", replace: '' },
  { format: 'document', name: 'a file that can\'t be opened isn\'t unreadable', file: D, find: "if (e.code === 'EACCES' || e.code === 'EPERM') throw new SourceError('unreadable'", replace: "if (e.code === 'EACCES' || e.code === 'EPERM') throw new SourceError('contract'" },
  { format: 'document', name: 'reads at the same moment each parse the file', file: D, find: 'if (loading?.fp === now.fp) return loading.p', replace: '' },
  { format: 'document', name: 'the cached deck is used whatever the fingerprint', file: D, find: 'if (cached?.fp === now.fp) return cached', replace: 'if (cached) return cached' },
  { format: 'document', name: 'a read that failed is never tried again while the file is the same', file: D, find: '.finally(() => { if (loading?.p === p) loading = null })', replace: '' },
  { format: 'document', name: 'a contract with no rules runs a rule that isn\'t there', file: D, find: '      for (const r of contract.rules ?? []) {', replace: '      for (const r of contract.rules ?? [{ problem: \'x\' }]) {' },
  { format: 'document', name: 'a rule with no text to show is accepted', file: D, find: "typeof r.problem !== 'string' || !r.problem)", replace: "typeof r.problem !== 'string')" },
]
