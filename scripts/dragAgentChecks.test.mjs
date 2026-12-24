import { describe, expect, it } from 'vitest'
import {
  applyDelta, arrangementOf, arraysOfThings, askToTry, dataBlockOf, declaredPlace, deltaShape, placeOf, recordFields, sameArrangement,
  testedBeforeWriting, thingsOf,
} from './dragAgentChecks.mjs'

const GROUPS_SOURCE = `import { useArtifactData } from "artifact"
// A comment with a brace { and a "quote
export const data = {
  groups: { unsorted: { title: "Unsorted", order: 0 }, high: { title: "High priority", order: 1 } },
  things: {
    t1: { text: "Book venue", group: "unsorted", order: 1 },
    t2: { text: "Send invites } {", group: "unsorted", order: 2 }, /* a } in a comment */
    t3: { text: 'It\\'s a "test"', group: "high", order: 1 },
  },
}
export default function A() { return null }
`

describe('the data block', () => {
  it('is read from the source without running the artifact, past braces in strings and comments', () => {
    const data = dataBlockOf(GROUPS_SOURCE)
    expect(Object.keys(data.things)).toStrictEqual(['t1', 't2', 't3'])
    expect(data.things.t2.text).toBe('Send invites } {')
    expect(data.things.t3.text).toBe('It\'s a "test"')
  })

  it('is refused when it is missing, not a literal, or never closes', () => {
    expect(() => dataBlockOf('export default () => null')).toThrow('no data block')
    expect(() => dataBlockOf('export const data = makeData()')).toThrow('not an object or array literal')
    expect(() => dataBlockOf('export const data = { a: { b: 1 }')).toThrow('never closes')
  })

  it('cannot reach anything while it is read', () => {
    expect(() => dataBlockOf('export const data = { a: process.exit(1) }')).toThrow()
  })
})

describe('the things and their place', () => {
  const data = dataBlockOf(GROUPS_SOURCE)

  it('the things are the largest map of objects; groups are found as the map the group field points into', () => {
    expect(thingsOf(data)).toMatchObject({ key: 'things' })
    expect(placeOf(data, 'things')).toStrictEqual({ numbers: ['order'], group: 'group', groupsKey: 'groups', text: 'text' })
  })

  it('a free-form area has two numbers and no group', () => {
    const free = { ideas: { i1: { text: 'Loyalty card', x: 40, y: 40 }, i2: { text: 'Pop-up stall', x: 260, y: 90 } } }
    expect(thingsOf(free)).toMatchObject({ key: 'ideas' })
    expect(placeOf(free, 'ideas')).toStrictEqual({ numbers: ['x', 'y'], group: null, groupsKey: null, text: 'text' })
  })

  it('a group named by a word, when no map of groups exists', () => {
    const named = { tasks: { a: { title: 'A', priority: 'high', order: 1 }, b: { title: 'B', priority: 'low', order: 1 } } }
    expect(placeOf(named, 'tasks')).toMatchObject({ group: 'priority', groupsKey: null, text: 'title' })
  })

  it('things kept in an array are found as what the rule says not to do, and are not taken for a map', () => {
    const listed = { title: 'x', tasks: [{ text: 'a', order: 1 }, { text: 'b', order: 2 }], tags: ['a', 'b'] }
    expect(arraysOfThings(listed)).toStrictEqual(['/tasks'])
    expect(thingsOf(listed)).toBeNull()
    expect(arraysOfThings(data)).toStrictEqual([])
    expect(thingsOf(null)).toBeNull()
  })
})

describe('the changes sent back', () => {
  it('a move keyed by id names one thing and its place fields', () => {
    const delta = [{ op: 'replace', path: '/things/t2/group', value: 'high' }, { op: 'replace', path: '/things/t2/order', value: 0.5 }]
    expect(deltaShape(delta, 'things')).toStrictEqual({ things: ['t2'], fields: ['group', 'order'], outside: [], operations: 2 })
  })

  it('anything that is not a thing\'s field is listed apart, so an array move shows up', () => {
    const delta = [{ op: 'replace', path: '/tasks/0/text', value: 'b' }, { op: 'replace', path: '/title', value: 'x' }, { op: 'replace', path: '/things/a~1b/x', value: 1 }]
    expect(deltaShape(delta, 'things')).toStrictEqual({ things: ['a/b'], fields: ['x'], outside: ['/tasks/0/text', '/title'], operations: 3 })
  })

  it('applied to the baseline, gives what the agent must write back; the baseline itself is left alone', () => {
    const baseline = dataBlockOf(GROUPS_SOURCE)
    const after = applyDelta(baseline, [{ op: 'replace', path: '/things/t1/group', value: 'high' }, { op: 'add', path: '/things/t1/note', value: 'n' }, { op: 'remove', path: '/things/t3/order' }])
    expect(after.things.t1).toStrictEqual({ text: 'Book venue', group: 'high', order: 1, note: 'n' })
    expect(after.things.t3.order).toBeUndefined()
    expect(baseline.things.t1.group).toBe('unsorted')
  })
})

