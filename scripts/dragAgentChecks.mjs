// What the drag-and-drop agent check (scripts/drag-agent-check.mjs) concludes
// from what the agent made: plain functions over its artifact's source, its
// data block, the changes the user sent, an extension's manifest and its
// records. Nothing here knows a particular layout: the things, their place
// fields and their groups are found from the data's shape (Drag and Drop
// Requirements REQ-007).
import path from 'node:path'
import vm from 'node:vm'

/** The value of `export const data = …` in an artifact's source: an object literal, read without running the artifact. */
export function dataBlockOf(source) {
  const start = /export\s+const\s+data\s*=\s*/.exec(source)
  if (!start) throw new Error('the artifact has no data block (export const data = …)')
  let at = start.index + start[0].length
  if (source[at] !== '{' && source[at] !== '[') throw new Error('the data block is not an object or array literal')
  // To the matching bracket, outside strings and comments.
  let depth = 0
  let quote = null
  for (let i = at; i < source.length; i++) {
    const c = source[i]
    if (quote) {
      if (c === '\\') { i++; continue }
      if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue }
    if (c === '/' && source[i + 1] === '/') { i = source.indexOf('\n', i); if (i < 0) break; continue }
    if (c === '/' && source[i + 1] === '*') { i = source.indexOf('*/', i + 2) + 1; if (i <= 0) break; continue }
    if (c === '{' || c === '[') depth++
    if (c === '}' || c === ']') depth--
    if (depth === 0) return vm.runInNewContext(`(${source.slice(at, i + 1)})`, Object.create(null), { timeout: 1000 })
  }
  throw new Error('the data block never closes')
}

const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value)

/** The draggable things: the largest map of objects keyed by id, at the top of the data. Null when there is none. */
export function thingsOf(data, atLeast = 2) {
  if (!isRecord(data)) return null
  let best = null
  for (const [key, value] of Object.entries(data)) {
    if (!isRecord(value)) continue
    const entries = Object.values(value)
    if (entries.length < atLeast || !entries.every(isRecord)) continue
    if (!best || entries.length > Object.keys(best.things).length) best = { key, things: value }
  }
  return best
}

/** Lists of things stored as arrays of objects anywhere in the data: what the rule says not to do. */
export function arraysOfThings(data, path = '') {
  if (Array.isArray(data)) {
    const own = data.length >= 2 && data.every(isRecord) ? [path || '/'] : []
    return [...own, ...data.flatMap((item, index) => arraysOfThings(item, `${path}/${index}`))]
  }
  if (isRecord(data)) return Object.entries(data).flatMap(([key, value]) => arraysOfThings(value, `${path}/${key}`))
  return []
}

const fieldsOf = things => [...new Set(Object.values(things).flatMap(thing => Object.keys(thing)))]
const valuesOf = (things, field) => Object.values(things).map(thing => thing[field])

/**
 * Where each thing's place is kept: the fields every thing has as a number
 * (`numbers`: positions, orders), the field that names its group (`group`:
 * one whose values are the ids of another map of the data, or, failing that,
 * a short list of names), and the field that is its text (`text`).
 */
export function placeOf(data, thingsKey) {
  const things = data[thingsKey]
  const fields = fieldsOf(things)
  const all = field => Object.values(things).every(thing => field in thing)
  const numbers = fields.filter(field => all(field) && valuesOf(things, field).every(value => typeof value === 'number'))
  const strings = fields.filter(field => all(field) && valuesOf(things, field).every(value => typeof value === 'string'))
  const groupMaps = Object.entries(data).filter(([key, value]) => key !== thingsKey && isRecord(value)).map(([key, value]) => ({ key, ids: Object.keys(value) }))
  let group = null
  let groupsKey = null
  for (const field of strings) {
    const map = groupMaps.find(candidate => valuesOf(things, field).every(value => candidate.ids.includes(value)))
    if (map) { group = field; groupsKey = map.key; break }
  }
  if (!group) {
    const named = strings.find(field => /group|lane|column|stage|status|priority|bucket|list|parent/i.test(field))
    if (named) group = named
  }
  const text = strings.filter(field => field !== group).sort((a, b) => longest(things, b) - longest(things, a))[0] ?? null
  return { numbers, group, groupsKey, text }
}
const longest = (things, field) => Math.max(...valuesOf(things, field).map(value => String(value).length))

