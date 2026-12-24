// Sabotages for CoOperate's own checks and the records connector, added with the review fixes.
const A = 'kit/actions.mjs', R = 'kit/rules.mjs', D = 'kit/records-connector.mjs'
export default [
  { format: 'rules', name: 'an async rule counts as passing', file: R, find: "if (ok && typeof ok.then === 'function') { ok = false;", replace: "if (false) { ok = false;" },
  { format: 'rules', name: 'a rule that throws counts as passing', file: R, find: 'catch (e) { ok = false; why = ', replace: 'catch (e) { ok = true; why = ' },
  { format: 'all', name: 'a list of record inputs isn\'t checked', file: A, find: "for (const v of d.type === 'list' ? rawInput[k] : [rawInput[k]]) {", replace: 'for (const v of [rawInput[k]].filter(x => typeof x === \'string\')) {' },
  { format: 'all', name: 'sources on different files are swapped one by one, not prepared first', file: A, find: 'for (const s of order.filter(s => !shared.has(s))) pending.push(await stage(s, plan[s]))', replace: 'for (const s of order.filter(s => !shared.has(s))) { const st = await stage(s, plan[s]); pending.push(st); const ids = await land(st); pending.shift(); changed.push(...ids.map(id => `${st.source}:${id}`)) }' },
  { format: 'records', name: 'one unreadable record file stops every read', file: D, find: "} catch (e) { bad.push({ file, problem: e.code === 'EACCES'", replace: "} catch (e) { throw e; bad.push({ file, problem: e.code === 'EACCES'" },
  { format: 'records', name: 'CRLF record files don\'t read', file: D, find: "const m = /^\\uFEFF?---\\r?\\n([\\s\\S]*?)\\r?\\n---(?:\\r?\\n)?([\\s\\S]*)$/.exec(text)", replace: "const m = /^\\uFEFF?---\\n([\\s\\S]*?)\\n---\\n?([\\s\\S]*)$/.exec(text)" },
  { format: 'records', name: 'undo doesn\'t check the records are as written', file: D, find: "Object.entries(next).some(([f, t]) => nowFiles[f] !== t)) throw", replace: "false) throw" },
  // Added with the second review's fixes.
  { format: 'all', name: 'a source whose check fails after its swap isn\'t put back', file: A, find: 'st.restore = r?.restore; landedSoFar.push(st)', replace: 'st.restore = r?.restore' },
  { format: 'all', name: 'copies prepared for later sources are left beside their files', file: A, find: 'for (const st of pending) if (!landedSoFar.includes(st)) { try { st.prepared?.discard?.() } catch {} }', replace: '' },
  { format: 'all', name: 'a refused swap leaves its copy beside the file', file: 'kit/file-safety.mjs', find: '} catch (e) { rmSync(tmp, { force: true }); throw e }', replace: '} catch (e) { throw e }' },
  { format: 'all', name: 'a list input\'s items lose their rules', file: A, find: '{ ...rules, type: of }', replace: '{ type: of, ...(rules.fields ? { fields: rules.fields } : {}) }' },
  { format: 'all', name: 'a choice with no allowed list crashes', file: A, find: "if (!Array.isArray(decl.allowed)) { bad('has no list of allowed values'); break }", replace: '' },
  { format: 'records', name: 'ids that differ only in case are different records', file: D, find: 'if (taken.has(id.toLowerCase()) || Object.keys(next).some(f => f.toLowerCase() === `${id}.md`.toLowerCase()))', replace: 'if (byId[id] || next[`${id}.md`])' },
  { format: 'records', name: 'commit writes over records changed since prepare', file: D, find: 'if (JSON.stringify(before) !== JSON.stringify(start)) throw', replace: 'if (false) throw' },
  { format: 'rules', name: 'rules judge the snapshot, not the copy\'s rows', file: R, find: 'if (given) return given', replace: 'if (false) return given' },
]