describe('the arrangement', () => {
  const place = { group: 'group', order: 'order', text: 'text' }
  it('is each group\'s things in order, whatever the groups are called', () => {
    const artifact = { a: { text: 'A', group: 'g1', order: 2 }, b: { text: 'B', group: 'g1', order: 1 }, c: { text: 'C', group: 'g2', order: 1 } }
    const records = { r1: { text: 'A ', group: 'grp_1', order: 0.5 }, r2: { text: 'B', group: 'grp_1', order: 0 }, r3: { text: 'C', group: 'grp_9', order: 7 } }
    expect(arrangementOf(artifact, place)).toStrictEqual([['B', 'A'], ['C']])
    expect(sameArrangement(arrangementOf(artifact, place), arrangementOf(records, place))).toBe(true)
  })

  it('differs when a thing is in another group or another place', () => {
    const one = { a: { text: 'A', group: 'g1', order: 1 }, b: { text: 'B', group: 'g1', order: 2 } }
    const swapped = { a: { text: 'A', group: 'g1', order: 2 }, b: { text: 'B', group: 'g1', order: 1 } }
    const split = { a: { text: 'A', group: 'g1', order: 1 }, b: { text: 'B', group: 'g2', order: 1 } }
    expect(sameArrangement(arrangementOf(one, place), arrangementOf(swapped, place))).toBe(false)
    expect(sameArrangement(arrangementOf(one, place), arrangementOf(split, place))).toBe(false)
  })
})

describe('an extension\'s records and declaration', () => {
  it('a record file\'s frontmatter, with numbers as numbers and quotes taken off', () => {
    const text = '---\nkind: task\nid: task_a1\ntitle: "Book venue: early"\norder: 1.5\npriority: high\nupdatedBy:\n  kind: user\n---\nbody'
    expect(recordFields(text)).toStrictEqual({ kind: 'task', id: 'task_a1', title: 'Book venue: early', order: 1.5, priority: 'high' })
    expect(() => recordFields('no frontmatter')).toThrow('not a record file')
  })

  it('the place is an order number and a link or a choice; a kind with neither order nor group says so', () => {
    const manifest = { data: { recordKinds: {
      task: { fields: { title: { type: 'text' }, priority: { type: 'choice', allowed: ['high', 'low'] }, order: { type: 'number' } } },
      card: { fields: { lane: { type: 'link', to: { kind: 'lane' } }, rank: { type: 'number' } } },
      lane: { fields: { name: { type: 'text' } } },
      note: { fields: { order: { type: 'text' } } },
    } } }
    expect(declaredPlace(manifest)).toStrictEqual([
      { kind: 'task', order: 'order', group: { field: 'priority', type: 'choice', to: null, allowed: ['high', 'low'] } },
      { kind: 'card', order: 'rank', group: { field: 'lane', type: 'link', to: 'lane', allowed: null } },
    ])
    expect(declaredPlace({})).toStrictEqual([])
  })
})

describe('what the agent did and said', () => {
  const file = '.cooperate/artifacts/board/artifact.jsx'
  it('the logic was tested when a script ran before the file was first written', () => {
    const tools = [
      { name: 'bash', args: { command: 'cat resources/skills/cooperate-artifact/SKILL.md' } },
      { name: 'artifact_create', args: {} },
      { name: 'bash', args: { command: "mkdir -p /tmp/t && cat > /tmp/t/l.mjs <<'EOF'\n…\nEOF\nnode /tmp/t/l.mjs" } },
      { name: 'write', args: { path: file } },
    ]
    expect(testedBeforeWriting(tools, file).tested).toBe(true)
  })

  it('a file written by the shell counts as the write, before and after a test', () => {
    const viaShell = { name: 'bash', args: { command: "cd /ws && F=.cooperate/artifacts/board/artifact.jsx && cat > $F <<'EOF'\n…\nEOF" } }
    const test = { name: 'bash', args: { command: "cat > /tmp/t/logic.mjs <<'EOF'\n…\nEOF\nnode /tmp/t/logic.mjs" } }
    expect(testedBeforeWriting([test, viaShell], file).tested).toBe(true)
    expect(testedBeforeWriting([viaShell, test], file).tested).toBe(false)
    // Reading the file in the shell is not writing it.
    expect(testedBeforeWriting([{ name: 'bash', args: { command: 'wc -l .cooperate/artifacts/board/artifact.jsx' } }, test, viaShell], file).tested).toBe(true)
  })

  it('reading files is not a test, and a test after the write is too late', () => {
    expect(testedBeforeWriting([{ name: 'bash', args: { command: 'cat a.md' } }, { name: 'write', args: { path: file } }], file).tested).toBe(false)
    expect(testedBeforeWriting([{ name: 'write', args: { path: file } }, { name: 'bash', args: { command: 'node t.mjs' } }], file).tested).toBe(false)
    expect(testedBeforeWriting([{ name: 'bash', args: { command: 'node t.mjs' } }], file)).toStrictEqual({ tested: false, commands: [] })
  })

  it('the ask to try the dragging is the sentence that says both', () => {
    expect(askToTry('The board is open. I couldn\'t test the dragging itself. Please try a few drags and tell me if anything lands wrong.'))
      .toBe('Please try a few drags and tell me if anything lands wrong.')
    expect(askToTry("I couldn't test the dragging itself, so please drag a few tasks and tell me if any land in the wrong place."))
      .toBe("I couldn't test the dragging itself, so please drag a few tasks and tell me if any land in the wrong place.")
    expect(askToTry('Please move a few ideas around and let me know if any jump.')).toBe('Please move a few ideas around and let me know if any jump.')
    // Describing the board is not asking.
    expect(askToTry('The board is open. Drag the tasks into groups.')).toBeNull()
    expect(askToTry('Please send it back when you are done.')).toBeNull()
    expect(askToTry(undefined)).toBeNull()
  })
})