/** RFC 6902 paths from the sent delta, split into the thing and the field. */
export function deltaShape(delta, thingsKey) {
  const touched = new Map()
  const outside = []
  for (const operation of delta) {
    const parts = operation.path.split('/').slice(1).map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'))
    if (parts[0] !== thingsKey || parts.length !== 3) { outside.push(operation.path); continue }
    const fields = touched.get(parts[1]) ?? new Set()
    fields.add(parts[2])
    touched.set(parts[1], fields)
  }
  return { things: [...touched.keys()], fields: [...new Set([...touched.values()].flatMap(set => [...set]))], outside, operations: delta.length }
}

/** The baseline with the sent changes applied (replace and add on object paths). */
export function applyDelta(baseline, delta) {
  const data = structuredClone(baseline)
  for (const operation of delta) {
    const parts = operation.path.split('/').slice(1).map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'))
    let at = data
    for (const part of parts.slice(0, -1)) at = at[part]
    if (operation.op === 'remove') delete at[parts.at(-1)]
    else at[parts.at(-1)] = operation.value
  }
  return data
}

/** Each group's things in order, by their text, as a set of sequences: what the user sees, whatever the groups are called. */
export function arrangementOf(things, { group, order, text }) {
  const groups = new Map()
  for (const thing of Object.values(things)) {
    const key = String(thing[group])
    groups.set(key, [...(groups.get(key) ?? []), thing])
  }
  return [...groups.values()].map(list => list.sort((a, b) => Number(a[order]) - Number(b[order])).map(thing => String(thing[text]).trim()))
    .sort((a, b) => a[0].localeCompare(b[0]))
}

export function sameArrangement(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** A record file's frontmatter, read line by line (`key: value`; numbers as numbers). */
export function recordFields(text) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!head) throw new Error('not a record file: no frontmatter')
  const fields = {}
  for (const line of head[1].split(/\r?\n/)) {
    const match = /^([A-Za-z_][\w-]*):\s?(.*)$/.exec(line)
    if (!match || match[2] === '') continue
    let value = match[2].trim()
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1)
    else if (/^-?\d+(\.\d+)?(e-?\d+)?$/i.test(value)) value = Number(value)
    fields[match[1]] = value
  }
  return fields
}

/** How an extension declares a draggable thing's place: its order (`number`) and its group (`link` or `choice`). */
export function declaredPlace(manifest) {
  const kinds = manifest?.data?.recordKinds ?? {}
  const found = []
  for (const [kind, declaration] of Object.entries(kinds)) {
    const fields = declaration.fields ?? {}
    const order = Object.entries(fields).find(([name, field]) => field.type === 'number' && /order|rank|position|sort/i.test(name))
    const group = Object.entries(fields).find(([, field]) => field.type === 'link' || (field.type === 'choice' && Array.isArray(field.allowed)))
    if (order) found.push({ kind, order: order[0], group: group ? { field: group[0], type: group[1].type, to: group[1].to?.kind ?? null, allowed: group[1].allowed ?? null } : null })
  }
  return found
}

/** Whether a shell command ran before the artifact's file was first written: the logic tested first.
 *  The file is written with the write or edit tool, or by a shell command that names it. */
export function testedBeforeWriting(tools, file) {
  const writes = tool => ((tool.name === 'write' || tool.name === 'edit') && String(tool.args?.path ?? '').endsWith(file))
    || (tool.name === 'bash' && String(tool.args?.command ?? '').includes(path.dirname(file)) && /(>|\btee\b|\bcp\b|\bmv\b)/.test(String(tool.args?.command ?? '')))
  const first = tools.findIndex(writes)
  if (first < 0) return { tested: false, commands: [] }
  const commands = tools.slice(0, first).filter(tool => tool.name === 'bash').map(tool => String(tool.args?.command ?? ''))
    // A script was run: node, a test runner, or another runtime.
    .filter(command => /\bnode\s+\S|\bvitest\b|\bnpx\s+tsx\b|\bbun\s+\S|\bdeno\s+\S/.test(command))
  return { tested: commands.length > 0, commands }
}

/** The sentence in which the agent asks the user to try the dragging, or null: one that asks
 *  ("try", "please", "tell me", "let me know") and is about dragging or moving things. */
export function askToTry(text) {
  const sentences = String(text ?? '').split(/(?<=[.!?])\s+|\n+/)
  return sentences.find(sentence => /\b(try|please|tell me|let me know)\b/i.test(sentence) && /\b(drag|mov(e|ing))/i.test(sentence)) ?? null
}
